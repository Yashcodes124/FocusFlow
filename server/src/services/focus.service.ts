import { Errors } from "../lib/errors.js";
import {
  completeFocusSessionByIdAndUser,
  createFocusSession,
  findFocusSessionByIdAndUser,
  listCompletedFocusSessionsSince,
  listFocusSessionsByUser,
  pauseFocusSessionByIdAndUser,
  resumeFocusSessionByIdAndUser,
} from "../repositories/focus.repository.js";
import { findTaskByIdAndUser } from "../repositories/task.repository.js";
import { addDaysToDateKey, formatLocalDate } from "../utils/streak.js";
import { timerStreamService } from "./timerStreamService.js";
import type {
  CompleteFocusSessionInput,
  PauseFocusSessionInput,
  ResumeFocusSessionInput,
  StartFocusSessionInput,
} from "../validators/focus.validator.js";

export const startFocusSessionService = async (
  userId: string,
  input: StartFocusSessionInput,
) => {
  let taskTitle: string | null = null;
  if (input.taskId) {
    const task = await findTaskByIdAndUser(input.taskId, userId);
    if (!task) {
      throw Errors.badRequest("Selected task was not found");
    }
    taskTitle = task.title;
  }

  const plannedMinutes = input.plannedMinutes ?? 25;
  const session = await createFocusSession({
    userId,
    taskId: input.taskId ?? null,
    sessionType: input.sessionType ?? "FOCUS",
    plannedMinutes,
    notes: input.notes ?? null,
  });

  const now = new Date();
  const remainingSeconds = plannedMinutes * 60;
  timerStreamService.broadcastTimerSnapshot(userId, {
    sessionId: session.id,
    taskId: session.taskId,
    taskTitle,
    sessionType: session.sessionType,
    status: "RUNNING",
    endTime: new Date(now.getTime() + remainingSeconds * 1000).toISOString(),
    remainingSeconds,
    plannedSeconds: remainingSeconds,
    updatedAt: now.toISOString(),
    clientId: input.clientId ?? null,
  });

  return session;
};

export const pauseFocusSessionService = async (
  sessionId: string,
  userId: string,
  input: PauseFocusSessionInput,
) => {
  const existing = await findFocusSessionByIdAndUser(sessionId, userId);
  if (!existing) {
    throw Errors.notFound("Focus session not found");
  }

  const updated = await pauseFocusSessionByIdAndUser(sessionId, userId, {
    remainingSeconds: input.remainingSeconds,
    actualSeconds: input.actualSeconds,
  });

  if (!updated) {
    throw Errors.notFound("Focus session not found");
  }

  const task = updated.taskId
    ? await findTaskByIdAndUser(updated.taskId, userId)
    : null;

  timerStreamService.broadcastTimerSnapshot(userId, {
    sessionId: updated.id,
    taskId: updated.taskId,
    taskTitle: task?.title ?? null,
    sessionType: updated.sessionType,
    status: "PAUSED",
    endTime: null,
    remainingSeconds: input.remainingSeconds,
    plannedSeconds: updated.plannedMinutes * 60,
    updatedAt: new Date().toISOString(),
    clientId: input.clientId ?? null,
  });

  return updated;
};

export const resumeFocusSessionService = async (
  sessionId: string,
  userId: string,
  input: ResumeFocusSessionInput,
) => {
  const existing = await findFocusSessionByIdAndUser(sessionId, userId);
  if (!existing) {
    throw Errors.notFound("Focus session not found");
  }

  const updated = await resumeFocusSessionByIdAndUser(sessionId, userId, {
    remainingSeconds: input.remainingSeconds,
  });

  if (!updated) {
    throw Errors.notFound("Focus session not found");
  }

  const task = updated.taskId
    ? await findTaskByIdAndUser(updated.taskId, userId)
    : null;
  const now = new Date();

  timerStreamService.broadcastTimerSnapshot(userId, {
    sessionId: updated.id,
    taskId: updated.taskId,
    taskTitle: task?.title ?? null,
    sessionType: updated.sessionType,
    status: "RUNNING",
    endTime: new Date(
      now.getTime() + input.remainingSeconds * 1000,
    ).toISOString(),
    remainingSeconds: input.remainingSeconds,
    plannedSeconds: updated.plannedMinutes * 60,
    updatedAt: now.toISOString(),
    clientId: input.clientId ?? null,
  });

  return updated;
};

export const completeFocusSessionService = async (
  sessionId: string,
  userId: string,
  input: CompleteFocusSessionInput,
) => {
  const existing = await findFocusSessionByIdAndUser(sessionId, userId);
  if (!existing) {
    throw Errors.notFound("Focus session not found");
  }

  const finalStatus = input.status ?? "COMPLETED";
  const updated = await completeFocusSessionByIdAndUser(sessionId, userId, {
    actualSeconds: input.actualSeconds,
    status: finalStatus,
    notes: input.notes,
  });

  if (!updated) {
    throw Errors.notFound("Focus session not found");
  }

  const task = updated.taskId
    ? await findTaskByIdAndUser(updated.taskId, userId)
    : null;

  timerStreamService.broadcastTimerSnapshot(userId, {
    sessionId: updated.id,
    taskId: updated.taskId,
    taskTitle: task?.title ?? null,
    sessionType: updated.sessionType,
    status: finalStatus === "COMPLETED" ? "COMPLETED" : "CANCELLED",
    endTime: null,
    remainingSeconds: 0,
    plannedSeconds: updated.plannedMinutes * 60,
    updatedAt: new Date().toISOString(),
    clientId: input.clientId ?? null,
  });

  return updated;
};

export const getFocusOverviewService = async (
  userId: string,
  timeZone = "UTC",
) => {
  const now = new Date();
  const sevenDaysAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
  const todayKey = formatLocalDate(now, timeZone);

  const [recentSessions, completedLast7Days] = await Promise.all([
    listFocusSessionsByUser(userId, 25),
    listCompletedFocusSessionsSince(userId, sevenDaysAgo),
  ]);

  const dailyBuckets = new Map<string, { focusSeconds: number; sessions: number }>();
  for (let offset = -6; offset <= 0; offset++) {
    dailyBuckets.set(addDaysToDateKey(todayKey, offset), {
      focusSeconds: 0,
      sessions: 0,
    });
  }

  let todayFocusSeconds = 0;
  let todayCompletedSessions = 0;
  let weeklyFocusSeconds = 0;

  for (const session of completedLast7Days) {
    if (session.sessionType !== "FOCUS") continue;
    const key = formatLocalDate(session.startedAt, timeZone);
    const bucket = dailyBuckets.get(key);
    if (bucket) {
      bucket.focusSeconds += session.actualSeconds;
      bucket.sessions += 1;
    }
    weeklyFocusSeconds += session.actualSeconds;
    if (key === todayKey) {
      todayFocusSeconds += session.actualSeconds;
      todayCompletedSessions += 1;
    }
  }

  const dailyHistory = Array.from(dailyBuckets.entries()).map(
    ([date, stats]) => ({
      date,
      focusMinutes: Math.round(stats.focusSeconds / 60),
      sessions: stats.sessions,
    }),
  );

  return {
    todayFocusMinutes: Math.round(todayFocusSeconds / 60),
    todayFocusSeconds,
    todayCompletedSessions,
    weeklyFocusMinutes: Math.round(weeklyFocusSeconds / 60),
    dailyHistory,
    recentSessions,
  };
};
