import { and, asc, eq, gt, inArray, isNull, or } from "drizzle-orm";
import type {
  CalibrationConfidence,
  CategoryVelocityDTO,
  ChronotypeHourDTO,
  VelocityProfileDTO,
} from "../../../../shared/types/calibration.js";
import { db } from "../../../../src/db/index.js";
import {
  categories,
  focusSessions,
  tasks,
  users,
  userVelocityProfiles,
} from "../../../../src/db/schema.js";

export const MIN_MULTIPLIER = 0.5;
export const MAX_MULTIPLIER = 3.0;
export const DEFAULT_EWMA_ALPHA = 0.25;
export const MIN_CALIBRATION_SAMPLES = 2;
export const MIN_CHRONOTYPE_PEAK_SESSIONS = 2;

export interface CalibrationResult {
  calibratedPomodoros: number;
  appliedMultiplier: number;
  isCalibrated: boolean;
}

export interface VelocityTaskSample {
  categoryId: string | null;
  estimatedPomodoros: number;
  actualPomodoros: number;
}

export interface VelocityBucketRollup {
  categoryId: string | null;
  multiplier: number;
  sampleCount: number;
  avgEstimatedPomodoros: number;
  avgActualPomodoros: number;
}

export interface ChronotypeSessionInput {
  startedAt: Date | string;
  state: "RUNNING" | "PAUSED" | "COMPLETED" | "ABANDONED";
  status?: "IN_PROGRESS" | "COMPLETED" | "CANCELLED" | null;
  elapsedSec?: number | null;
  actualSeconds?: number | null;
  plannedDurationSec?: number | null;
  plannedMinutes?: number | null;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function roundTo2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

/**
 * Computes the next Exponentially Weighted Moving Average (EWMA) multiplier
 * from a single task completion ratio (`actualPomodoros / estimatedPomodoros`).
 *
 * Clamps both the individual sample ratio and the resulting multiplier to `[0.5, 3.0]`
 * and rounds to 2 decimal places. Guards against non-positive or non-finite inputs.
 */
export function computeEwmaMultiplier(
  previousMultiplier: number,
  actualPomodoros: number,
  estimatedPomodoros: number,
  alpha: number = DEFAULT_EWMA_ALPHA,
): number {
  const safePrev = Number.isFinite(previousMultiplier)
    ? clamp(previousMultiplier, MIN_MULTIPLIER, MAX_MULTIPLIER)
    : 1.0;

  if (
    !Number.isFinite(estimatedPomodoros) ||
    estimatedPomodoros <= 0 ||
    !Number.isFinite(actualPomodoros) ||
    actualPomodoros <= 0
  ) {
    return roundTo2(safePrev);
  }

  const safeAlpha = Number.isFinite(alpha) ? clamp(alpha, 0, 1) : DEFAULT_EWMA_ALPHA;
  const ratio = clamp(
    actualPomodoros / estimatedPomodoros,
    MIN_MULTIPLIER,
    MAX_MULTIPLIER,
  );
  const next = safeAlpha * ratio + (1 - safeAlpha) * safePrev;
  return roundTo2(clamp(next, MIN_MULTIPLIER, MAX_MULTIPLIER));
}

/**
 * Maps historical sample count to calibration confidence tier:
 * - 0 -> COLD_START
 * - 1-2 -> LOW
 * - 3-7 -> MEDIUM
 * - 8+ -> HIGH
 */
export function getConfidenceLevel(sampleCount: number): CalibrationConfidence {
  if (!Number.isFinite(sampleCount) || sampleCount <= 0) {
    return "COLD_START";
  }
  if (sampleCount <= 2) {
    return "LOW";
  }
  if (sampleCount <= 7) {
    return "MEDIUM";
  }
  return "HIGH";
}

/**
 * Applies a velocity multiplier to a base Pomodoro estimate only once
 * `sampleCount >= 2` to avoid cold-start distortion from a single outlier.
 */
export function applyCalibration(
  basePomodoros: number,
  multiplier: number,
  sampleCount: number,
): CalibrationResult {
  if (!Number.isFinite(basePomodoros) || basePomodoros <= 0) {
    return {
      calibratedPomodoros: 0,
      appliedMultiplier: 1.0,
      isCalibrated: false,
    };
  }

  const safeBase = roundTo2(basePomodoros);

  if (
    !Number.isFinite(sampleCount) ||
    sampleCount < MIN_CALIBRATION_SAMPLES ||
    !Number.isFinite(multiplier) ||
    multiplier <= 0
  ) {
    return {
      calibratedPomodoros: safeBase,
      appliedMultiplier: 1.0,
      isCalibrated: false,
    };
  }

  const appliedMultiplier = roundTo2(
    clamp(multiplier, MIN_MULTIPLIER, MAX_MULTIPLIER),
  );
  return {
    calibratedPomodoros: roundTo2(basePomodoros * appliedMultiplier),
    appliedMultiplier,
    isCalibrated: true,
  };
}

/**
 * Deterministically folds chronologically ordered task samples into a global
 * baseline (`categoryId: null`) plus per-category EWMA rollups.
 */
export function computeVelocityRollups(
  samples: VelocityTaskSample[],
  alpha: number = DEFAULT_EWMA_ALPHA,
): {
  global: VelocityBucketRollup;
  byCategory: VelocityBucketRollup[];
} {
  interface MutableBucket {
    categoryId: string | null;
    multiplier: number;
    sampleCount: number;
    totalEstimated: number;
    totalActual: number;
  }

  const createBucket = (categoryId: string | null): MutableBucket => ({
    categoryId,
    multiplier: 1.0,
    sampleCount: 0,
    totalEstimated: 0,
    totalActual: 0,
  });

  const applySample = (bucket: MutableBucket, est: number, act: number) => {
    bucket.multiplier = computeEwmaMultiplier(bucket.multiplier, act, est, alpha);
    bucket.sampleCount += 1;
    bucket.totalEstimated += est;
    bucket.totalActual += act;
  };

  const globalBucket = createBucket(null);
  const categoryBuckets = new Map<string, MutableBucket>();

  for (const sample of samples) {
    if (
      !Number.isFinite(sample.estimatedPomodoros) ||
      sample.estimatedPomodoros <= 0 ||
      !Number.isFinite(sample.actualPomodoros) ||
      sample.actualPomodoros <= 0
    ) {
      continue;
    }

    applySample(globalBucket, sample.estimatedPomodoros, sample.actualPomodoros);

    if (sample.categoryId) {
      let bucket = categoryBuckets.get(sample.categoryId);
      if (!bucket) {
        bucket = createBucket(sample.categoryId);
        categoryBuckets.set(sample.categoryId, bucket);
      }
      applySample(bucket, sample.estimatedPomodoros, sample.actualPomodoros);
    }
  }

  const finalize = (bucket: MutableBucket): VelocityBucketRollup => ({
    categoryId: bucket.categoryId,
    multiplier: roundTo2(bucket.multiplier),
    sampleCount: bucket.sampleCount,
    avgEstimatedPomodoros:
      bucket.sampleCount > 0
        ? roundTo2(bucket.totalEstimated / bucket.sampleCount)
        : 0,
    avgActualPomodoros:
      bucket.sampleCount > 0
        ? roundTo2(bucket.totalActual / bucket.sampleCount)
        : 0,
  });

  return {
    global: finalize(globalBucket),
    byCategory: Array.from(categoryBuckets.values()).map(finalize),
  };
}

/**
 * Extracts local hour-of-day (`0..23`) for a timestamp in the given IANA timezone.
 * Falls back safely to UTC if the timezone string is invalid.
 */
export function getLocalHourInTimezone(date: Date, timezone: string): number {
  const safeTz = timezone?.trim() || "UTC";
  try {
    const formatted = new Intl.DateTimeFormat("en-US", {
      timeZone: safeTz,
      hour: "2-digit",
      hourCycle: "h23",
    }).format(date);
    const parsed = Number.parseInt(formatted, 10);
    if (Number.isNaN(parsed)) return date.getUTCHours();
    return parsed === 24 ? 0 : clamp(parsed, 0, 23);
  } catch {
    return date.getUTCHours();
  }
}

function resolveSessionDurationSeconds(session: {
  elapsedSec?: number | null;
  actualSeconds?: number | null;
  plannedDurationSec?: number | null;
  plannedMinutes?: number | null;
}): number {
  if (typeof session.elapsedSec === "number" && session.elapsedSec > 0) {
    return session.elapsedSec;
  }
  if (typeof session.actualSeconds === "number" && session.actualSeconds > 0) {
    return session.actualSeconds;
  }
  if (
    typeof session.plannedDurationSec === "number" &&
    session.plannedDurationSec > 0
  ) {
    return session.plannedDurationSec;
  }
  if (typeof session.plannedMinutes === "number" && session.plannedMinutes > 0) {
    return session.plannedMinutes * 60;
  }
  return 0;
}

/**
 * Buckets historical focus sessions by local hour-of-day (`0..23`) in the user's
 * timezone and extracts up to 3 `peakHours` (hours with >= 2 sessions ranked by
 * completionRate desc, completedCount desc, totalFocusMinutes desc, hour asc).
 */
export function computeChronotypeFromSessions(
  sessions: ChronotypeSessionInput[],
  timezone: string,
): { chronotype: ChronotypeHourDTO[]; peakHours: number[] } {
  const buckets = Array.from({ length: 24 }, (_, hour) => ({
    hour,
    completedCount: 0,
    abandonedCount: 0,
    totalFocusSeconds: 0,
  }));

  for (const session of sessions) {
    const isCompleted =
      session.state === "COMPLETED" ||
      (session.status === "COMPLETED" && session.state !== "ABANDONED");
    const isAbandoned =
      session.state === "ABANDONED" ||
      (session.status === "CANCELLED" && session.state !== "COMPLETED");

    if (!isCompleted && !isAbandoned) {
      continue;
    }

    const startedDate =
      session.startedAt instanceof Date
        ? session.startedAt
        : new Date(session.startedAt);
    if (Number.isNaN(startedDate.getTime())) {
      continue;
    }

    const hour = getLocalHourInTimezone(startedDate, timezone);
    const bucket = buckets[hour];
    if (!bucket) continue;

    if (isCompleted) {
      bucket.completedCount += 1;
    } else if (isAbandoned) {
      bucket.abandonedCount += 1;
    }

    bucket.totalFocusSeconds += resolveSessionDurationSeconds(session);
  }

  const chronotype: ChronotypeHourDTO[] = buckets.map((bucket) => {
    const total = bucket.completedCount + bucket.abandonedCount;
    return {
      hour: bucket.hour,
      completedCount: bucket.completedCount,
      abandonedCount: bucket.abandonedCount,
      completionRate: total > 0 ? roundTo2(bucket.completedCount / total) : 0,
      totalFocusMinutes: roundTo2(bucket.totalFocusSeconds / 60),
    };
  });

  const peakHours = chronotype
    .filter(
      (entry) =>
        entry.completedCount + entry.abandonedCount >=
        MIN_CHRONOTYPE_PEAK_SESSIONS,
    )
    .sort((a, b) => {
      if (b.completionRate !== a.completionRate) {
        return b.completionRate - a.completionRate;
      }
      if (b.completedCount !== a.completedCount) {
        return b.completedCount - a.completedCount;
      }
      if (b.totalFocusMinutes !== a.totalFocusMinutes) {
        return b.totalFocusMinutes - a.totalFocusMinutes;
      }
      return a.hour - b.hour;
    })
    .slice(0, 3)
    .map((entry) => entry.hour);

  return { chronotype, peakHours };
}

/**
 * Recomputes a user's deterministic global + per-category EWMA velocity multipliers
 * from completed tasks that have `estimatedPomodoros > 0` and their linked
 * completed/abandoned focus sessions, then upserts into `user_velocity_profiles`.
 */
export async function recomputeUserVelocityProfile(
  userId: string,
): Promise<void> {
  const [userRow] = await db
    .select({
      id: users.id,
      focusDurationMinutes: users.focusDurationMinutes,
    })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);

