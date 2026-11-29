import { and, eq, inArray, isNotNull, ne } from "drizzle-orm";
import {
  Router,
  type NextFunction,
  type Request,
  type Response,
  type Router as ExpressRouter,
} from "express";
import { z } from "zod";
import { db } from "../../../src/db/index.js";
import {
  categories,
  focusInterruptions,
  focusSessions,
  habitCompletions,
  habits,
  tasks,
  users,
} from "../../../src/db/schema.js";
import { Errors } from "../lib/errors.js";
import { authMiddleware } from "../middlewares/auth.middleware.js";
import { getTodayCapacity } from "../services/capacity/capacityService.js";
import {
  addDaysToDateKey,
  diffDaysBetweenKeys,
  formatLocalDate,
} from "../utils/streak.js";
import {
  loadDayScheduleForUser,
  proposeDayScheduleForUser,
} from "./schedule.routes.js";

const morningTriageSchema = z.object({
  decisions: z
    .array(
      z.object({
        taskId: z.string().uuid(),
        action: z.enum(["today", "tomorrow", "archive"]),
      }),
    )
    .min(1)
    .max(100),
});

function formatInterruptionLabel(source: string): string {
  switch (source) {
    case "MEETING":
      return "Meetings";
    case "SLACK_OR_CHAT":
      return "Slack / Chat";
    case "BLOCKER":
      return "Blockers";
    case "CONTEXT_SWITCH":
      return "Context Switches";
    case "FATIGUE":
      return "Fatigue";
    default:
      return "Other";
  }
}

