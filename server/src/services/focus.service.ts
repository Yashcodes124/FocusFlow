import type {
  ActiveFocusSessionDTO,
  ActiveFocusSessionTaskDTO,
  FocusInterruptionDTO,
  FocusSessionState,
  FocusSseEvent,
  TaskContextSnapshotDTO,
} from "../../../shared/types/focus.js";
import { emitDomainEvent } from "../events/domainBus.js";
import { broadcastToUser } from "../events/sseHub.js";
import { AppError, Errors } from "../lib/errors.js";
import {
  completeFocusSessionByIdAndUser,
  computeElapsedDeltaSec,
  createFocusSession,
  createServerFocusSession,
  findActiveFocusSessionByUser,
  findFocusSessionByIdAndUser,
  findLatestTaskContextSnapshot,
  finishServerFocusSessionTx,
  listCompletedFocusSessionsSince,
  listFocusSessionsByUser,
  listSessionInterruptions,
  pauseFocusSessionByIdAndUser,
  pauseServerFocusSessionTx,
  resumeFocusSessionByIdAndUser,
  resumeServerFocusSessionTx,
  type FocusInterruptionRow,
  type FocusSessionRow,
  type TaskContextSnapshotRow,
} from "../repositories/focus.repository.js";
import { findTaskByIdAndUser } from "../repositories/task.repository.js";
import { addDaysToDateKey, formatLocalDate } from "../utils/streak.js";
import { timerStreamService } from "./timerStreamService.js";
import type {
  AbandonServerFocusSessionInput,
  CompleteFocusSessionInput,
  CompleteServerFocusSessionInput,
  FocusMode,
  PauseFocusSessionInput,
  PauseServerFocusSessionInput,
  ResumeFocusSessionInput,
  ResumeServerFocusSessionInput,
  StartFocusSessionInput,
  StartServerFocusSessionInput,
} from "../validators/focus.validator.js";

export class ActiveFocusSessionConflictError extends AppError {
  public readonly activeSession: ActiveFocusSessionDTO;

  constructor(message: string, activeSession: ActiveFocusSessionDTO) {
    super(message, 409, "CONFLICT");
    this.name = "ActiveFocusSessionConflictError";
    this.activeSession = activeSession;
  }
}

export function mapFocusModeToSessionType(
  mode: FocusMode,
): "FOCUS" | "SHORT_BREAK" | "LONG_BREAK" {
  switch (mode) {
    case "short_break":
      return "SHORT_BREAK";
    case "long_break":
      return "LONG_BREAK";
    case "focus":
    default:
      return "FOCUS";
  }
}

export function computeLiveFocusMetrics(
  session: {
    state: FocusSessionState;
    plannedMinutes: number;
    plannedDurationSec: number | null;
    elapsedSec: number;
    startedAt: Date;
    lastResumedAt: Date | null;
  },
  now: Date = new Date(),
): {
  plannedDurationSec: number;
  elapsedSec: number;
  remainingSec: number;
} {
  const plannedDurationSec =
    session.plannedDurationSec ?? Math.max(60, session.plannedMinutes * 60);

  let elapsedSec = Math.max(0, session.elapsedSec);
  if (session.state === "RUNNING") {
    const anchor = session.lastResumedAt ?? session.startedAt;
    elapsedSec += computeElapsedDeltaSec(anchor, now);
  }

  const remainingSec =
    session.state === "COMPLETED" || session.state === "ABANDONED"
      ? 0
      : Math.max(0, plannedDurationSec - elapsedSec);

  return {
    plannedDurationSec,
    elapsedSec,
    remainingSec,
  };
}

export function toFocusInterruptionDTO(
  row: FocusInterruptionRow,
): FocusInterruptionDTO {
  return {
    id: row.id,
    sessionId: row.sessionId,
    userId: row.userId,
    source: row.source,
    note: row.note ?? null,
    resumedAt: row.resumedAt ? row.resumedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
  };
}

