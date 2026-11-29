import type {
  ProposedBlockDTO,
  RippleRebalanceChangeDTO,
  RippleRebalancePreviewDTO,
  TimeBlockStatus,
  TimeBlockWindowType,
} from "../../../../shared/types/schedule.js";

export const MS_PER_MINUTE = 60_000;
export const MIN_SHALLOW_WINDOW_MINUTES = 25;
export const MIN_DEEP_WINDOW_MINUTES = 75;
export const DEFAULT_BUFFER_MINUTES = 5;
export const DEEP_TASK_MIN_MINUTES = 50;

export interface TimeInterval {
  startMs: number;
  endMs: number;
}

export interface FreeWindow {
  startMs: number;
  endMs: number;
  durationMinutes: number;
  windowType: TimeBlockWindowType;
}

export type NormalizedPriority = "HIGH" | "MEDIUM" | "LOW";
export type PackableTaskPriority =
  | NormalizedPriority
  | "high"
  | "medium"
  | "low";

export interface PackableTaskInput {
  id: string;
  title: string;
  priority: PackableTaskPriority;
  estimatedMinutes: number;
}

export interface LockedBlockInput {
  id?: string;
  taskId?: string;
  title?: string;
  startMs: number;
  endMs: number;
}

export interface PackDayScheduleInput {
  workStartMs: number;
  workEndMs: number;
  minNowMs?: number;
  busyIntervals: ReadonlyArray<TimeInterval>;
  existingLockedBlocks: ReadonlyArray<LockedBlockInput>;
  tasks: ReadonlyArray<PackableTaskInput>;
  peakHours: ReadonlyArray<number>;
  timezone: string;
  bufferMinutes?: number;
}

export interface UnscheduledTaskDTO {
  id: string;
  title: string;
  priority: NormalizedPriority;
  estimatedMinutes: number;
  reason: string;
}

export interface PackDayScheduleResult {
  proposedBlocks: ProposedBlockDTO[];
  unscheduledTasks: UnscheduledTaskDTO[];
  freeWindows: FreeWindow[];
}

export interface RebalanceLockedBlockInput {
  id: string;
  taskId: string;
  title: string;
  startMs: number;
  endMs: number;
  status?: TimeBlockStatus;
  priority?: PackableTaskPriority;
  windowType?: TimeBlockWindowType;
}

export interface RippleRebalanceInput {
  workStartMs: number;
  workEndMs: number;
  nowMs: number;
  busyIntervals: ReadonlyArray<TimeInterval>;
  lockedBlocks: ReadonlyArray<RebalanceLockedBlockInput>;
  peakHours: ReadonlyArray<number>;
  timezone: string;
  bufferMinutes?: number;
}

interface WorkingSlot {
  startMs: number;
  endMs: number;
  originalWindowType: TimeBlockWindowType;
}

interface LocalTimeParts {
  hour: number;
  minute: number;
  second: number;
}

const formatterCache = new Map<string, Intl.DateTimeFormat>();

function getTimezoneFormatter(timezone: string): Intl.DateTimeFormat {
  const key = timezone?.trim() || "UTC";
  const cached = formatterCache.get(key);
  if (cached) {
    return cached;
  }

  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone: key,
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
  } catch {
    const fallback = formatterCache.get("UTC");
    if (fallback) {
      return fallback;
    }
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone: "UTC",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
    formatterCache.set("UTC", formatter);
    return formatter;
  }

  formatterCache.set(key, formatter);
  return formatter;
}

function getLocalTimeParts(ms: number, timezone: string): LocalTimeParts {
  const formatter = getTimezoneFormatter(timezone);
  const parts = formatter.formatToParts(new Date(ms));
  let hour = 0;
  let minute = 0;
  let second = 0;

  for (const part of parts) {
    if (part.type === "hour") {
      hour = Number.parseInt(part.value, 10) || 0;
    } else if (part.type === "minute") {
      minute = Number.parseInt(part.value, 10) || 0;
    } else if (part.type === "second") {
      second = Number.parseInt(part.value, 10) || 0;
    }
  }

  if (hour === 24) {
    hour = 0;
  }

  return { hour, minute, second };
}