function buildEveningMarkdownSummary(params: {
  date: string;
  plannedPomodoros: number;
  completedPomodoros: number;
  focusMinutes: number;
  completedTaskTitles: string[];
  openTodayTasksCount: number;
  habitsCompletedCount: number;
  habitsTotalCount: number;
  interruptionBreakdown: Record<string, number>;
}): string {
  const lines: string[] = [
    `## Daily Work Log — ${params.date}`,
    "",
    "### Focus Summary",
    `- **Focus Time:** ${params.focusMinutes} min (${params.completedPomodoros} / ${params.plannedPomodoros} Pomodoros completed)`,
    `- **Tasks Completed:** ${params.completedTaskTitles.length} (${params.openTodayTasksCount} open remaining)`,
    `- **Daily Habits:** ${params.habitsCompletedCount} / ${params.habitsTotalCount} completed`,
  ];

  if (params.completedTaskTitles.length > 0) {
    lines.push("", "### Shipped Today");
    for (const title of params.completedTaskTitles) {
      lines.push(`- [x] ${title}`);
    }
  }

  const interruptionEntries = Object.entries(params.interruptionBreakdown).filter(
    ([, count]) => count > 0,
  );
  if (interruptionEntries.length > 0) {
    lines.push("", "### Interruptions Logged");
    for (const [source, count] of interruptionEntries.sort(
      (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
    )) {
      lines.push(`- ${formatInterruptionLabel(source)}: ${count}`);
    }
  }

  return lines.join("\n");
}

const router: ExpressRouter = Router();
router.use(authMiddleware);

router.get(
  "/morning",
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const userId = req.user?.userId;
      if (!userId) throw Errors.unauthorized();

      const [userRow] = await db
        .select({
          timezone: users.timezone,
          focusDurationMinutes: users.focusDurationMinutes,
        })
        .from(users)
        .where(eq(users.id, userId))
        .limit(1);

      if (!userRow) throw Errors.notFound("User not found");

      const timezone = userRow.timezone?.trim() || "UTC";
      const focusDurationMinutes = Math.max(
        5,
        userRow.focusDurationMinutes || 25,
      );
      const todayDateKey = formatLocalDate(new Date(), timezone);

      const [
        todayCapacity,
        { schedule },
        proposal,
        openDueTasks,
        categoryRows,
      ] = await Promise.all([
        getTodayCapacity(userId),
        loadDayScheduleForUser(userId, todayDateKey),
        proposeDayScheduleForUser(userId, { date: todayDateKey }),
        db
          .select({
            id: tasks.id,
            title: tasks.title,
            priority: tasks.priority,
            status: tasks.status,
            dueDate: tasks.dueDate,
            estimatedPomodoros: tasks.estimatedPomodoros,
            estimatedMinutes: tasks.estimatedMinutes,
            categoryId: tasks.categoryId,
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
          .select({ id: categories.id, name: categories.name })
          .from(categories)
          .where(eq(categories.userId, userId)),
      ]);

      const categoryNameById = new Map(categoryRows.map((c) => [c.id, c.name]));

      const overdueTasks = openDueTasks
        .filter((task) => {
          if (!task.dueDate) return false;
          const dueKey = formatLocalDate(new Date(task.dueDate), timezone);
          return dueKey < todayDateKey;
        })
        .map((task) => {
          const dueKey = formatLocalDate(new Date(task.dueDate!), timezone);
          const daysOverdue = Math.max(
            1,
            diffDaysBetweenKeys(dueKey, todayDateKey),
          );
          const estimatedMinutes =
            task.estimatedMinutes && task.estimatedMinutes > 0
              ? task.estimatedMinutes
              : (task.estimatedPomodoros && task.estimatedPomodoros > 0
                  ? task.estimatedPomodoros
                  : 1) * focusDurationMinutes;

          return {
            id: task.id,
            title: task.title,
            priority: task.priority,
            status: task.status,
            dueDate: task.dueDate!.toISOString(),
            daysOverdue,
            estimatedPomodoros: task.estimatedPomodoros ?? 1,
            estimatedMinutes,
            categoryId: task.categoryId ?? null,
            categoryName: task.categoryId
              ? (categoryNameById.get(task.categoryId) ?? null)
              : null,
          };
        })
        .sort((a, b) => b.daysOverdue - a.daysOverdue || a.title.localeCompare(b.title));

      return res.status(200).json({
        success: true,
        data: {
          date: todayDateKey,
          timezone,
          overdueTasks,
          todayCapacity,
          todayEvents: schedule.events,
          proposedBlocks: proposal.proposedBlocks,
          unscheduledTasks: proposal.unscheduledTasks,
        },
      });
    } catch (error) {
      return next(error);
    }
  },
);

router.post(
  "/morning/triage",
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const userId = req.user?.userId;
      if (!userId) throw Errors.unauthorized();

      const payload = morningTriageSchema.parse(req.body);
      const [userRow] = await db
        .select({ timezone: users.timezone })
        .from(users)
        .where(eq(users.id, userId))
        .limit(1);

      if (!userRow) throw Errors.notFound("User not found");

      const timezone = userRow.timezone?.trim() || "UTC";
      const todayKey = formatLocalDate(new Date(), timezone);
      const tomorrowKey = addDaysToDateKey(todayKey, 1);

      const uniqueTaskIds = Array.from(
        new Set(payload.decisions.map((d) => d.taskId)),
      );
      const ownedTasks = await db
        .select({ id: tasks.id })
        .from(tasks)
        .where(and(eq(tasks.userId, userId), inArray(tasks.id, uniqueTaskIds)));

      if (ownedTasks.length !== uniqueTaskIds.length) {
        throw Errors.notFound("One or more tasks were not found");
      }

      const todayDueDate = new Date(`${todayKey}T12:00:00.000Z`);
      const tomorrowDueDate = new Date(`${tomorrowKey}T12:00:00.000Z`);
      const now = new Date();

      await db.transaction(async (tx) => {
        for (const decision of payload.decisions) {
          if (decision.action === "today") {
            await tx
              .update(tasks)
              .set({ dueDate: todayDueDate, updatedAt: now })
              .where(
                and(eq(tasks.id, decision.taskId), eq(tasks.userId, userId)),
              );
          } else if (decision.action === "tomorrow") {
            await tx
              .update(tasks)
              .set({ dueDate: tomorrowDueDate, updatedAt: now })
              .where(
                and(eq(tasks.id, decision.taskId), eq(tasks.userId, userId)),
              );
          } else {
            await tx
              .update(tasks)
              .set({
                status: "COMPLETED",
                completedAt: now,
                updatedAt: now,
              })
              .where(
                and(eq(tasks.id, decision.taskId), eq(tasks.userId, userId)),
              );
          }
        }
      });

      return res.status(200).json({
        success: true,
        data: {
          updatedCount: payload.decisions.length,
          todayDate: todayKey,
          tomorrowDate: tomorrowKey,
          decisions: payload.decisions,
        },
      });
    } catch (error) {
      return next(error);
    }
  },
);

