import {
  and,
  asc,
  eq,
  gt,
  inArray,
  isNotNull,
  lt,
  ne,
} from "drizzle-orm";
import {
  Router,
  type NextFunction,
  type Request,
  type Response,
  type Router as ExpressRouter,
} from "express";
import { z } from "zod";
import {
  timeBlockStatusSchema,
  timeBlockWindowTypeSchema,
  type CalendarEventDTO,
  type DayScheduleDTO,
  type TimeBlockDTO,
} from "../../../shared/types/schedule.js";
import { db } from "../../../src/db/index.js";
import {
  calendarConnections,
  calendarEvents,
  tasks,
  timeBlocks,
  users,
} from "../../../src/db/schema.js";
import {
  deleteGoogleTimeBlock,
  getAuthUrl,
  getCalendarConnectionStatus,
  handleOAuthCallback,
  syncUserCalendar,
  writeBackTimeBlockToGoogle,
} from "../integrations/googleCalendar/googleCalendarService.js";
import { Errors } from "../lib/errors.js";
import { authMiddleware } from "../middlewares/auth.middleware.js";
import {
  applyCalibration,
  getUserVelocityProfile,
  MIN_CALIBRATION_SAMPLES,
} from "../services/calibration/velocityService.js";
import { zonedDateTimeToUtcMs } from "../services/capacity/capacityService.js";
import {
  computeRippleRebalance,
  findConflictingBlockIds,
  packDaySchedule,
} from "../services/scheduler/slotPacker.js";
import {
  addDaysToDateKey,
  formatLocalDate,
  isValidDateKey,
} from "../utils/streak.js";

const uuidParamSchema = z.string().uuid("Invalid resource ID");
const isoDateTimeSchema = z.string().datetime({ offset: true });

const manualCalendarEventSchema = z
  .object({
    title: z.string().trim().min(1, "Title is required").max(200),
    startAt: isoDateTimeSchema,
    endAt: isoDateTimeSchema,
  })
  .refine((data) => Date.parse(data.endAt) > Date.parse(data.startAt), {
    message: "End time must be after start time",
    path: ["endAt"],
  });

const calendarSettingsSchema = z.object({
  writeBackEnabled: z.boolean(),
});

const proposeScheduleSchema = z.object({
  date: z.string().optional(),
  bufferMinutes: z.number().int().min(0).max(60).optional(),
  taskIds: z.array(z.string().uuid()).max(100).optional(),
});

const lockBlockItemSchema = z
  .object({
    taskId: z.string().uuid(),
    title: z.string().trim().min(1).max(200),
    startAt: isoDateTimeSchema,
    endAt: isoDateTimeSchema,
    windowType: timeBlockWindowTypeSchema.default("DEEP"),
  })
  .refine((data) => Date.parse(data.endAt) > Date.parse(data.startAt), {
    message: "End time must be after start time",
    path: ["endAt"],
  });

const lockScheduleSchema = z.object({
  blocks: z.array(lockBlockItemSchema).min(1).max(50),
  writeToGoogle: z.boolean().optional(),
});

const rebalancePreviewSchema = z.object({
  date: z.string().optional(),
  bufferMinutes: z.number().int().min(0).max(60).optional(),
});

const rebalanceCommitMoveSchema = z
  .object({
    blockId: z.string().uuid(),
    newStartAt: isoDateTimeSchema.nullable().optional(),
    newEndAt: isoDateTimeSchema.nullable().optional(),
    dismiss: z.boolean().optional(),
  })
  .refine(
    (move) => {
      if (move.dismiss) return true;
      if (!move.newStartAt || !move.newEndAt) return false;
      return Date.parse(move.newEndAt) > Date.parse(move.newStartAt);
    },
    {
      message:
        "Each non-dismissed move requires valid newStartAt and newEndAt with newEndAt > newStartAt",
    },
  );

const rebalanceCommitSchema = z.object({
  moves: z.array(rebalanceCommitMoveSchema).min(1).max(50),
});