function normalizePriority(priority: PackableTaskPriority): NormalizedPriority {
  const upper = priority.toUpperCase();
  if (upper === "HIGH") return "HIGH";
  if (upper === "LOW") return "LOW";
  return "MEDIUM";
}

function priorityRank(priority: NormalizedPriority): number {
  if (priority === "HIGH") return 3;
  if (priority === "MEDIUM") return 2;
  return 1;
}

function roundTo2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function intervalsOverlap(a: TimeInterval, b: TimeInterval): boolean {
  return a.startMs < b.endMs && a.endMs > b.startMs;
}

function normalizePeakHours(peakHours: ReadonlyArray<number>): Set<number> {
  const set = new Set<number>();
  for (const hour of peakHours) {
    if (Number.isInteger(hour) && hour >= 0 && hour <= 23) {
      set.add(hour);
    }
  }
  return set;
}

/**
 * Computes how many milliseconds of `[startMs, endMs)` fall inside local hours
 * belonging to `peakHours` in the given IANA timezone.
 * Jumps directly across local hour boundaries so it is exact across DST and
 * fractional-offset timezones (e.g. Asia/Kolkata UTC+5:30).
 */
export function computePeakOverlapMs(
  startMs: number,
  endMs: number,
  peakHours: ReadonlySet<number>,
  timezone: string,
): number {
  if (peakHours.size === 0 || endMs <= startMs) {
    return 0;
  }

  let cursor = startMs;
  let overlapMs = 0;

  while (cursor < endMs) {
    const { hour, minute, second } = getLocalTimeParts(cursor, timezone);
    const msPastSecond = ((cursor % 1000) + 1000) % 1000;
    const msToNextLocalHour =
      ((60 - minute) * 60 - second) * 1000 - msPastSecond;
    const stepMs = Math.max(1000, msToNextLocalHour);
    const segmentEnd = Math.min(endMs, cursor + stepMs);

    if (peakHours.has(hour)) {
      overlapMs += segmentEnd - cursor;
    }

    cursor = segmentEnd;
  }

  return overlapMs;
}

/**
 * Collects candidate start timestamps within a slot:
 * always includes `slot.startMs`, plus any local hour boundary inside the slot
 * whose local hour is in `peakHours` and leaves enough room for `durationMs`.
 */
function getCandidateStartsForSlot(
  slot: WorkingSlot,
  durationMs: number,
  peakHours: ReadonlySet<number>,
  timezone: string,
): number[] {
  const maxStart = slot.endMs - durationMs;
  if (maxStart < slot.startMs) {
    return [];
  }

  const candidates: number[] = [slot.startMs];
  if (peakHours.size === 0) {
    return candidates;
  }

  let cursor = slot.startMs;
  while (cursor <= maxStart) {
    const { hour, minute, second } = getLocalTimeParts(cursor, timezone);
    if (cursor > slot.startMs && minute === 0 && second === 0 && peakHours.has(hour)) {
      candidates.push(cursor);
    }

    const msPastSecond = ((cursor % 1000) + 1000) % 1000;
    const msToNextLocalHour =
      ((60 - minute) * 60 - second) * 1000 - msPastSecond;
    cursor += Math.max(MS_PER_MINUTE, msToNextLocalHour);
  }

  return candidates;
}

/**
 * Clips `busyIntervals` to `[effectiveStart, workEndMs]`, merges overlapping or
 * adjacent busy intervals, and returns contiguous free windows classified as:
 * - `"DEEP"` when `durationMinutes >= 75`
 * - `"SHALLOW"` when `25 <= durationMinutes < 75`
 * Gaps shorter than 25 minutes are discarded.
 */
