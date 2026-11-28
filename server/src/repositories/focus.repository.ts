import { and, desc, eq, gte, inArray, isNull } from "drizzle-orm";
import { db } from "../../../src/db/index.js";
import {
  focusInterruptions,
  focusSessions,
  taskContextSnapshots,
  tasks,
} from "../../../src/db/schema.js";
import { Errors } from "../lib/errors.js";
import type {
  FocusSessionState,
  InterruptionSource,
} from "../../../shared/types/focus.js";

export type FocusSessionRow = typeof focusSessions.$inferSelect;
export type FocusInterruptionRow = typeof focusInterruptions.$inferSelect;
export type TaskContextSnapshotRow = typeof taskContextSnapshots.$inferSelect;

export interface HydratedFocusSession extends FocusSessionRow {
  taskTitle: string | null;
}

export function computeElapsedDeltaSec(
  anchor: Date,
  now: Date,
): number {
  return Math.max(0, Math.floor((now.getTime() - anchor.getTime()) / 1000));
}

export const createFocusSession = async (data: {
  userId: string;
  taskId?: string | null;
  sessionType: "FOCUS" | "SHORT_BREAK" | "LONG_BREAK";
  plannedMinutes: number;
  notes?: string | null;
}): Promise<FocusSessionRow> => {
  const rows = await db
    .insert(focusSessions)
    .values({
      userId: data.userId,
      taskId: data.taskId ?? null,
      sessionType: data.sessionType,
      status: "IN_PROGRESS",
      plannedMinutes: data.plannedMinutes,
      actualSeconds: 0,
      remainingSeconds: data.plannedMinutes * 60,
      pausedAt: null,
      startedAt: new Date(),
      notes: data.notes ?? null,
    })
    .returning();
  return rows[0]!;
};

export const findFocusSessionByIdAndUser = async (
  id: string,
  userId: string,
): Promise<FocusSessionRow | null> => {
  const rows = await db
    .select()
    .from(focusSessions)
    .where(and(eq(focusSessions.id, id), eq(focusSessions.userId, userId)))
    .limit(1);
  return rows[0] ?? null;
};

export const findActiveFocusSessionByUser = async (
  userId: string,
): Promise<FocusSessionRow | null> => {
  const rows = await db
    .select()
    .from(focusSessions)
    .where(
      and(
        eq(focusSessions.userId, userId),
        inArray(focusSessions.state, ["RUNNING", "PAUSED"]),
      ),
    )
    .orderBy(desc(focusSessions.startedAt))
    .limit(1);
  return rows[0] ?? null;
};

export const createServerFocusSession = async (data: {
  userId: string;
  taskId: string | null;
  sessionType: "FOCUS" | "SHORT_BREAK" | "LONG_BREAK";
  plannedDurationSec: number;
  notes?: string | null;
  now: Date;
}): Promise<FocusSessionRow> => {
  const plannedMinutes = Math.max(1, Math.round(data.plannedDurationSec / 60));
  const rows = await db
    .insert(focusSessions)
    .values({
      userId: data.userId,
      taskId: data.taskId,
      sessionType: data.sessionType,
      status: "IN_PROGRESS",
      state: "RUNNING",
      plannedMinutes,
      plannedDurationSec: data.plannedDurationSec,
      actualSeconds: 0,
      elapsedSec: 0,
      remainingSeconds: data.plannedDurationSec,
      startedAt: data.now,
      lastResumedAt: data.now,
      pausedAt: null,
      endedAt: null,
      notes: data.notes ?? null,
      createdAt: data.now,
      updatedAt: data.now,
    })
    .returning();
  return rows[0]!;
};