const updateBlockSchema = z
  .object({
    title: z.string().trim().min(1).max(200).optional(),
    startAt: isoDateTimeSchema.optional(),
    endAt: isoDateTimeSchema.optional(),
    status: timeBlockStatusSchema.optional(),
    windowType: timeBlockWindowTypeSchema.optional(),
  })
  .refine(
    (data) => {
      if (data.startAt && data.endAt) {
        return Date.parse(data.endAt) > Date.parse(data.startAt);
      }
      return true;
    },
    {
      message: "End time must be after start time",
      path: ["endAt"],
    },
  );

export function serializeCalendarEvent(
  row: typeof calendarEvents.$inferSelect,
): CalendarEventDTO {
  return {
    id: row.id,
    userId: row.userId,
    source: row.source,
    externalEventId: row.externalEventId ?? null,
    title: row.title,
    startAt: row.startAt.toISOString(),
    endAt: row.endAt.toISOString(),
    isAllDay: row.isAllDay,
    isFocusFlowManaged: row.isFocusFlowManaged,
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function serializeTimeBlock(
  row: typeof timeBlocks.$inferSelect,
): TimeBlockDTO {
  return {
    id: row.id,
    userId: row.userId,
    taskId: row.taskId,
    title: row.title,
    startAt: row.startAt.toISOString(),
    endAt: row.endAt.toISOString(),
    status: row.status,
    windowType: row.windowType,
    externalEventId: row.externalEventId ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

async function loadUserSchedulingSettings(userId: string) {
  const [userRow] = await db
    .select({
      id: users.id,
      timezone: users.timezone,
      focusDurationMinutes: users.focusDurationMinutes,
      workdayStartHour: users.workdayStartHour,
      workdayEndHour: users.workdayEndHour,
    })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);

  if (!userRow) {
    throw Errors.notFound("User not found");
  }

  const timezone = userRow.timezone?.trim() || "UTC";
  const workdayStartHour = Math.min(22, Math.max(0, userRow.workdayStartHour ?? 9));
  const workdayEndHour = Math.min(
    23,
    Math.max(workdayStartHour + 1, userRow.workdayEndHour ?? 18),
  );
  const focusDurationMinutes = Math.max(5, userRow.focusDurationMinutes || 25);

  return {
    timezone,
    workdayStartHour,
    workdayEndHour,
    focusDurationMinutes,
  };
}

function resolveDateKeyOrThrow(
  rawDate: string | undefined,
  timezone: string,
): string {
  if (!rawDate) {
    return formatLocalDate(new Date(), timezone);
  }
  const trimmed = rawDate.trim();
  if (!isValidDateKey(trimmed)) {
    throw Errors.badRequest("Invalid date format; expected YYYY-MM-DD");
  }
  return trimmed;
}

export async function loadDayScheduleForUser(
  userId: string,
  rawDate?: string,
): Promise<{
  schedule: DayScheduleDTO;
  workStartMs: number;
  workEndMs: number;
  focusDurationMinutes: number;
}> {
  const settings = await loadUserSchedulingSettings(userId);
  const dateKey = resolveDateKeyOrThrow(rawDate, settings.timezone);
  const nextDateKey = addDaysToDateKey(dateKey, 1);

  const dayStartMs = zonedDateTimeToUtcMs(dateKey, 0, 0, settings.timezone);
  const dayEndMs = zonedDateTimeToUtcMs(nextDateKey, 0, 0, settings.timezone);
  const workStartMs = zonedDateTimeToUtcMs(
    dateKey,
    settings.workdayStartHour,
    0,
    settings.timezone,
  );
  const workEndMs = zonedDateTimeToUtcMs(
    dateKey,
    settings.workdayEndHour,
    0,
    settings.timezone,
  );

  const [eventRows, blockRows] = await Promise.all([
    db
      .select()
      .from(calendarEvents)
      .where(
        and(
          eq(calendarEvents.userId, userId),
          lt(calendarEvents.startAt, new Date(dayEndMs)),
          gt(calendarEvents.endAt, new Date(dayStartMs)),
        ),
      )
      .orderBy(asc(calendarEvents.startAt)),
    db
      .select()
      .from(timeBlocks)
      .where(
        and(
          eq(timeBlocks.userId, userId),
          ne(timeBlocks.status, "DISMISSED"),
          lt(timeBlocks.startAt, new Date(dayEndMs)),
          gt(timeBlocks.endAt, new Date(dayStartMs)),
        ),
      )
      .orderBy(asc(timeBlocks.startAt)),
  ]);

  const conflicts = findConflictingBlockIds(
    blockRows.map((b) => ({
      id: b.id,
      status: b.status,
      startMs: b.startAt.getTime(),
      endMs: b.endAt.getTime(),
    })),
    eventRows.map((e) => ({
      startMs: e.startAt.getTime(),
      endMs: e.endAt.getTime(),
      isAllDay: e.isAllDay,
      isFocusFlowManaged: e.isFocusFlowManaged,
    })),
  );

  return {
    schedule: {
      date: dateKey,
      timezone: settings.timezone,
      workdayStartHour: settings.workdayStartHour,
      workdayEndHour: settings.workdayEndHour,
      events: eventRows.map(serializeCalendarEvent),
      blocks: blockRows.map(serializeTimeBlock),
      conflicts,
    },
    workStartMs,
    workEndMs,
    focusDurationMinutes: settings.focusDurationMinutes,
  };
}

export async function proposeDayScheduleForUser(
  userId: string,
  options: {
    date?: string;
    bufferMinutes?: number;
    taskIds?: string[];
    respectCurrentTime?: boolean;
  } = {},
) {
  const { schedule, workStartMs, workEndMs, focusDurationMinutes } =
    await loadDayScheduleForUser(userId, options.date);

  const [velocityProfile, openTasks] = await Promise.all([
    getUserVelocityProfile(userId),
    db
      .select({
        id: tasks.id,
        title: tasks.title,
        priority: tasks.priority,
        categoryId: tasks.categoryId,
        dueDate: tasks.dueDate,
        estimatedPomodoros: tasks.estimatedPomodoros,
        estimatedMinutes: tasks.estimatedMinutes,
      })
      .from(tasks)
      .where(
        and(
          eq(tasks.userId, userId),
          ne(tasks.status, "COMPLETED"),
          options.taskIds?.length
            ? inArray(tasks.id, options.taskIds)
            : isNotNull(tasks.dueDate),
        ),
      ),
  ]);

  const velocityByCategory = new Map(
    velocityProfile.byCategory
      .filter((c) => c.categoryId !== null)
      .map((c) => [c.categoryId!, c]),
  );

  const alreadyBlockedTaskIds = new Set(
    schedule.blocks
      .filter((b) => b.status === "LOCKED" || b.status === "COMPLETED")
      .map((b) => b.taskId),
  );

  const explicitIdSet = options.taskIds?.length
    ? new Set(options.taskIds)
    : null;

  const packableTasks = openTasks
    .filter((task) => {
      if (alreadyBlockedTaskIds.has(task.id)) return false;
      if (explicitIdSet) return explicitIdSet.has(task.id);
      if (!task.dueDate) return false;
      const dueDateKey = formatLocalDate(
        new Date(task.dueDate),
        schedule.timezone,
      );
      return dueDateKey <= schedule.date;
    })
    .map((task) => {
      const basePomodoros =
        task.estimatedPomodoros && task.estimatedPomodoros > 0
          ? task.estimatedPomodoros
          : task.estimatedMinutes && task.estimatedMinutes > 0
            ? Math.max(1, Math.round(task.estimatedMinutes / focusDurationMinutes))
            : 1;

      const catProfile = task.categoryId
        ? velocityByCategory.get(task.categoryId)
        : undefined;
      const chosen =
        catProfile && catProfile.sampleCount >= MIN_CALIBRATION_SAMPLES
          ? catProfile
          : velocityProfile.global;

      const calibration = applyCalibration(
        basePomodoros,
        chosen.multiplier,
        chosen.sampleCount,
      );

      const calibratedMinutes = Math.max(
        15,
        Math.round(calibration.calibratedPomodoros * focusDurationMinutes),
      );

      return {
        id: task.id,
        title: task.title,
        priority: task.priority,
        estimatedMinutes: calibratedMinutes,
      };
    });

  const busyIntervals = schedule.events
    .filter((e) => !e.isAllDay && !e.isFocusFlowManaged)
    .map((e) => ({
      startMs: Date.parse(e.startAt),
      endMs: Date.parse(e.endAt),
    }));

  const existingLockedBlocks = schedule.blocks
    .filter((b) => b.status === "LOCKED" || b.status === "COMPLETED")
    .map((b) => ({
      id: b.id,
      taskId: b.taskId,
      title: b.title,
      startMs: Date.parse(b.startAt),
      endMs: Date.parse(b.endAt),
    }));

  const todayKey = formatLocalDate(new Date(), schedule.timezone);
  const nowMs = Date.now();
  const minNowMs =
    options.respectCurrentTime !== false &&
    schedule.date === todayKey &&
    nowMs > workStartMs &&
    nowMs < workEndMs
      ? nowMs
      : undefined;

  const packed = packDaySchedule({
    workStartMs,
    workEndMs,
    minNowMs,
    busyIntervals,
    existingLockedBlocks,
    tasks: packableTasks,
    peakHours: velocityProfile.peakHours,
    timezone: schedule.timezone,
    bufferMinutes: options.bufferMinutes,
  });

  return {
    date: schedule.date,
    timezone: schedule.timezone,
    proposedBlocks: packed.proposedBlocks,
    unscheduledTasks: packed.unscheduledTasks,
    freeWindows: packed.freeWindows,
  };
}

// ---------------------------------------------------------------------------
// Calendar Sync & Manual Busy Block Routes (/api/calendar/*)
// ---------------------------------------------------------------------------

export const calendarSyncRoutes: ExpressRouter = Router();

calendarSyncRoutes.get(
  "/status",
  authMiddleware,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const userId = req.user?.userId;
      if (!userId) throw Errors.unauthorized();

      const status = await getCalendarConnectionStatus(userId);
      return res.status(200).json({ success: true, data: status });
    } catch (error) {
      return next(error);
    }
  },
);

calendarSyncRoutes.get(
  "/google/auth-url",
  authMiddleware,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const userId = req.user?.userId;
      if (!userId) throw Errors.unauthorized();

      const url = getAuthUrl(userId);
      return res.status(200).json({ success: true, data: { url } });
    } catch (error) {
      return next(error);
    }
  },
);