export function subtractBusyIntervals(
  workStartMs: number,
  workEndMs: number,
  busyIntervals: ReadonlyArray<TimeInterval>,
  minNowMs?: number,
): FreeWindow[] {
  if (!Number.isFinite(workStartMs) || !Number.isFinite(workEndMs)) {
    return [];
  }

  const effectiveStart =
    minNowMs !== undefined && Number.isFinite(minNowMs)
      ? Math.max(workStartMs, minNowMs)
      : workStartMs;

  if (workEndMs <= effectiveStart) {
    return [];
  }

  const clipped: TimeInterval[] = [];
  for (const interval of busyIntervals) {
    if (
      !Number.isFinite(interval.startMs) ||
      !Number.isFinite(interval.endMs) ||
      interval.endMs <= interval.startMs
    ) {
      continue;
    }

    const startMs = Math.max(effectiveStart, interval.startMs);
    const endMs = Math.min(workEndMs, interval.endMs);
    if (endMs > startMs) {
      clipped.push({ startMs, endMs });
    }
  }

  clipped.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);

  const merged: TimeInterval[] = [];
  for (const interval of clipped) {
    const previous = merged[merged.length - 1];
    if (!previous || interval.startMs > previous.endMs) {
      merged.push({ startMs: interval.startMs, endMs: interval.endMs });
    } else if (interval.endMs > previous.endMs) {
      previous.endMs = interval.endMs;
    }
  }

  const freeWindows: FreeWindow[] = [];
  let cursor = effectiveStart;

  const pushGap = (gapStart: number, gapEnd: number) => {
    const durationMinutes = Math.floor((gapEnd - gapStart) / MS_PER_MINUTE);
    if (durationMinutes < MIN_SHALLOW_WINDOW_MINUTES) {
      return;
    }
    freeWindows.push({
      startMs: gapStart,
      endMs: gapEnd,
      durationMinutes,
      windowType:
        durationMinutes >= MIN_DEEP_WINDOW_MINUTES ? "DEEP" : "SHALLOW",
    });
  };

  for (const busy of merged) {
    if (busy.startMs > cursor) {
      pushGap(cursor, busy.startMs);
    }
    if (busy.endMs > cursor) {
      cursor = busy.endMs;
    }
  }

  if (workEndMs > cursor) {
    pushGap(cursor, workEndMs);
  }

  return freeWindows;
}

function currentSlotWindowType(slot: WorkingSlot): TimeBlockWindowType {
  const durationMinutes = Math.floor(
    (slot.endMs - slot.startMs) / MS_PER_MINUTE,
  );
  return durationMinutes >= MIN_DEEP_WINDOW_MINUTES ? "DEEP" : "SHALLOW";
}

function consumeSlotInterval(
  slots: WorkingSlot[],
  slotIndex: number,
  chosenStartMs: number,
  chosenEndMs: number,
  bufferMs: number,
): void {
  const slot = slots[slotIndex];
  if (!slot) return;

  const replacements: WorkingSlot[] = [];

  if (chosenStartMs > slot.startMs) {
    const leftEnd = chosenStartMs - bufferMs;
    if (leftEnd - slot.startMs >= 5 * MS_PER_MINUTE) {
      replacements.push({
        startMs: slot.startMs,
        endMs: leftEnd,
        originalWindowType: slot.originalWindowType,
      });
    }
  }

  const rightStart = chosenEndMs + bufferMs;
  if (slot.endMs - rightStart >= 5 * MS_PER_MINUTE) {
    replacements.push({
      startMs: rightStart,
      endMs: slot.endMs,
      originalWindowType: slot.originalWindowType,
    });
  }

  slots.splice(slotIndex, 1, ...replacements);
}