export const pauseServerFocusSessionTx = async (params: {
  sessionId: string;
  userId: string;
  now: Date;
  interruption?: { source: InterruptionSource; note?: string | null };
  contextSnapshot?: {
    stoppedAt: string;
    nextMicroStep: string;
    referenceUrl?: string | null;
  };
}): Promise<{
  session: FocusSessionRow;
  interruption: FocusInterruptionRow | null;
  contextSnapshot: TaskContextSnapshotRow | null;
}> => {
  return db.transaction(async (tx) => {
    const existingRows = await tx
      .select()
      .from(focusSessions)
      .where(
        and(
          eq(focusSessions.id, params.sessionId),
          eq(focusSessions.userId, params.userId),
        ),
      )
      .limit(1);

    const existing = existingRows[0];
    if (!existing) {
      throw Errors.notFound("Focus session not found");
    }

    if (existing.state !== "RUNNING") {
      throw Errors.conflict(
        `Cannot pause a focus session in ${existing.state} state`,
      );
    }

    if (params.contextSnapshot && !existing.taskId) {
      throw Errors.badRequest(
        "A linked task is required to save a context snapshot",
      );
    }

    const anchor = existing.lastResumedAt ?? existing.startedAt;
    const deltaSec = computeElapsedDeltaSec(anchor, params.now);
    const nextElapsedSec = Math.max(0, existing.elapsedSec) + deltaSec;
    const plannedDurationSec =
      existing.plannedDurationSec ?? existing.plannedMinutes * 60;
    const nextRemainingSec = Math.max(0, plannedDurationSec - nextElapsedSec);

    const updatedRows = await tx
      .update(focusSessions)
      .set({
        state: "PAUSED",
        elapsedSec: nextElapsedSec,
        actualSeconds: nextElapsedSec,
        remainingSeconds: nextRemainingSec,
        pausedAt: params.now,
        updatedAt: params.now,
      })
      .where(
        and(
          eq(focusSessions.id, params.sessionId),
          eq(focusSessions.userId, params.userId),
          eq(focusSessions.state, "RUNNING"),
        ),
      )
      .returning();

    const updated = updatedRows[0];
    if (!updated) {
      throw Errors.conflict("Focus session state changed concurrently");
    }

    let createdInterruption: FocusInterruptionRow | null = null;
    if (params.interruption) {
      const interruptionRows = await tx
        .insert(focusInterruptions)
        .values({
          sessionId: updated.id,
          userId: params.userId,
          source: params.interruption.source,
          note: params.interruption.note ?? null,
          resumedAt: null,
          createdAt: params.now,
        })
        .returning();
      createdInterruption = interruptionRows[0] ?? null;
    }

    let createdSnapshot: TaskContextSnapshotRow | null = null;
    if (params.contextSnapshot && updated.taskId) {
      const snapshotRows = await tx
        .insert(taskContextSnapshots)
        .values({
          taskId: updated.taskId,
          userId: params.userId,
          sessionId: updated.id,
          stoppedAt: params.contextSnapshot.stoppedAt,
          nextMicroStep: params.contextSnapshot.nextMicroStep,
          referenceUrl: params.contextSnapshot.referenceUrl ?? null,
          createdAt: params.now,
        })
        .returning();
      createdSnapshot = snapshotRows[0] ?? null;
    }

    return {
      session: updated,
      interruption: createdInterruption,
      contextSnapshot: createdSnapshot,
    };
  });
};

export const resumeServerFocusSessionTx = async (params: {
  sessionId: string;
  userId: string;
  now: Date;
}): Promise<FocusSessionRow> => {
  return db.transaction(async (tx) => {
    const existingRows = await tx
      .select()
      .from(focusSessions)
      .where(
        and(
          eq(focusSessions.id, params.sessionId),
          eq(focusSessions.userId, params.userId),
        ),
      )
      .limit(1);

    const existing = existingRows[0];
    if (!existing) {
      throw Errors.notFound("Focus session not found");
    }

    if (existing.state !== "PAUSED") {
      throw Errors.conflict(
        `Cannot resume a focus session in ${existing.state} state`,
      );
    }

    const updatedRows = await tx
      .update(focusSessions)
      .set({
        state: "RUNNING",
        lastResumedAt: params.now,
        pausedAt: null,
        updatedAt: params.now,
      })
      .where(
        and(
          eq(focusSessions.id, params.sessionId),
          eq(focusSessions.userId, params.userId),
          eq(focusSessions.state, "PAUSED"),
        ),
      )
      .returning();

    const updated = updatedRows[0];
    if (!updated) {
      throw Errors.conflict("Focus session state changed concurrently");
    }

    // Close the latest open interruption for this session, if any
    const openInterruptions = await tx
      .select({ id: focusInterruptions.id })
      .from(focusInterruptions)
      .where(
        and(
          eq(focusInterruptions.sessionId, updated.id),
          eq(focusInterruptions.userId, params.userId),
          isNull(focusInterruptions.resumedAt),
        ),
      )
      .orderBy(desc(focusInterruptions.createdAt))
      .limit(1);

    const latestOpen = openInterruptions[0];
    if (latestOpen) {
      await tx
        .update(focusInterruptions)
        .set({ resumedAt: params.now })
        .where(eq(focusInterruptions.id, latestOpen.id));
    }

    return updated;
  });
};