// Validates HMAC-signed `state` parameter instead of Bearer header
calendarSyncRoutes.get(
  "/google/callback",
  async (req: Request, res: Response) => {
    const oauthError =
      typeof req.query.error === "string" ? req.query.error : null;
    const code = typeof req.query.code === "string" ? req.query.code : "";
    const state = typeof req.query.state === "string" ? req.query.state : "";

    if (oauthError || !code || !state) {
      return res.redirect("/schedule?calendar=error");
    }

    try {
      await handleOAuthCallback(code, state);
      return res.redirect("/schedule?calendar=connected");
    } catch (error) {
      console.warn(
        "[FocusFlow Calendar] OAuth callback failed:",
        error instanceof Error ? error.message : error,
      );
      return res.redirect("/schedule?calendar=error");
    }
  },
);

calendarSyncRoutes.post(
  "/sync",
  authMiddleware,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const userId = req.user?.userId;
      if (!userId) throw Errors.unauthorized();

      const result = await syncUserCalendar(userId);
      return res.status(200).json({ success: true, data: result });
    } catch (error) {
      return next(error);
    }
  },
);

calendarSyncRoutes.patch(
  "/settings",
  authMiddleware,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const userId = req.user?.userId;
      if (!userId) throw Errors.unauthorized();

      const payload = calendarSettingsSchema.parse(req.body);
      const updated = await db
        .update(calendarConnections)
        .set({
          writeBackEnabled: payload.writeBackEnabled,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(calendarConnections.userId, userId),
            eq(calendarConnections.provider, "google"),
          ),
        )
        .returning({ id: calendarConnections.id });

      if (updated.length === 0) {
        throw Errors.notFound("No connected Google Calendar account found");
      }

      const status = await getCalendarConnectionStatus(userId);
      return res.status(200).json({ success: true, data: status });
    } catch (error) {
      return next(error);
    }
  },
);