  if (!userRow) {
    return;
  }

  const pomodoroSec = Math.max(1, userRow.focusDurationMinutes || 25) * 60;

  const completedTasks = await db
    .select({
      id: tasks.id,
      categoryId: tasks.categoryId,
      estimatedPomodoros: tasks.estimatedPomodoros,
      completedAt: tasks.completedAt,
      createdAt: tasks.createdAt,
    })
    .from(tasks)
    .where(
      and(
        eq(tasks.userId, userId),
        eq(tasks.status, "COMPLETED"),
        gt(tasks.estimatedPomodoros, 0),
      ),
    )
    .orderBy(asc(tasks.completedAt), asc(tasks.createdAt));

  const taskIds = completedTasks.map((row) => row.id);
  const secondsByTaskId = new Map<string, number>();

  if (taskIds.length > 0) {
    const sessionRows = await db
      .select({
        taskId: focusSessions.taskId,
        elapsedSec: focusSessions.elapsedSec,
        actualSeconds: focusSessions.actualSeconds,
        plannedDurationSec: focusSessions.plannedDurationSec,
        plannedMinutes: focusSessions.plannedMinutes,
      })
      .from(focusSessions)
      .where(
        and(
          eq(focusSessions.userId, userId),
          eq(focusSessions.sessionType, "FOCUS"),
          inArray(focusSessions.taskId, taskIds),
          or(
            inArray(focusSessions.state, ["COMPLETED", "ABANDONED"]),
            inArray(focusSessions.status, ["COMPLETED", "CANCELLED"]),
          ),
        ),
      );

    for (const row of sessionRows) {
      if (!row.taskId) continue;
      const durationSec = resolveSessionDurationSeconds(row);
      if (durationSec <= 0) continue;
      secondsByTaskId.set(
        row.taskId,
        (secondsByTaskId.get(row.taskId) ?? 0) + durationSec,
      );
    }
  }