export function toTaskContextSnapshotDTO(
  row: TaskContextSnapshotRow,
): TaskContextSnapshotDTO {
  return {
    id: row.id,
    taskId: row.taskId,
    userId: row.userId,
    sessionId: row.sessionId ?? null,
    stoppedAt: row.stoppedAt,
    nextMicroStep: row.nextMicroStep,
    referenceUrl: row.referenceUrl ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

async function hydrateActiveFocusSessionDTO(
  session: FocusSessionRow,
  userId: string,
  now: Date = new Date(),
): Promise<ActiveFocusSessionDTO> {
  const [taskRow, latestSnapshotRow, interruptionRows] = await Promise.all([
    session.taskId
      ? findTaskByIdAndUser(session.taskId, userId)
      : Promise.resolve(null),
    session.taskId
      ? findLatestTaskContextSnapshot(session.taskId, userId)
      : Promise.resolve(null),
    listSessionInterruptions(session.id, userId),
  ]);

  const metrics = computeLiveFocusMetrics(session, now);

  const task: ActiveFocusSessionTaskDTO | null = taskRow
    ? {
        id: taskRow.id,
        title: taskRow.title,
        priority: taskRow.priority,
        status: taskRow.status,
        pitfallsToAvoid: taskRow.pitfallsToAvoid ?? [],
      }
    : null;

  return {
    id: session.id,
    userId: session.userId,
    taskId: session.taskId ?? null,
    sessionType: session.sessionType,
    state: session.state,
    plannedDurationSec: metrics.plannedDurationSec,
    elapsedSec: metrics.elapsedSec,
    remainingSec: metrics.remainingSec,
    startedAt: session.startedAt.toISOString(),
    pausedAt: session.pausedAt ? session.pausedAt.toISOString() : null,
    lastResumedAt: session.lastResumedAt
      ? session.lastResumedAt.toISOString()
      : null,
    endedAt: session.endedAt ? session.endedAt.toISOString() : null,
    notes: session.notes ?? null,
    task,
    latestContextSnapshot: latestSnapshotRow
      ? toTaskContextSnapshotDTO(latestSnapshotRow)
      : null,
    interruptions: interruptionRows.map(toFocusInterruptionDTO),
    serverTime: now.toISOString(),
  };
}

function broadcastFocusEvent(
  userId: string,
  eventType: FocusSseEvent["type"],
  session: ActiveFocusSessionDTO,
  clientId?: string | null,
  now: Date = new Date(),
): void {
  const payload: FocusSseEvent = {
    type: eventType,
    session,
    clientId: clientId ?? null,
    emittedAt: now.toISOString(),
  };
  broadcastToUser(userId, eventType, payload);
}

function emitFocusDomainEvent(
  userId: string,
  type:
    | "focus.started"
    | "focus.paused"
    | "focus.completed"
    | "focus.abandoned",
  session: ActiveFocusSessionDTO,
  extra: Record<string, unknown> = {},
): void {
  void emitDomainEvent({
    userId,
    type,
    payload: {
      sessionId: session.id,
      taskId: session.taskId,
      taskTitle: session.task?.title ?? null,
      sessionType: session.sessionType,
      state: session.state,
      plannedDurationSec: session.plannedDurationSec,
      elapsedSec: session.elapsedSec,
      ...extra,
    },
  }).catch((error) => {
    console.error(
      `[FocusFlow DomainBus] Failed to emit ${type}:`,
      error instanceof Error ? error.message : error,
    );
  });
}

// --- Phase 1B Server-Authoritative Focus State Machine Services ---

export const getActiveFocusSessionService = async (
  userId: string,
  now: Date = new Date(),
): Promise<ActiveFocusSessionDTO | null> => {
  const active = await findActiveFocusSessionByUser(userId);
  if (!active) {
    return null;
  }
  return hydrateActiveFocusSessionDTO(active, userId, now);
};

export const startServerFocusSessionService = async (
  userId: string,
  input: StartServerFocusSessionInput,
  now: Date = new Date(),
): Promise<ActiveFocusSessionDTO> => {
  const existingActive = await findActiveFocusSessionByUser(userId);
  if (existingActive) {
    const activeDto = await hydrateActiveFocusSessionDTO(
      existingActive,
      userId,
      now,
    );
    throw new ActiveFocusSessionConflictError(
      "An active focus session is already in progress",
      activeDto,
    );
  }

  if (input.taskId) {
    const task = await findTaskByIdAndUser(input.taskId, userId);
    if (!task) {
      throw Errors.badRequest("Selected task was not found");
    }
  }

  const created = await createServerFocusSession({
    userId,
    taskId: input.taskId ?? null,
    sessionType: mapFocusModeToSessionType(input.mode),
    plannedDurationSec: input.plannedDurationSec,
    notes: input.notes ?? null,
    now,
  });

  const dto = await hydrateActiveFocusSessionDTO(created, userId, now);
  broadcastFocusEvent(userId, "focus.updated", dto, input.clientId, now);
  emitFocusDomainEvent(userId, "focus.started", dto);
  return dto;
};

export const pauseServerFocusSessionService = async (
  sessionId: string,
  userId: string,
  input: PauseServerFocusSessionInput = {},
  now: Date = new Date(),
): Promise<{
  session: ActiveFocusSessionDTO;
  interruption: FocusInterruptionDTO | null;
  contextSnapshot: TaskContextSnapshotDTO | null;
}> => {
  const result = await pauseServerFocusSessionTx({
    sessionId,
    userId,
    now,
    interruption: input.interruption,
    contextSnapshot: input.contextSnapshot,
  });

  const dto = await hydrateActiveFocusSessionDTO(result.session, userId, now);
  broadcastFocusEvent(userId, "focus.updated", dto, input.clientId, now);
  emitFocusDomainEvent(userId, "focus.paused", dto, {
    interruptionSource: result.interruption?.source ?? null,
  });

  return {
    session: dto,
    interruption: result.interruption
      ? toFocusInterruptionDTO(result.interruption)
      : null,
    contextSnapshot: result.contextSnapshot
      ? toTaskContextSnapshotDTO(result.contextSnapshot)
      : null,
  };
};

export const resumeServerFocusSessionService = async (
  sessionId: string,
  userId: string,
  input: ResumeServerFocusSessionInput = {},
  now: Date = new Date(),
): Promise<ActiveFocusSessionDTO> => {
  const updated = await resumeServerFocusSessionTx({
    sessionId,
    userId,
    now,
  });

  const dto = await hydrateActiveFocusSessionDTO(updated, userId, now);
  broadcastFocusEvent(userId, "focus.updated", dto, input.clientId, now);
  return dto;
};

export const completeServerFocusSessionService = async (
  sessionId: string,
  userId: string,
  input: CompleteServerFocusSessionInput = {},
  now: Date = new Date(),
): Promise<{
  session: ActiveFocusSessionDTO;
  contextSnapshot: TaskContextSnapshotDTO | null;
}> => {
  const result = await finishServerFocusSessionTx({
    sessionId,
    userId,
    targetState: "COMPLETED",
    now,
    notes: input.notes,
    contextSnapshot: input.contextSnapshot,
  });

  const dto = await hydrateActiveFocusSessionDTO(result.session, userId, now);
  broadcastFocusEvent(userId, "focus.completed", dto, input.clientId, now);
  emitFocusDomainEvent(userId, "focus.completed", dto);

  return {
    session: dto,
    contextSnapshot: result.contextSnapshot
      ? toTaskContextSnapshotDTO(result.contextSnapshot)
      : null,
  };
};

export const abandonServerFocusSessionService = async (
  sessionId: string,
  userId: string,
  input: AbandonServerFocusSessionInput = {},
  now: Date = new Date(),
): Promise<{
  session: ActiveFocusSessionDTO;
  interruption: FocusInterruptionDTO | null;
  contextSnapshot: TaskContextSnapshotDTO | null;
}> => {
  const result = await finishServerFocusSessionTx({
    sessionId,
    userId,
    targetState: "ABANDONED",
    now,
    notes: input.notes,
    interruption: input.interruption,
    contextSnapshot: input.contextSnapshot,
  });

  const dto = await hydrateActiveFocusSessionDTO(result.session, userId, now);
  broadcastFocusEvent(userId, "focus.abandoned", dto, input.clientId, now);
  emitFocusDomainEvent(userId, "focus.abandoned", dto, {
    interruptionSource: result.interruption?.source ?? null,
  });

  return {
    session: dto,
    interruption: result.interruption
      ? toFocusInterruptionDTO(result.interruption)
      : null,
    contextSnapshot: result.contextSnapshot
      ? toTaskContextSnapshotDTO(result.contextSnapshot)
      : null,
  };
};

export const getLatestTaskContextSnapshotService = async (
  taskId: string,
  userId: string,
): Promise<TaskContextSnapshotDTO | null> => {
  const task = await findTaskByIdAndUser(taskId, userId);
  if (!task) {
    throw Errors.notFound("Task not found");
  }

  const latest = await findLatestTaskContextSnapshot(taskId, userId);
  return latest ? toTaskContextSnapshotDTO(latest) : null;
};

// --- Legacy Backward-Compatible Focus Services ---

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