calendarSyncRoutes.delete(
  "/disconnect",
  authMiddleware,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const userId = req.user?.userId;
      if (!userId) throw Errors.unauthorized();

      await db.transaction(async (tx) => {
        await tx
          .delete(calendarConnections)
          .where(
            and(
              eq(calendarConnections.userId, userId),
              eq(calendarConnections.provider, "google"),
            ),
          );
        await tx
          .delete(calendarEvents)
          .where(
            and(
              eq(calendarEvents.userId, userId),
              eq(calendarEvents.source, "GOOGLE"),
            ),
          );
      });

      return res
        .status(200)
        .json({ success: true, data: { disconnected: true } });
    } catch (error) {
      return next(error);
    }
  },
);

calendarSyncRoutes.post(
  "/events/manual",
  authMiddleware,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const userId = req.user?.userId;
      if (!userId) throw Errors.unauthorized();

      const payload = manualCalendarEventSchema.parse(req.body);
      const [created] = await db
        .insert(calendarEvents)
        .values({
          userId,
          source: "MANUAL",
          externalEventId: null,
          title: payload.title,
          startAt: new Date(payload.startAt),
          endAt: new Date(payload.endAt),
          isAllDay: false,
          isFocusFlowManaged: false,
          updatedAt: new Date(),
        })
        .returning();

      return res.status(201).json({
        success: true,
        data: serializeCalendarEvent(created!),
      });
    } catch (error) {
      return next(error);
    }
  },
);