/**
 * Deterministic Glass-Box Slot Packer.
 * Packs Deep Tasks (`estimatedMinutes >= 50` or `priority === "HIGH"`) into
 * highest-scoring DEEP windows (preferring user `peakHours`) first, then packs
 * Shallow/Quick Tasks into SHALLOW gaps before spilling into remaining DEEP windows.
 */
export function packDaySchedule(
  input: PackDayScheduleInput,
): PackDayScheduleResult {
  const bufferMinutes =
    input.bufferMinutes !== undefined && Number.isFinite(input.bufferMinutes)
      ? Math.max(0, Math.round(input.bufferMinutes))
      : DEFAULT_BUFFER_MINUTES;
  const bufferMs = bufferMinutes * MS_PER_MINUTE;

  const occupied: TimeInterval[] = [
    ...input.busyIntervals.map((b) => ({ startMs: b.startMs, endMs: b.endMs })),
    ...input.existingLockedBlocks.map((b) => ({
      startMs: b.startMs,
      endMs: b.endMs,
    })),
  ];

  const freeWindows = subtractBusyIntervals(
    input.workStartMs,
    input.workEndMs,
    occupied,
    input.minNowMs,
  );

  const workingSlots: WorkingSlot[] = freeWindows.map((w) => ({
    startMs: w.startMs,
    endMs: w.endMs,
    originalWindowType: w.windowType,
  }));

  const peakHours = normalizePeakHours(input.peakHours);
  const workSpanMs = Math.max(1, input.workEndMs - input.workStartMs);

  const normalizedTasks = input.tasks.map((task) => ({
    id: task.id,
    title: task.title,
    priority: normalizePriority(task.priority),
    estimatedMinutes:
      Number.isFinite(task.estimatedMinutes) && task.estimatedMinutes > 0
        ? Math.max(5, Math.round(task.estimatedMinutes))
        : 25,
  }));

  const deepTasks = normalizedTasks
    .filter(
      (t) => t.estimatedMinutes >= DEEP_TASK_MIN_MINUTES || t.priority === "HIGH",
    )
    .sort(
      (a, b) =>
        priorityRank(b.priority) - priorityRank(a.priority) ||
        b.estimatedMinutes - a.estimatedMinutes ||
        a.id.localeCompare(b.id),
    );

  const shallowTasks = normalizedTasks
    .filter(
      (t) => t.estimatedMinutes < DEEP_TASK_MIN_MINUTES && t.priority !== "HIGH",
    )
    .sort(
      (a, b) =>
        priorityRank(b.priority) - priorityRank(a.priority) ||
        b.estimatedMinutes - a.estimatedMinutes ||
        a.id.localeCompare(b.id),
    );

  const proposedBlocks: ProposedBlockDTO[] = [];
  const unscheduledTasks: UnscheduledTaskDTO[] = [];

  // Pass 1: Pack Deep Tasks into best-scoring DEEP windows first (falling back to SHALLOW only if no DEEP slot fits)
  for (const task of deepTasks) {
    const durationMs = task.estimatedMinutes * MS_PER_MINUTE;

    let bestChoice: {
      slotIndex: number;
      startMs: number;
      endMs: number;
      score: number;
      peakRatio: number;
      windowType: TimeBlockWindowType;
    } | null = null;

    for (let i = 0; i < workingSlots.length; i++) {
      const slot = workingSlots[i];
      if (!slot || slot.endMs - slot.startMs < durationMs) {
        continue;
      }

      const isDeepSlot =
        slot.originalWindowType === "DEEP" ||
        currentSlotWindowType(slot) === "DEEP";
      const candidates = isDeepSlot
        ? getCandidateStartsForSlot(slot, durationMs, peakHours, input.timezone)
        : [slot.startMs];

      for (const startMs of candidates) {
        const endMs = startMs + durationMs;
        const peakOverlapMs = computePeakOverlapMs(
          startMs,
          endMs,
          peakHours,
          input.timezone,
        );
        const peakRatio = peakOverlapMs / durationMs;

        // Tier bonus ensures DEEP windows always beat SHALLOW fallback for Deep Tasks.
        const tierScore = isDeepSlot ? 1000 : 0;
        const peakScore = peakRatio * 100;
        // Small split penalty avoids fragmenting a window unless peak alignment improves score.
        const splitPenalty = startMs > slot.startMs ? 1 : 0;
        const earlierBonus =
          -((startMs - input.workStartMs) / workSpanMs) * 5;
        const score = tierScore + peakScore - splitPenalty + earlierBonus;

        if (
          !bestChoice ||
          score > bestChoice.score ||
          (score === bestChoice.score && startMs < bestChoice.startMs)
        ) {
          bestChoice = {
            slotIndex: i,
            startMs,
            endMs,
            score,
            peakRatio,
            windowType: isDeepSlot ? "DEEP" : "SHALLOW",
          };
        }
      }
    }

    if (!bestChoice) {
      unscheduledTasks.push({
        id: task.id,
        title: task.title,
        priority: task.priority,
        estimatedMinutes: task.estimatedMinutes,
        reason: "No remaining focus window can fit this task with buffers",
      });
      continue;
    }

    consumeSlotInterval(
      workingSlots,
      bestChoice.slotIndex,
      bestChoice.startMs,
      bestChoice.endMs,
      bufferMs,
    );

    const isPeakHourMatch = bestChoice.peakRatio > 0;
    const reason =
      bestChoice.windowType === "DEEP"
        ? isPeakHourMatch
          ? "Deep work window aligned with peak chronotype hours"
          : "Deep work window (earliest available)"
        : "Placed in shallow window after deep work capacity filled";

    proposedBlocks.push({
      taskId: task.id,
      title: task.title,
      startAt: new Date(bestChoice.startMs).toISOString(),
      endAt: new Date(bestChoice.endMs).toISOString(),
      durationMinutes: task.estimatedMinutes,
      windowType: bestChoice.windowType,
      isPeakHourMatch,
      score: roundTo2(bestChoice.score),
      reason,
    });
  }

  // Pass 2: Pack Shallow/Quick Tasks into SHALLOW gaps first before spilling into remaining DEEP windows
  for (const task of shallowTasks) {
    const durationMs = task.estimatedMinutes * MS_PER_MINUTE;

    let bestChoice: {
      slotIndex: number;
      startMs: number;
      endMs: number;
      score: number;
      peakRatio: number;
      windowType: TimeBlockWindowType;
      isShallowPreferred: boolean;
    } | null = null;

    for (let i = 0; i < workingSlots.length; i++) {
      const slot = workingSlots[i];
      if (!slot || slot.endMs - slot.startMs < durationMs) {
        continue;
      }

      const slotType = currentSlotWindowType(slot);
      const isOriginalShallow = slot.originalWindowType === "SHALLOW";
      const isShallowGap = isOriginalShallow || slotType === "SHALLOW";
      const startMs = slot.startMs;
      const endMs = startMs + durationMs;
      const slackMinutes = (slot.endMs - slot.startMs - durationMs) / MS_PER_MINUTE;

      const peakOverlapMs = computePeakOverlapMs(
        startMs,
        endMs,
        peakHours,
        input.timezone,
      );
      const peakRatio = peakOverlapMs / durationMs;

      // Prefer original SHALLOW gaps first (tier 2000), then remaining shallow slices (1000), then DEEP spillover (0).
      const tierScore = isOriginalShallow ? 2000 : isShallowGap ? 1000 : 0;
      // Tighter fit in shallow gaps preserves larger windows for bigger tasks.
      const tightFitBonus = isShallowGap ? -Math.min(50, slackMinutes * 0.5) : 0;
      // If spilling into a DEEP window, lightly prefer non-peak slots first.
      const preservePeakBonus = !isShallowGap ? -peakRatio * 20 : 0;
      const earlierBonus = -((startMs - input.workStartMs) / workSpanMs) * 5;
      const score = tierScore + tightFitBonus + preservePeakBonus + earlierBonus;

      if (
        !bestChoice ||
        score > bestChoice.score ||
        (score === bestChoice.score && startMs < bestChoice.startMs)
      ) {
        bestChoice = {
          slotIndex: i,
          startMs,
          endMs,
          score,
          peakRatio,
          windowType: isShallowGap ? "SHALLOW" : "DEEP",
          isShallowPreferred: isShallowGap,
        };
      }
    }

    if (!bestChoice) {
      unscheduledTasks.push({
        id: task.id,
        title: task.title,
        priority: task.priority,
        estimatedMinutes: task.estimatedMinutes,
        reason: "No remaining focus window can fit this task with buffers",
      });
      continue;
    }

    consumeSlotInterval(
      workingSlots,
      bestChoice.slotIndex,
      bestChoice.startMs,
      bestChoice.endMs,
      bufferMs,
    );

    proposedBlocks.push({
      taskId: task.id,
      title: task.title,
      startAt: new Date(bestChoice.startMs).toISOString(),
      endAt: new Date(bestChoice.endMs).toISOString(),
      durationMinutes: task.estimatedMinutes,
      windowType: bestChoice.windowType,
      isPeakHourMatch: bestChoice.peakRatio > 0,
      score: roundTo2(bestChoice.score),
      reason: bestChoice.isShallowPreferred
        ? "Quick-win shallow gap between meetings"
        : "Spilled into remaining deep work window",
    });
  }

  proposedBlocks.sort(
    (a, b) =>
      Date.parse(a.startAt) - Date.parse(b.startAt) ||
      a.taskId.localeCompare(b.taskId),
  );

  return {
    proposedBlocks,
    unscheduledTasks,
    freeWindows,
  };
}