  const samples: VelocityTaskSample[] = [];
  for (const taskRow of completedTasks) {
    const estimated = taskRow.estimatedPomodoros ?? 0;
    const totalSeconds = secondsByTaskId.get(taskRow.id) ?? 0;
    if (estimated <= 0 || totalSeconds <= 0) {
      continue;
    }
    const actualPomodoros = totalSeconds / pomodoroSec;
    if (actualPomodoros <= 0) {
      continue;
    }
    samples.push({
      categoryId: taskRow.categoryId ?? null,
      estimatedPomodoros: estimated,
      actualPomodoros,
    });
  }

  const { global: globalRollup, byCategory } = computeVelocityRollups(samples);
  const now = new Date();

  await db.transaction(async (tx) => {
    // Upsert global baseline row (`categoryId IS NULL`) via explicit lookup
    // so NULL uniqueness semantics never create duplicate rows across PG versions.
    const [existingGlobal] = await tx
      .select({ id: userVelocityProfiles.id })
      .from(userVelocityProfiles)
      .where(
        and(
          eq(userVelocityProfiles.userId, userId),
          isNull(userVelocityProfiles.categoryId),
        ),
      )
      .limit(1);

    if (existingGlobal) {
      await tx
        .update(userVelocityProfiles)
        .set({
          multiplier: globalRollup.multiplier,
          sampleCount: globalRollup.sampleCount,
          avgEstimatedPomodoros: globalRollup.avgEstimatedPomodoros,
          avgActualPomodoros: globalRollup.avgActualPomodoros,
          updatedAt: now,
        })
        .where(eq(userVelocityProfiles.id, existingGlobal.id));
    } else {
      await tx.insert(userVelocityProfiles).values({
        userId,
        categoryId: null,
        multiplier: globalRollup.multiplier,
        sampleCount: globalRollup.sampleCount,
        avgEstimatedPomodoros: globalRollup.avgEstimatedPomodoros,
        avgActualPomodoros: globalRollup.avgActualPomodoros,
        updatedAt: now,
      });
    }

    const activeCategoryIds = new Set<string>();

    for (const rollup of byCategory) {
      if (!rollup.categoryId) continue;
      activeCategoryIds.add(rollup.categoryId);

      const [existingCategoryRow] = await tx
        .select({ id: userVelocityProfiles.id })
        .from(userVelocityProfiles)
        .where(
          and(
            eq(userVelocityProfiles.userId, userId),
            eq(userVelocityProfiles.categoryId, rollup.categoryId),
          ),
        )
        .limit(1);

      if (existingCategoryRow) {
        await tx
          .update(userVelocityProfiles)
          .set({
            multiplier: rollup.multiplier,
            sampleCount: rollup.sampleCount,
            avgEstimatedPomodoros: rollup.avgEstimatedPomodoros,
            avgActualPomodoros: rollup.avgActualPomodoros,
            updatedAt: now,
          })
          .where(eq(userVelocityProfiles.id, existingCategoryRow.id));
      } else {
        await tx.insert(userVelocityProfiles).values({
          userId,
          categoryId: rollup.categoryId,
          multiplier: rollup.multiplier,
          sampleCount: rollup.sampleCount,
          avgEstimatedPomodoros: rollup.avgEstimatedPomodoros,
          avgActualPomodoros: rollup.avgActualPomodoros,
          updatedAt: now,
        });
      }
    }

    // Reset or prune any stale per-category profile rows that no longer have samples
    const existingRows = await tx
      .select({
        id: userVelocityProfiles.id,
        categoryId: userVelocityProfiles.categoryId,
      })
      .from(userVelocityProfiles)
      .where(eq(userVelocityProfiles.userId, userId));

    const staleIds = existingRows
      .filter(
        (row) => row.categoryId !== null && !activeCategoryIds.has(row.categoryId),
      )
      .map((row) => row.id);

    if (staleIds.length > 0) {
      await tx
        .delete(userVelocityProfiles)
        .where(inArray(userVelocityProfiles.id, staleIds));
    }
  });
}