calendarSyncRoutes.delete(
  "/events/:id",
  authMiddleware,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const userId = req.user?.userId;
      if (!userId) throw Errors.unauthorized();

      const eventId = uuidParamSchema.parse(req.params.id);
      const [existing] = await db
        .select({
          id: calendarEvents.id,
          source: calendarEvents.source,
        })
        .from(calendarEvents)
        .where(
          and(
            eq(calendarEvents.id, eventId),
            eq(calendarEvents.userId, userId),
          ),
        )
        .limit(1);

      if (!existing) {
        throw Errors.notFound("Calendar event not found");
      }
      if (existing.source !== "MANUAL") {
        throw Errors.badRequest(
          "Only manual calendar events can be deleted directly",
        );
      }

      await db
        .delete(calendarEvents)
        .where(
          and(
            eq(calendarEvents.id, eventId),
            eq(calendarEvents.userId, userId),
          ),
        );

      return res
        .status(200)
        .json({ success: true, data: { deleted: true, id: eventId } });
    } catch (error) {
      return next(error);
    }
  },
);

// ---------------------------------------------------------------------------
// Glass-Box Scheduler & Ripple Rebalance Routes (/api/schedule/*)
// ---------------------------------------------------------------------------

const scheduleRoutes: ExpressRouter = Router();
scheduleRoutes.use(authMiddleware);

scheduleRoutes.get(
  "/day",
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const userId = req.user?.userId;
      if (!userId) throw Errors.unauthorized();

      const rawDate =
        typeof req.query.date === "string" ? req.query.date : undefined;
      const { schedule } = await loadDayScheduleForUser(userId, rawDate);

      return res.status(200).json({ success: true, data: schedule });
    } catch (error) {
      return next(error);
    }
  },
);

scheduleRoutes.post(
  "/propose",
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const userId = req.user?.userId;
      if (!userId) throw Errors.unauthorized();

      const payload = proposeScheduleSchema.parse(req.body ?? {});
      const proposal = await proposeDayScheduleForUser(userId, payload);

      return res.status(200).json({
        success: true,
        data: {
          date: proposal.date,
          proposedBlocks: proposal.proposedBlocks,
          unscheduledTasks: proposal.unscheduledTasks,
        },
      });
    } catch (error) {
      return next(error);
    }
  },
);