/**
 * Deterministic Ripple Rebalance solver.
 * Keeps already-started or completed blocks (`startMs <= nowMs`) and non-conflicting
 * future blocks unchanged. Repacks only conflicted future unstarted blocks into the
 * remaining free windows without overlapping updated `busyIntervals` or untouched blocks.
 */
export function computeRippleRebalance(
  input: RippleRebalanceInput,
): RippleRebalancePreviewDTO {
  const sortedBlocks = [...input.lockedBlocks].sort(
    (a, b) =>
      a.startMs - b.startMs ||
      a.endMs - b.endMs ||
      a.id.localeCompare(b.id),
  );

  const validBusy: TimeInterval[] = input.busyIntervals.filter(
    (b) =>
      Number.isFinite(b.startMs) &&
      Number.isFinite(b.endMs) &&
      b.endMs > b.startMs,
  );

  const effectiveFutureStart = Math.max(input.workStartMs, input.nowMs);

  const immutableOrUnaffected: RebalanceLockedBlockInput[] = [];
  const conflictedFuture: RebalanceLockedBlockInput[] = [];

  for (const block of sortedBlocks) {
    const isPastOrStarted =
      block.status === "COMPLETED" || block.startMs <= input.nowMs;

    if (isPastOrStarted) {
      immutableOrUnaffected.push(block);
      continue;
    }

    const overlapsBusy = validBusy.some((busy) => intervalsOverlap(block, busy));
    const outsideRemainingWorkday =
      block.startMs < effectiveFutureStart || block.endMs > input.workEndMs;
    const overlapsAccepted = immutableOrUnaffected.some((kept) =>
      intervalsOverlap(block, kept),
    );

    if (overlapsBusy || outsideRemainingWorkday || overlapsAccepted) {
      conflictedFuture.push(block);
    } else {
      immutableOrUnaffected.push(block);
    }
  }

  const unchangedIds = new Set(immutableOrUnaffected.map((b) => b.id));
  const packedByBlockId = new Map<string, ProposedBlockDTO>();

  if (conflictedFuture.length > 0) {
    const packResult = packDaySchedule({
      workStartMs: input.workStartMs,
      workEndMs: input.workEndMs,
      minNowMs: input.nowMs,
      busyIntervals: validBusy,
      existingLockedBlocks: immutableOrUnaffected.map((b) => ({
        id: b.id,
        taskId: b.taskId,
        title: b.title,
        startMs: b.startMs,
        endMs: b.endMs,
      })),
      // Use block.id as the packable identifier so multiple blocks for the same task stay 1-to-1.
      tasks: conflictedFuture.map((block) => ({
        id: block.id,
        title: block.title,
        priority: block.priority ?? (block.windowType === "DEEP" ? "HIGH" : "MEDIUM"),
        estimatedMinutes: Math.max(
          5,
          Math.round((block.endMs - block.startMs) / MS_PER_MINUTE),
        ),
      })),
      peakHours: input.peakHours,
      timezone: input.timezone,
      bufferMinutes: input.bufferMinutes,
    });

    for (const placed of packResult.proposedBlocks) {
      packedByBlockId.set(placed.taskId, placed);
    }
  }

  let movedCount = 0;
  let unscheduledCount = 0;

  const changes: RippleRebalanceChangeDTO[] = sortedBlocks.map((block) => {
    const oldStartAt = new Date(block.startMs).toISOString();
    const oldEndAt = new Date(block.endMs).toISOString();

    if (unchangedIds.has(block.id)) {
      return {
        blockId: block.id,
        taskId: block.taskId,
        title: block.title,
        oldStartAt,
        oldEndAt,
        newStartAt: oldStartAt,
        newEndAt: oldEndAt,
        outcome: "UNCHANGED",
      };
    }

    const placed = packedByBlockId.get(block.id);
    if (!placed) {
      unscheduledCount += 1;
      return {
        blockId: block.id,
        taskId: block.taskId,
        title: block.title,
        oldStartAt,
        oldEndAt,
        newStartAt: null,
        newEndAt: null,
        outcome: "UNSCHEDULED",
      };
    }

    const isSameSlot =
      Date.parse(placed.startAt) === block.startMs &&
      Date.parse(placed.endAt) === block.endMs;

    if (isSameSlot) {
      return {
        blockId: block.id,
        taskId: block.taskId,
        title: block.title,
        oldStartAt,
        oldEndAt,
        newStartAt: oldStartAt,
        newEndAt: oldEndAt,
        outcome: "UNCHANGED",
      };
    }

    movedCount += 1;
    return {
      blockId: block.id,
      taskId: block.taskId,
      title: block.title,
      oldStartAt,
      oldEndAt,
      newStartAt: placed.startAt,
      newEndAt: placed.endAt,
      outcome: "MOVED",
    };
  });

  return {
    changes,
    movedCount,
    unscheduledCount,
  };
}

/**
 * Returns the IDs of locked time blocks that overlap any non-managed, non-all-day
 * calendar event.
 */
export function findConflictingBlockIds(
  blocks: ReadonlyArray<{
    id: string;
    status: TimeBlockStatus;
    startMs: number;
    endMs: number;
  }>,
  events: ReadonlyArray<{
    startMs: number;
    endMs: number;
    isAllDay?: boolean;
    isFocusFlowManaged?: boolean;
  }>,
): string[] {
  const externalBusy = events.filter(
    (e) =>
      !e.isFocusFlowManaged &&
      !e.isAllDay &&
      Number.isFinite(e.startMs) &&
      Number.isFinite(e.endMs) &&
      e.endMs > e.startMs,
  );

  const conflicts: string[] = [];
  for (const block of blocks) {
    if (block.status !== "LOCKED") {
      continue;
    }
    if (externalBusy.some((event) => intervalsOverlap(block, event))) {
      conflicts.push(block.id);
    }
  }

  return conflicts;
}
