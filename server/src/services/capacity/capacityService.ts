import { and, eq, gt, inArray, isNotNull, lt, ne, or } from "drizzle-orm";
import type {
  AutoDeferCandidateDTO,
  AutoDeferResponseDTO,
  DailyCapacityDTO,
} from "../../../../shared/types/calibration.js";
import { db } from "../../../../src/db/index.js";
import {
  calendarEvents,
  categories,
  focusSessions,
  habits,
  tasks,
  users,
  userVelocityProfiles,
} from "../../../../src/db/schema.js";
import { Errors } from "../../lib/errors.js";
import { addDaysToDateKey, formatLocalDate } from "../../utils/streak.js";
import {
  applyCalibration,
  MIN_CALIBRATION_SAMPLES,
} from "../calibration/velocityService.js";

export interface AutoDeferOptions {
  dryRun?: boolean;
  taskIds?: string[];
}

export interface AutoDeferResult extends AutoDeferResponseDTO {
  committed: boolean;
  newCapacityPreview?: DailyCapacityDTO;
}

interface VelocityLookupEntry {
  multiplier: number;
  sampleCount: number;
}

interface EvaluatedTodayTask {
  id: string;
  title: string;
  priority: "LOW" | "MEDIUM" | "HIGH";
  categoryId: string | null;
  categoryName: string | null;
  dueDate: Date | null;
  dueDateKey: string;
  createdAt: Date;
  estimatedMinutes: number;
  calibratedMinutes: number;
  isCalibrated: boolean;
  hasActiveSession: boolean;
  hasFocusProgress: boolean;
}

const PRIORITY_LEVERAGE_RANK: Record<"LOW" | "MEDIUM" | "HIGH", number> = {
  LOW: 1,
  MEDIUM: 2,
  HIGH: 3,
};

/**
 * Converts a local date (`YYYY-MM-DD`) and local wall-clock hour/minute in an
 * IANA timezone into a UTC epoch timestamp in milliseconds.
 */
export function zonedDateTimeToUtcMs(
  dateKey: string,
  hour: number,
  minute: number,
  timeZone: string,
): number {
  const [y, m, d] = dateKey.split("-").map(Number);
  const targetUtcGuess = Date.UTC(y!, m! - 1, d!, hour, minute, 0, 0);

  const getWallClockMs = (epochMs: number): number => {
    try {
      const parts = new Intl.DateTimeFormat("en-US", {
        timeZone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hourCycle: "h23",
      }).formatToParts(new Date(epochMs));
      const map: Record<string, number> = {};
      for (const part of parts) {
        if (part.type !== "literal") {
          map[part.type] = Number.parseInt(part.value, 10) || 0;
        }
      }
      const hr = map.hour === 24 ? 0 : (map.hour ?? 0);
      return Date.UTC(
        map.year ?? y!,
        (map.month ?? m!) - 1,
        map.day ?? d!,
        hr,
        map.minute ?? 0,
        map.second ?? 0,
        0,
      );
    } catch {
      return epochMs;
    }
  };

  let utcMs = targetUtcGuess;
  for (let i = 0; i < 2; i++) {
    const rendered = getWallClockMs(utcMs);
    const diff = targetUtcGuess - rendered;
    if (diff === 0) break;
    utcMs += diff;
  }
  return utcMs;
}

/**
 * Clips intervals to `[windowStartMs, windowEndMs]`, merges overlaps, and returns
 * total unique busy duration in rounded minutes.
 */
export function computeMergedBusyMinutes(
  intervals: ReadonlyArray<{ startMs: number; endMs: number }>,
  windowStartMs: number,
  windowEndMs: number,
): number {
  if (windowEndMs <= windowStartMs || intervals.length === 0) {
    return 0;
  }

  const clipped: Array<{ startMs: number; endMs: number }> = [];
  for (const item of intervals) {
    const startMs = Math.max(windowStartMs, item.startMs);
    const endMs = Math.min(windowEndMs, item.endMs);
    if (endMs > startMs) {
      clipped.push({ startMs, endMs });
    }
  }

  if (clipped.length === 0) return 0;

  clipped.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
  let mergedMs = 0;
  let curStart = clipped[0]!.startMs;
  let curEnd = clipped[0]!.endMs;

  for (let i = 1; i < clipped.length; i++) {
    const next = clipped[i]!;
    if (next.startMs <= curEnd) {
      if (next.endMs > curEnd) curEnd = next.endMs;
    } else {
      mergedMs += curEnd - curStart;
      curStart = next.startMs;
      curEnd = next.endMs;
    }
  }
  mergedMs += curEnd - curStart;

  return Math.round(mergedMs / 60_000);
}