export const finishServerFocusSessionTx = async (params: {
  sessionId: string;
  userId: string;
  targetState: Extract<FocusSessionState, "COMPLETED" | "ABANDONED">;
  now: Date;
  notes?: string | null;
  interruption?: { source: InterruptionSource; note?: string | null };
  contextSnapshot?: {
    stoppedAt: string;
    nextMicroStep: string;
    referenceUrl?: string | null;
  };
}): Promise<{
  session: FocusSessionRow;
  interruption: FocusInterruptionRow | null;
  contextSnapshot: TaskContextSnapshotRow | null;
}> => {
  return db.transaction(async (tx) => {
    const existingRows = await tx
      .select()
      .from(focusSessions)
      .where(
        and(
          eq(focusSessions.id, params.sessionId),
          eq(focusSessions.userId, params.userId),
        ),
      )
      .limit(1);

    const existing = existingRows[0];
    if (!existing) {
      throw Errors.notFound("Focus session not found");
    }

    if (existing.state !== "RUNNING" && existing.state !== "PAUSED") {
      const actionVerb =
        params.targetState === "COMPLETED" ? "complete" : "abandon";
      throw Errors.conflict(
        `Cannot ${actionVerb} a focus session in ${existing.state} state`,
      );
    }

    if (params.contextSnapshot && !existing.taskId) {
      throw Errors.badRequest(
        "A linked task is required to save a context snapshot",
      );
    }

    let finalElapsedSec = Math.max(0, existing.elapsedSec);
    if (existing.state === "RUNNING") {
      const anchor = existing.lastResumedAt ?? existing.startedAt;
      finalElapsedSec += computeElapsedDeltaSec(anchor, params.now);
    }

    const legacyStatus =
      params.targetState === "COMPLETED" ? "COMPLETED" : "CANCELLED";

    const updatedRows = await tx
      .update(focusSessions)
      .set({
        state: params.targetState,
        status: legacyStatus,
        elapsedSec: finalElapsedSec,
        actualSeconds: finalElapsedSec,
        remainingSeconds: 0,
        pausedAt: null,
        endedAt: params.now,
        ...(params.notes !== undefined ? { notes: params.notes } : {}),
        updatedAt: params.now,
      })
      .where(
        and(
          eq(focusSessions.id, params.sessionId),
          eq(focusSessions.userId, params.userId),
          inArray(focusSessions.state, ["RUNNING", "PAUSED"]),
        ),
      )
      .returning();

    const updated = updatedRows[0];
    if (!updated) {
      throw Errors.conflict("Focus session state changed concurrently");
    }

    let createdInterruption: FocusInterruptionRow | null = null;
    if (params.interruption) {
      const interruptionRows = await tx
        .insert(focusInterruptions)
        .values({
          sessionId: updated.id,
          userId: params.userId,
          source: params.interruption.source,
          note: params.interruption.note ?? null,
          resumedAt: null,
          createdAt: params.now,
        })
        .returning();
      createdInterruption = interruptionRows[0] ?? null;
    }

    let createdSnapshot: TaskContextSnapshotRow | null = null;
    if (params.contextSnapshot && updated.taskId) {
      const snapshotRows = await tx
        .insert(taskContextSnapshots)
        .values({
          taskId: updated.taskId,
          userId: params.userId,
          sessionId: updated.id,
          stoppedAt: params.contextSnapshot.stoppedAt,
          nextMicroStep: params.contextSnapshot.nextMicroStep,
          referenceUrl: params.contextSnapshot.referenceUrl ?? null,
          createdAt: params.now,
        })
        .returning();
      createdSnapshot = snapshotRows[0] ?? null;
    }

    return {
      session: updated,
      interruption: createdInterruption,
      contextSnapshot: createdSnapshot,
    };
  });
};