scheduleRoutes.post(
  "/lock",
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const userId = req.user?.userId;
      if (!userId) throw Errors.unauthorized();

      const payload = lockScheduleSchema.parse(req.body);
      const uniqueTaskIds = Array.from(
        new Set(payload.blocks.map((b) => b.taskId)),
      );

      const ownedTasks = await db
        .select({ id: tasks.id })
        .from(tasks)
        .where(
          and(eq(tasks.userId, userId), inArray(tasks.id, uniqueTaskIds)),
        );

      if (ownedTasks.length !== uniqueTaskIds.length) {
        throw Errors.notFound("One or more referenced tasks were not found");
      }

      const now = new Date();
      const inserted = await db.transaction(async (tx) => {
        return tx
          .insert(timeBlocks)
          .values(
            payload.blocks.map((block) => ({
              userId,
              taskId: block.taskId,
              title: block.title,
              startAt: new Date(block.startAt),
              endAt: new Date(block.endAt),
              status: "LOCKED" as const,
              windowType: block.windowType,
              externalEventId: null,
              createdAt: now,
              updatedAt: now,
            })),
          )
          .returning();
      });

      const finalRows = [...inserted];
      if (payload.writeToGoogle !== false) {
        for (let i = 0; i < finalRows.length; i++) {
          const row = finalRows[i]!;
          const externalEventId = await writeBackTimeBlockToGoogle(userId, {
            id: row.id,
            title: row.title,
            startAt: row.startAt,
            endAt: row.endAt,
          });
          if (externalEventId) {
            const [updated] = await db
              .update(timeBlocks)
              .set({ externalEventId, updatedAt: new Date() })
              .where(
                and(eq(timeBlocks.id, row.id), eq(timeBlocks.userId, userId)),
              )
              .returning();
            if (updated) {
              finalRows[i] = updated;
            }
          }
        }
      }

      return res.status(201).json({
        success: true,
        data: {
          blocks: finalRows.map(serializeTimeBlock),
        },
      });
    } catch (error) {
      return next(error);
    }
  },
);

scheduleRoutes.post(
  "/rebalance/preview",
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const userId = req.user?.userId;
      if (!userId) throw Errors.unauthorized();

      const payload = rebalancePreviewSchema.parse(req.body ?? {});
      const [{ schedule, workStartMs, workEndMs }, velocityProfile] =
        await Promise.all([
          loadDayScheduleForUser(userId, payload.date),
          getUserVelocityProfile(userId),
        ]);

      const busyIntervals = schedule.events
        .filter((e) => !e.isAllDay && !e.isFocusFlowManaged)
        .map((e) => ({
          startMs: Date.parse(e.startAt),
          endMs: Date.parse(e.endAt),
        }));

      const lockedBlocks = schedule.blocks
        .filter((b) => b.status === "LOCKED" || b.status === "COMPLETED")
        .map((b) => ({
          id: b.id,
          taskId: b.taskId,
          title: b.title,
          startMs: Date.parse(b.startAt),
          endMs: Date.parse(b.endAt),
          status: b.status,
          windowType: b.windowType,
        }));

      const preview = computeRippleRebalance({
        workStartMs,
        workEndMs,
        nowMs: Date.now(),
        busyIntervals,
        lockedBlocks,
        peakHours: velocityProfile.peakHours,
        timezone: schedule.timezone,
        bufferMinutes: payload.bufferMinutes,
      });

      return res.status(200).json({ success: true, data: preview });
    } catch (error) {
      return next(error);
    }
  },
);