function computeCapacityMetrics(params: {
  date: string;
  timezone: string;
  dailyBudgetMinutes: number;
  habitReservedMinutes: number;
  calendarBusyMinutes: number;
  plannedTaskMinutes: number;
  completedTodayMinutes: number;
  calibratedTaskCount: number;
}): DailyCapacityDTO {
  const dailyBudgetMinutes = Math.max(0, Math.round(params.dailyBudgetMinutes));
  const habitReservedMinutes = Math.max(0, Math.round(params.habitReservedMinutes));
  const calendarBusyMinutes = Math.max(0, Math.round(params.calendarBusyMinutes));
  const plannedTaskMinutes = Math.max(0, Math.round(params.plannedTaskMinutes));
  const completedTodayMinutes = Math.max(
    0,
    Math.round(params.completedTodayMinutes),
  );
  const availableForTasksMinutes = Math.max(
    0,
    dailyBudgetMinutes - habitReservedMinutes - calendarBusyMinutes,
  );
  const utilizationPct =
    availableForTasksMinutes > 0
      ? Math.round((plannedTaskMinutes / availableForTasksMinutes) * 100)
      : plannedTaskMinutes > 0
        ? 100
        : 0;
  const overcommitMinutes = Math.max(
    0,
    plannedTaskMinutes - availableForTasksMinutes,
  );
  const isOvercommitted = overcommitMinutes > 0;
  const remainingMinutes = Math.max(
    0,
    availableForTasksMinutes - plannedTaskMinutes,
  );

  return {
    date: params.date,
    timezone: params.timezone,
    dailyBudgetMinutes,
    habitReservedMinutes,
    calendarBusyMinutes,
    plannedTaskMinutes,
    completedTodayMinutes,
    availableForTasksMinutes,
    remainingMinutes,
    utilizationPct,
    isOvercommitted,
    overcommitMinutes,
    calibratedTaskCount: params.calibratedTaskCount,
  };
}

/**
 * Pure ranking helper for auto-deferring lowest-leverage tasks first:
 * 1. Priority: LOW -> MEDIUM -> HIGH
 * 2. No active focus progress first (tasks already worked on stay higher leverage)
 * 3. Larger calibrated effort first (frees the overcommit gap in fewer moves)
 * 4. Newer creation date first as deterministic tie-breaker
 */
export function rankTasksForDeferral<
  T extends Pick<
    EvaluatedTodayTask,
    "priority" | "hasFocusProgress" | "calibratedMinutes" | "createdAt"
  >,
>(eligibleTasks: T[]): T[] {
  return [...eligibleTasks].sort((a, b) => {
    const prioDiff =
      PRIORITY_LEVERAGE_RANK[a.priority] - PRIORITY_LEVERAGE_RANK[b.priority];
    if (prioDiff !== 0) return prioDiff;

    if (a.hasFocusProgress !== b.hasFocusProgress) {
      return a.hasFocusProgress ? 1 : -1;
    }

    if (b.calibratedMinutes !== a.calibratedMinutes) {
      return b.calibratedMinutes - a.calibratedMinutes;
    }

    return b.createdAt.getTime() - a.createdAt.getTime();
  });
}