/**
 * Returns the user's stored velocity calibration profile (global + per-category)
 * alongside their hourly Chronotype Focus Curve in their saved timezone.
 */
export async function getUserVelocityProfile(
  userId: string,
): Promise<VelocityProfileDTO> {
  const [[userRow], profileRows, sessionRows] = await Promise.all([
    db
      .select({
        timezone: users.timezone,
      })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1),
    db
      .select({
        categoryId: userVelocityProfiles.categoryId,
        categoryName: categories.name,
        multiplier: userVelocityProfiles.multiplier,
        sampleCount: userVelocityProfiles.sampleCount,
        avgEstimatedPomodoros: userVelocityProfiles.avgEstimatedPomodoros,
        avgActualPomodoros: userVelocityProfiles.avgActualPomodoros,
        updatedAt: userVelocityProfiles.updatedAt,
      })
      .from(userVelocityProfiles)
      .leftJoin(categories, eq(userVelocityProfiles.categoryId, categories.id))
      .where(eq(userVelocityProfiles.userId, userId)),
    db
      .select({
        startedAt: focusSessions.startedAt,
        state: focusSessions.state,
        status: focusSessions.status,
        elapsedSec: focusSessions.elapsedSec,
        actualSeconds: focusSessions.actualSeconds,
        plannedDurationSec: focusSessions.plannedDurationSec,
        plannedMinutes: focusSessions.plannedMinutes,
      })
      .from(focusSessions)
      .where(
        and(
          eq(focusSessions.userId, userId),
          eq(focusSessions.sessionType, "FOCUS"),
          or(
            inArray(focusSessions.state, ["COMPLETED", "ABANDONED"]),
            inArray(focusSessions.status, ["COMPLETED", "CANCELLED"]),
          ),
        ),
      ),
  ]);

  const timezone = userRow?.timezone || "UTC";

  let globalDto: CategoryVelocityDTO = {
    categoryId: null,
    categoryName: "Global Baseline",
    multiplier: 1.0,
    sampleCount: 0,
    confidence: "COLD_START",
    avgEstimatedPomodoros: 0,
    avgActualPomodoros: 0,
  };

  const byCategory: CategoryVelocityDTO[] = [];
  let latestUpdatedAtMs = 0;

  for (const row of profileRows) {
    const updatedMs = row.updatedAt ? new Date(row.updatedAt).getTime() : 0;
    if (updatedMs > latestUpdatedAtMs) {
      latestUpdatedAtMs = updatedMs;
    }

    const dto: CategoryVelocityDTO = {
      categoryId: row.categoryId,
      categoryName:
        row.categoryId === null
          ? "Global Baseline"
          : (row.categoryName ?? "Uncategorized"),
      multiplier: roundTo2(row.multiplier),
      sampleCount: row.sampleCount,
      confidence: getConfidenceLevel(row.sampleCount),
      avgEstimatedPomodoros: roundTo2(row.avgEstimatedPomodoros),
      avgActualPomodoros: roundTo2(row.avgActualPomodoros),
    };

    if (row.categoryId === null) {
      globalDto = dto;
    } else {
      byCategory.push(dto);
    }
  }

  byCategory.sort((a, b) => {
    if (b.sampleCount !== a.sampleCount) return b.sampleCount - a.sampleCount;
    return a.categoryName.localeCompare(b.categoryName);
  });

  const { chronotype, peakHours } = computeChronotypeFromSessions(
    sessionRows,
    timezone,
  );

  return {
    global: globalDto,
    byCategory,
    chronotype,
    peakHours,
    updatedAt:
      latestUpdatedAtMs > 0
        ? new Date(latestUpdatedAtMs).toISOString()
        : new Date().toISOString(),
  };
}