scheduleRoutes.post(
  "/rebalance/commit",
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const userId = req.user?.userId;
      if (!userId) throw Errors.unauthorized();

      const payload = rebalanceCommitSchema.parse(req.body);
      const uniqueBlockIds = Array.from(
        new Set(payload.moves.map((m) => m.blockId)),
      );

      const ownedBlocks = await db
        .select({ id: timeBlocks.id })
        .from(timeBlocks)
        .where(
          and(
            eq(timeBlocks.userId, userId),
            inArray(timeBlocks.id, uniqueBlockIds),
          ),
        );

      if (ownedBlocks.length !== uniqueBlockIds.length) {
        throw Errors.notFound("One or more time blocks were not found");
      }

      const now = new Date();
      const updatedRows = await db.transaction(async (tx) => {
        const results: Array<typeof timeBlocks.$inferSelect> = [];
        for (const move of payload.moves) {
          if (move.dismiss) {
            const [updated] = await tx
              .update(timeBlocks)
              .set({ status: "DISMISSED", updatedAt: now })
              .where(
                and(
                  eq(timeBlocks.id, move.blockId),
                  eq(timeBlocks.userId, userId),
                ),
              )
              .returning();
            if (updated) results.push(updated);
          } else {
            const [updated] = await tx
              .update(timeBlocks)
              .set({
                startAt: new Date(move.newStartAt!),
                endAt: new Date(move.newEndAt!),
                updatedAt: now,
              })
              .where(
                and(
                  eq(timeBlocks.id, move.blockId),
                  eq(timeBlocks.userId, userId),
                ),
              )
              .returning();
            if (updated) results.push(updated);
          }
        }
        return results;
      });

      return res.status(200).json({
        success: true,
        data: {
          updatedBlocks: updatedRows.map(serializeTimeBlock),
        },
      });
    } catch (error) {
      return next(error);
    }
  },
);

scheduleRoutes.patch(
  "/blocks/:id",
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const userId = req.user?.userId;
      if (!userId) throw Errors.unauthorized();

      const blockId = uuidParamSchema.parse(req.params.id);
      const payload = updateBlockSchema.parse(req.body);

      const [existing] = await db
        .select()
        .from(timeBlocks)
        .where(
          and(eq(timeBlocks.id, blockId), eq(timeBlocks.userId, userId)),
        )
        .limit(1);

      if (!existing) {
        throw Errors.notFound("Time block not found");
      }

      const nextStart = payload.startAt
        ? new Date(payload.startAt)
        : existing.startAt;
      const nextEnd = payload.endAt ? new Date(payload.endAt) : existing.endAt;
      if (nextEnd.getTime() <= nextStart.getTime()) {
        throw Errors.badRequest("End time must be after start time");
      }

      const [updated] = await db
        .update(timeBlocks)
        .set({
          ...(payload.title !== undefined ? { title: payload.title } : {}),
          ...(payload.startAt !== undefined ? { startAt: nextStart } : {}),
          ...(payload.endAt !== undefined ? { endAt: nextEnd } : {}),
          ...(payload.status !== undefined ? { status: payload.status } : {}),
          ...(payload.windowType !== undefined
            ? { windowType: payload.windowType }
            : {}),
          updatedAt: new Date(),
        })
        .where(
          and(eq(timeBlocks.id, blockId), eq(timeBlocks.userId, userId)),
        )
        .returning();

      return res.status(200).json({
        success: true,
        data: serializeTimeBlock(updated!),
      });
    } catch (error) {
      return next(error);
    }
  },
);

scheduleRoutes.delete(
  "/blocks/:id",
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const userId = req.user?.userId;
      if (!userId) throw Errors.unauthorized();

      const blockId = uuidParamSchema.parse(req.params.id);
      const [deleted] = await db
        .delete(timeBlocks)
        .where(
          and(eq(timeBlocks.id, blockId), eq(timeBlocks.userId, userId)),
        )
        .returning({
          id: timeBlocks.id,
          externalEventId: timeBlocks.externalEventId,
        });

      if (!deleted) {
        throw Errors.notFound("Time block not found");
      }

      if (deleted.externalEventId) {
        await deleteGoogleTimeBlock(userId, deleted.externalEventId);
      }

      return res
        .status(200)
        .json({ success: true, data: { deleted: true, id: blockId } });
    } catch (error) {
      return next(error);
    }
  },
);

export default scheduleRoutes;