async function loadTodayCapacityContext(userId: string) {
  const [userRow] = await db
    .select({
      id: users.id,
      timezone: users.timezone,
      focusDurationMinutes: users.focusDurationMinutes,
      dailyFocusBudgetMinutes: users.dailyFocusBudgetMinutes,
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
  const focusDurationMinutes = Math.max(5, userRow.focusDurationMinutes || 25);
  const dailyBudgetMinutes = Math.max(
    30,
    userRow.dailyFocusBudgetMinutes || 240,
  );
  const workdayStartHour = Math.min(22, Math.max(0, userRow.workdayStartHour ?? 9));
  const workdayEndHour = Math.min(
    23,
    Math.max(workdayStartHour + 1, userRow.workdayEndHour ?? 18),
  );

  const now = new Date();
  const todayDateKey = formatLocalDate(now, timezone);
  const tomorrowDateKey = addDaysToDateKey(todayDateKey, 1);
  const workStartMs = zonedDateTimeToUtcMs(
    todayDateKey,
    workdayStartHour,
    0,
    timezone,
  );
  const workEndMs = zonedDateTimeToUtcMs(
    todayDateKey,
    workdayEndHour,
    0,
    timezone,
  );

  const [
    dailyHabits,
    openDueTasks,
    velocityRows,
    categoryRows,
    userFocusSessions,
    todayCalendarEvents,
  ] = await Promise.all([
    db
      .select({
        id: habits.id,
        estimatedMinutes: habits.estimatedMinutes,
      })
      .from(habits)
      .where(and(eq(habits.userId, userId), eq(habits.frequency, "DAILY"))),
    // Capacity Today scope: all open (non-COMPLETED) tasks with a dueDate on or
    // before today in the user's timezone (Today + Overdue tasks competing for today's budget).
    db
      .select({
        id: tasks.id,
        title: tasks.title,
        priority: tasks.priority,
        categoryId: tasks.categoryId,
        dueDate: tasks.dueDate,
        estimatedPomodoros: tasks.estimatedPomodoros,
        estimatedMinutes: tasks.estimatedMinutes,
        createdAt: tasks.createdAt,
      })
      .from(tasks)
      .where(
        and(
          eq(tasks.userId, userId),
          ne(tasks.status, "COMPLETED"),
          isNotNull(tasks.dueDate),
        ),
      ),
    db
      .select({
        categoryId: userVelocityProfiles.categoryId,
        multiplier: userVelocityProfiles.multiplier,
        sampleCount: userVelocityProfiles.sampleCount,
      })
      .from(userVelocityProfiles)
      .where(eq(userVelocityProfiles.userId, userId)),
    db
      .select({
        id: categories.id,
        name: categories.name,
      })
      .from(categories)
      .where(eq(categories.userId, userId)),
    db
      .select({
        taskId: focusSessions.taskId,
        sessionType: focusSessions.sessionType,
        state: focusSessions.state,
        status: focusSessions.status,
        elapsedSec: focusSessions.elapsedSec,
        actualSeconds: focusSessions.actualSeconds,
        startedAt: focusSessions.startedAt,
        endedAt: focusSessions.endedAt,
      })
      .from(focusSessions)
      .where(
        and(
          eq(focusSessions.userId, userId),
          or(
            inArray(focusSessions.state, ["RUNNING", "PAUSED", "COMPLETED"]),
            inArray(focusSessions.status, ["IN_PROGRESS", "COMPLETED"]),
          ),
        ),
      ),
    db
      .select({
        startAt: calendarEvents.startAt,
        endAt: calendarEvents.endAt,
      })
      .from(calendarEvents)
      .where(
        and(
          eq(calendarEvents.userId, userId),
          eq(calendarEvents.isAllDay, false),
          eq(calendarEvents.isFocusFlowManaged, false),
          lt(calendarEvents.startAt, new Date(workEndMs)),
          gt(calendarEvents.endAt, new Date(workStartMs)),
        ),
      ),
  ]);

  const calendarBusyMinutes = computeMergedBusyMinutes(
    todayCalendarEvents.map((e) => ({
      startMs: e.startAt.getTime(),
      endMs: e.endAt.getTime(),
    })),
    workStartMs,
    workEndMs,
  );

  const categoryNameById = new Map(categoryRows.map((c) => [c.id, c.name]));

  let globalVelocity: VelocityLookupEntry = { multiplier: 1.0, sampleCount: 0 };
  const velocityByCategoryId = new Map<string, VelocityLookupEntry>();
  for (const row of velocityRows) {
    if (row.categoryId === null) {
      globalVelocity = {
        multiplier: row.multiplier,
        sampleCount: row.sampleCount,
      };
    } else {
      velocityByCategoryId.set(row.categoryId, {
        multiplier: row.multiplier,
        sampleCount: row.sampleCount,
      });
    }
  }

  const activeSessionTaskIds = new Set<string>();
  const progressedTaskIds = new Set<string>();
  let completedTodaySeconds = 0;

  for (const session of userFocusSessions) {
    const isActive =
      session.state === "RUNNING" || session.state === "PAUSED";
    if (isActive && session.taskId) {
      activeSessionTaskIds.add(session.taskId);
    }

    const sessionSec =
      session.elapsedSec > 0
        ? session.elapsedSec
        : session.actualSeconds > 0
          ? session.actualSeconds
          : 0;

    if (session.taskId && (isActive || sessionSec > 0)) {
      progressedTaskIds.add(session.taskId);
    }

    const isCompletedFocus =
      session.sessionType === "FOCUS" &&
      (session.state === "COMPLETED" ||
        (session.status === "COMPLETED" && session.state !== "ABANDONED"));
    if (isCompletedFocus) {
      const refDate = session.endedAt ?? session.startedAt;
      if (refDate && formatLocalDate(new Date(refDate), timezone) === todayDateKey) {
        completedTodaySeconds += sessionSec;
      }
    }
  }

  const habitReservedMinutes = dailyHabits.reduce(
    (sum, h) => sum + Math.max(0, h.estimatedMinutes ?? 15),
    0,
  );
  const completedTodayMinutes = Math.round(completedTodaySeconds / 60);

  const evaluatedTasks: EvaluatedTodayTask[] = [];
  let plannedTaskMinutes = 0;
  let calibratedTaskCount = 0;

  for (const task of openDueTasks) {
    if (!task.dueDate) continue;
    const dueDateKey = formatLocalDate(new Date(task.dueDate), timezone);
    // Include tasks due today and overdue tasks competing for today's budget
    if (dueDateKey > todayDateKey) continue;

    const basePomodoros =
      task.estimatedPomodoros && task.estimatedPomodoros > 0
        ? task.estimatedPomodoros
        : 1;

    const categoryProfile = task.categoryId
      ? velocityByCategoryId.get(task.categoryId)
      : undefined;
    const chosenProfile =
      categoryProfile && categoryProfile.sampleCount >= MIN_CALIBRATION_SAMPLES
        ? categoryProfile
        : globalVelocity;

    const calibration = applyCalibration(
      basePomodoros,
      chosenProfile.multiplier,
      chosenProfile.sampleCount,
    );

    const estimatedMinutes = Math.round(basePomodoros * focusDurationMinutes);
    const calibratedMinutes = Math.max(
      1,
      Math.round(calibration.calibratedPomodoros * focusDurationMinutes),
    );

    plannedTaskMinutes += calibratedMinutes;
    if (calibration.isCalibrated) {
      calibratedTaskCount += 1;
    }

    evaluatedTasks.push({
      id: task.id,
      title: task.title,
      priority: task.priority,
      categoryId: task.categoryId ?? null,
      categoryName: task.categoryId
        ? (categoryNameById.get(task.categoryId) ?? null)
        : null,
      dueDate: task.dueDate,
      dueDateKey,
      createdAt: task.createdAt,
      estimatedMinutes,
      calibratedMinutes,
      isCalibrated: calibration.isCalibrated,
      hasActiveSession: activeSessionTaskIds.has(task.id),
      hasFocusProgress: progressedTaskIds.has(task.id),
    });
  }

  const capacity = computeCapacityMetrics({
    date: todayDateKey,
    timezone,
    dailyBudgetMinutes,
    habitReservedMinutes,
    calendarBusyMinutes,
    plannedTaskMinutes,
    completedTodayMinutes,
    calibratedTaskCount,
  });

  return {
    timezone,
    todayDateKey,
    tomorrowDateKey,
    dailyBudgetMinutes,
    habitReservedMinutes,
    calendarBusyMinutes,
    completedTodayMinutes,
    capacity,
    evaluatedTasks,
  };
}

/**
 * Computes today's daily focus capacity physics for the user, including daily
 * habit reservations, velocity-calibrated Today + Overdue task effort, and
 * overcommitment metrics.
 */
export async function getTodayCapacity(
  userId: string,
): Promise<DailyCapacityDTO> {
  const ctx = await loadTodayCapacityContext(userId);
  return ctx.capacity;
}

function buildDeferralReason(
  task: EvaluatedTodayTask,
  explicitSelection: boolean,
): string {
  if (explicitSelection) {
    return "Selected for deferral to tomorrow";
  }
  const priorityLabel =
    task.priority === "LOW"
      ? "Low-priority"
      : task.priority === "MEDIUM"
        ? "Medium-priority"
        : "High-priority";
  const progressLabel = task.hasFocusProgress
    ? "with partial focus progress"
    : "with no focus progress yet";
  return `${priorityLabel} task ${progressLabel} (${task.calibratedMinutes}m calibrated effort)`;
}

/**
 * Deterministically selects (or defers, when `dryRun` is false) the lowest-leverage
 * open Today/Overdue tasks to tomorrow to relieve daily overcommitment.
 * Tasks linked to an active `RUNNING` or `PAUSED` focus session are never deferred.
 */
export async function autoDeferLowestLeverage(
  userId: string,
  options: AutoDeferOptions = {},
): Promise<AutoDeferResult> {
  const dryRun = options.dryRun === true;
  const ctx = await loadTodayCapacityContext(userId);
  const explicitIds = options.taskIds?.length
    ? new Set(options.taskIds)
    : null;

  const eligibleTasks = ctx.evaluatedTasks.filter((t) => !t.hasActiveSession);

  let selectedTasks: EvaluatedTodayTask[] = [];

  if (explicitIds) {
    selectedTasks = eligibleTasks.filter((t) => explicitIds.has(t.id));
  } else if (ctx.capacity.isOvercommitted) {
    const ranked = rankTasksForDeferral(eligibleTasks);
    let remainingOvercommit = ctx.capacity.overcommitMinutes;
    for (const candidate of ranked) {
      if (remainingOvercommit <= 0) break;
      selectedTasks.push(candidate);
      remainingOvercommit -= candidate.calibratedMinutes;
    }
  }

  const candidates: AutoDeferCandidateDTO[] = selectedTasks.map((task) => ({
    taskId: task.id,
    title: task.title,
    priority: task.priority,
    categoryId: task.categoryId,
    categoryName: task.categoryName,
    dueDate: task.dueDate ? task.dueDate.toISOString() : null,
    estimatedMinutes: task.estimatedMinutes,
    calibratedMinutes: task.calibratedMinutes,
    recommendedDueDate: ctx.tomorrowDateKey,
    reason: buildDeferralReason(task, Boolean(explicitIds)),
  }));

  const freedMinutes = selectedTasks.reduce(
    (sum, t) => sum + t.calibratedMinutes,
    0,
  );
  const deferredCalibratedCount = selectedTasks.filter(
    (t) => t.isCalibrated,
  ).length;

  const previewCapacity = computeCapacityMetrics({
    date: ctx.todayDateKey,
    timezone: ctx.timezone,
    dailyBudgetMinutes: ctx.dailyBudgetMinutes,
    habitReservedMinutes: ctx.habitReservedMinutes,
    calendarBusyMinutes: ctx.calendarBusyMinutes,
    plannedTaskMinutes: Math.max(
      0,
      ctx.capacity.plannedTaskMinutes - freedMinutes,
    ),
    completedTodayMinutes: ctx.completedTodayMinutes,
    calibratedTaskCount: Math.max(
      0,
      ctx.capacity.calibratedTaskCount - deferredCalibratedCount,
    ),
  });

  if (dryRun) {
    return {
      committed: false,
      deferredCount: candidates.length,
      freedMinutes,
      targetDate: ctx.tomorrowDateKey,
      deferredTasks: candidates,
      newCapacityPreview: previewCapacity,
      updatedCapacity: previewCapacity,
    };
  }

  if (selectedTasks.length > 0) {
    const tomorrowDueDate = new Date(`${ctx.tomorrowDateKey}T12:00:00.000Z`);
    const idsToDefer = selectedTasks.map((t) => t.id);

    await db.transaction(async (tx) => {
      await tx
        .update(tasks)
        .set({
          dueDate: tomorrowDueDate,
          updatedAt: new Date(),
        })
        .where(and(eq(tasks.userId, userId), inArray(tasks.id, idsToDefer)));
    });
  }

  const updatedCapacity = await getTodayCapacity(userId);

  return {
    committed: true,
    deferredCount: candidates.length,
    freedMinutes,
    targetDate: ctx.tomorrowDateKey,
    deferredTasks: candidates,
    updatedCapacity,
  };
}