router.get(
  "/evening",
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const userId = req.user?.userId;
      if (!userId) throw Errors.unauthorized();

      const [userRow] = await db
        .select({
          timezone: users.timezone,
          focusDurationMinutes: users.focusDurationMinutes,
        })
        .from(users)
        .where(eq(users.id, userId))
        .limit(1);

      if (!userRow) throw Errors.notFound("User not found");

      const timezone = userRow.timezone?.trim() || "UTC";
      const focusDurationMinutes = Math.max(
        5,
        userRow.focusDurationMinutes || 25,
      );
      const todayKey = formatLocalDate(new Date(), timezone);

      const [
        userTasks,
        userSessions,
        userInterruptions,
        dailyHabits,
        todayCompletions,
      ] = await Promise.all([
        db
          .select({
            id: tasks.id,
            title: tasks.title,
            status: tasks.status,
            dueDate: tasks.dueDate,
            completedAt: tasks.completedAt,
            estimatedPomodoros: tasks.estimatedPomodoros,
            estimatedMinutes: tasks.estimatedMinutes,
          })
          .from(tasks)
          .where(eq(tasks.userId, userId)),
        db
          .select({
            sessionType: focusSessions.sessionType,
            state: focusSessions.state,
            status: focusSessions.status,
            elapsedSec: focusSessions.elapsedSec,
            actualSeconds: focusSessions.actualSeconds,
            startedAt: focusSessions.startedAt,
            endedAt: focusSessions.endedAt,
          })
          .from(focusSessions)
          .where(eq(focusSessions.userId, userId)),
        db
          .select({
            source: focusInterruptions.source,
            createdAt: focusInterruptions.createdAt,
          })
          .from(focusInterruptions)
          .where(eq(focusInterruptions.userId, userId)),
        db
          .select({ id: habits.id })
          .from(habits)
          .where(and(eq(habits.userId, userId), eq(habits.frequency, "DAILY"))),
        db
          .select({ habitId: habitCompletions.habitId })
          .from(habitCompletions)
          .where(
            and(
              eq(habitCompletions.userId, userId),
              eq(habitCompletions.completedDate, todayKey),
            ),
          ),
      ]);

      let plannedPomodoros = 0;
      let completedTasksCount = 0;
      let openTodayTasksCount = 0;
      const completedTaskTitles: string[] = [];

      for (const task of userTasks) {
        const dueKey = task.dueDate
          ? formatLocalDate(new Date(task.dueDate), timezone)
          : null;
        const completedKey = task.completedAt
          ? formatLocalDate(new Date(task.completedAt), timezone)
          : null;

        const isCompletedToday =
          task.status === "COMPLETED" && completedKey === todayKey;
        const isOpenTodayOrOverdue =
          task.status !== "COMPLETED" && dueKey !== null && dueKey <= todayKey;

        if (isCompletedToday) {
          completedTasksCount += 1;
          completedTaskTitles.push(task.title);
        }
        if (isOpenTodayOrOverdue) {
          openTodayTasksCount += 1;
        }

        if (isOpenTodayOrOverdue || isCompletedToday || dueKey === todayKey) {
          const pomodoros =
            task.estimatedPomodoros && task.estimatedPomodoros > 0
              ? task.estimatedPomodoros
              : task.estimatedMinutes && task.estimatedMinutes > 0
                ? Math.max(
                    1,
                    Math.round(task.estimatedMinutes / focusDurationMinutes),
                  )
                : 1;
          plannedPomodoros += pomodoros;
        }
      }

      let completedPomodoros = 0;
      let focusSecondsToday = 0;

      for (const session of userSessions) {
        if (session.sessionType !== "FOCUS") continue;
        const refDate = session.endedAt ?? session.startedAt;
        if (formatLocalDate(new Date(refDate), timezone) !== todayKey) continue;

        const sec =
          session.elapsedSec > 0
            ? session.elapsedSec
            : session.actualSeconds > 0
              ? session.actualSeconds
              : 0;

        const isCompleted =
          session.state === "COMPLETED" ||
          (session.status === "COMPLETED" && session.state !== "ABANDONED");
        if (isCompleted) {
          completedPomodoros += 1;
          focusSecondsToday += sec;
        } else if (session.state === "ABANDONED" && sec > 0) {
          focusSecondsToday += sec;
        }
      }

      const focusMinutes = Math.round(focusSecondsToday / 60);

      const interruptionBreakdown: Record<string, number> = {};
      for (const row of userInterruptions) {
        if (formatLocalDate(new Date(row.createdAt), timezone) !== todayKey) {
          continue;
        }
        interruptionBreakdown[row.source] =
          (interruptionBreakdown[row.source] ?? 0) + 1;
      }

      const dailyHabitIds = new Set(dailyHabits.map((h) => h.id));
      const completedDailyHabitIds = new Set(
        todayCompletions
          .map((c) => c.habitId)
          .filter((id) => dailyHabitIds.has(id)),
      );
      const habitsTotalCount = dailyHabits.length;
      const habitsCompletedCount = completedDailyHabitIds.size;

      const markdownSummary = buildEveningMarkdownSummary({
        date: todayKey,
        plannedPomodoros,
        completedPomodoros,
        focusMinutes,
        completedTaskTitles,
        openTodayTasksCount,
        habitsCompletedCount,
        habitsTotalCount,
        interruptionBreakdown,
      });

      return res.status(200).json({
        success: true,
        data: {
          date: todayKey,
          timezone,
          plannedPomodoros,
          completedPomodoros,
          focusMinutes,
          completedTasksCount,
          openTodayTasksCount,
          interruptionBreakdown,
          habitsCompletedCount,
          habitsTotalCount,
          markdownSummary,
        },
      });
    } catch (error) {
      return next(error);
    }
  },
);

export default router;