export const findLatestTaskContextSnapshot = async (
  taskId: string,
  userId: string,
): Promise<TaskContextSnapshotRow | null> => {
  const rows = await db
    .select()
    .from(taskContextSnapshots)
    .where(
      and(
        eq(taskContextSnapshots.taskId, taskId),
        eq(taskContextSnapshots.userId, userId),
      ),
    )
    .orderBy(desc(taskContextSnapshots.createdAt))
    .limit(1);
  return rows[0] ?? null;
};

export const listSessionInterruptions = async (
  sessionId: string,
  userId: string,
): Promise<FocusInterruptionRow[]> => {
  return db
    .select()
    .from(focusInterruptions)
    .where(
      and(
        eq(focusInterruptions.sessionId, sessionId),
        eq(focusInterruptions.userId, userId),
      ),
    )
    .orderBy(desc(focusInterruptions.createdAt));
};

export const pauseFocusSessionByIdAndUser = async (
  id: string,
  userId: string,
  data: { remainingSeconds: number; actualSeconds?: number },
): Promise<FocusSessionRow | null> => {
  const rows = await db
    .update(focusSessions)
    .set({
      remainingSeconds: data.remainingSeconds,
      ...(data.actualSeconds !== undefined
        ? { actualSeconds: data.actualSeconds }
        : {}),
      pausedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(and(eq(focusSessions.id, id), eq(focusSessions.userId, userId)))
    .returning();
  return rows[0] ?? null;
};

export const resumeFocusSessionByIdAndUser = async (
  id: string,
  userId: string,
  data: { remainingSeconds: number },
): Promise<FocusSessionRow | null> => {
  const rows = await db
    .update(focusSessions)
    .set({
      remainingSeconds: data.remainingSeconds,
      pausedAt: null,
      updatedAt: new Date(),
    })
    .where(and(eq(focusSessions.id, id), eq(focusSessions.userId, userId)))
    .returning();
  return rows[0] ?? null;
};

export const completeFocusSessionByIdAndUser = async (
  id: string,
  userId: string,
  data: {
    actualSeconds: number;
    status: "COMPLETED" | "CANCELLED";
    notes?: string | null;
  },
): Promise<FocusSessionRow | null> => {
  const rows = await db
    .update(focusSessions)
    .set({
      actualSeconds: data.actualSeconds,
      remainingSeconds: 0,
      pausedAt: null,
      status: data.status,
      endedAt: new Date(),
      ...(data.notes !== undefined ? { notes: data.notes } : {}),
      updatedAt: new Date(),
    })
    .where(and(eq(focusSessions.id, id), eq(focusSessions.userId, userId)))
    .returning();
  return rows[0] ?? null;
};

export const listFocusSessionsByUser = async (
  userId: string,
  limit = 30,
): Promise<HydratedFocusSession[]> => {
  const rows = await db
    .select({
      session: focusSessions,
      taskTitle: tasks.title,
    })
    .from(focusSessions)
    .leftJoin(tasks, eq(focusSessions.taskId, tasks.id))
    .where(eq(focusSessions.userId, userId))
    .orderBy(desc(focusSessions.startedAt))
    .limit(limit);

  return rows.map((r) => ({
    ...r.session,
    taskTitle: r.taskTitle ?? null,
  }));
};

export const listCompletedFocusSessionsSince = async (
  userId: string,
  since: Date,
): Promise<FocusSessionRow[]> => {
  return db
    .select()
    .from(focusSessions)
    .where(
      and(
        eq(focusSessions.userId, userId),
        eq(focusSessions.status, "COMPLETED"),
        gte(focusSessions.startedAt, since),
      ),
    )
    .orderBy(desc(focusSessions.startedAt));
};
