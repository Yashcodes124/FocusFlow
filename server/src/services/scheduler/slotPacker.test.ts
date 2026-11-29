import assert from "node:assert/strict";
import test from "node:test";
import {
  computeRippleRebalance,
  findConflictingBlockIds,
  packDaySchedule,
  subtractBusyIntervals,
} from "./slotPacker.js";

/** Helper to construct UTC timestamps on a fixed test date (2026-11-30). */
function utcTime(hour: number, minute = 0): number {
  const hh = String(hour).padStart(2, "0");
  const mm = String(minute).padStart(2, "0");
  return Date.parse(`2026-11-30T${hh}:${mm}:00.000Z`);
}

/** Helper to construct America/New_York (EST = UTC-5 in Nov) timestamps. */
function nyTime(hour: number, minute = 0): number {
  const hh = String(hour).padStart(2, "0");
  const mm = String(minute).padStart(2, "0");
  return Date.parse(`2026-11-30T${hh}:${mm}:00.000-05:00`);
}

test("subtractBusyIntervals merges overlapping/adjacent meetings, clips to workday/minNow, and classifies DEEP vs SHALLOW", () => {
  const workStart = utcTime(9, 0);
  const workEnd = utcTime(18, 0);

  const freeWindows = subtractBusyIntervals(workStart, workEnd, [
    // Overlaps start of workday -> clipped to 09:00-09:30
    { startMs: utcTime(8, 30), endMs: utcTime(9, 30) },
    // Overlapping meetings: 11:00-12:00 and 11:30-12:30 -> merged to 11:00-12:30
    { startMs: utcTime(11, 0), endMs: utcTime(12, 0) },
    { startMs: utcTime(11, 30), endMs: utcTime(12, 30) },
    // Adjacent meeting right after -> merged to 11:00-13:00
    { startMs: utcTime(12, 30), endMs: utcTime(13, 0) },
    // Short 20-min gap between 13:00 and 13:20 -> discarded (< 25 min)
    { startMs: utcTime(13, 20), endMs: utcTime(14, 0) },
    // 30-min gap between 14:00 and 14:30 -> SHALLOW
    { startMs: utcTime(14, 30), endMs: utcTime(15, 30) },
    // 75-min gap between 15:30 and 16:45 -> DEEP (exact boundary)
    { startMs: utcTime(16, 45), endMs: utcTime(19, 0) },
  ]);

  assert.equal(freeWindows.length, 3);

  // 09:30-11:00 = 90 min -> DEEP
  assert.deepEqual(freeWindows[0], {
    startMs: utcTime(9, 30),
    endMs: utcTime(11, 0),
    durationMinutes: 90,
    windowType: "DEEP",
  });

  // 14:00-14:30 = 30 min -> SHALLOW
  assert.deepEqual(freeWindows[1], {
    startMs: utcTime(14, 0),
    endMs: utcTime(14, 30),
    durationMinutes: 30,
    windowType: "SHALLOW",
  });

  // 15:30-16:45 = 75 min -> DEEP
  assert.deepEqual(freeWindows[2], {
    startMs: utcTime(15, 30),
    endMs: utcTime(16, 45),
    durationMinutes: 75,
    windowType: "DEEP",
  });
});

test("subtractBusyIntervals respects minNowMs and discards gaps under 25 minutes", () => {
  const freeWindows = subtractBusyIntervals(
    utcTime(9, 0),
    utcTime(12, 0),
    [{ startMs: utcTime(10, 0), endMs: utcTime(11, 0) }],
    utcTime(9, 40), // Only 20 min left before 10:00 meeting -> discarded
  );

  assert.equal(freeWindows.length, 1);
  assert.deepEqual(freeWindows[0], {
    startMs: utcTime(11, 0),
    endMs: utcTime(12, 0),
    durationMinutes: 60,
    windowType: "SHALLOW",
  });
});

test("packDaySchedule prefers user peakHours for high-priority multi-Pomodoro deep tasks and fits 1-Pomodoro quick wins into 30-min gaps", () => {
  // America/New_York workday: 09:00 - 17:00 EST
  // Meetings:
  //   11:00 - 12:00 (leaves 09:00-11:00 = 120m DEEP)
  //   12:30 - 13:30 (leaves 12:00-12:30 = 30m SHALLOW gap between meetings)
  //   (leaves 13:30-17:00 = 210m DEEP, containing afternoon peakHours [14, 15])
  const result = packDaySchedule({
    workStartMs: nyTime(9, 0),
    workEndMs: nyTime(17, 0),
    busyIntervals: [
      { startMs: nyTime(11, 0), endMs: nyTime(12, 0) },
      { startMs: nyTime(12, 30), endMs: nyTime(13, 30) },
    ],
    existingLockedBlocks: [],
    tasks: [
      {
        id: "task-quick-win",
        title: "Reply to vendor quote",
        priority: "low",
        estimatedMinutes: 25,
      },
      {
        id: "task-deep-arch",
        title: "Design storage migration RFC",
        priority: "high",
        estimatedMinutes: 75,
      },
      {
        id: "task-deep-medium",
        title: "Refactor billing webhook retries",
        priority: "medium",
        estimatedMinutes: 50,
      },
    ],
    peakHours: [14, 15],
    timezone: "America/New_York",
    bufferMinutes: 5,
  });

  assert.equal(result.unscheduledTasks.length, 0);
  assert.equal(result.proposedBlocks.length, 3);

  const quickWin = result.proposedBlocks.find(
    (b) => b.taskId === "task-quick-win",
  );
  const deepHigh = result.proposedBlocks.find(
    (b) => b.taskId === "task-deep-arch",
  );
  const deepMedium = result.proposedBlocks.find(
    (b) => b.taskId === "task-deep-medium",
  );

  assert.ok(quickWin);
  assert.ok(deepHigh);
  assert.ok(deepMedium);

  // High-priority multi-Pomodoro deep task lands squarely inside peakHours [14, 15] EST
  assert.equal(Date.parse(deepHigh.startAt), nyTime(14, 0));
  assert.equal(Date.parse(deepHigh.endAt), nyTime(15, 15));
  assert.equal(deepHigh.windowType, "DEEP");
  assert.equal(deepHigh.isPeakHourMatch, true);

  // 1-Pomodoro quick win fits into the 30-min SHALLOW gap between meetings (12:00-12:30)
  assert.equal(Date.parse(quickWin.startAt), nyTime(12, 0));
  assert.equal(Date.parse(quickWin.endAt), nyTime(12, 25));
  assert.equal(quickWin.windowType, "SHALLOW");

  // Second deep task gets a DEEP window and does not overlap anything
  assert.equal(deepMedium.windowType, "DEEP");
  assert.equal(deepMedium.durationMinutes, 50);

  // Verify zero overlaps across all proposed blocks and busy meetings
  const allIntervals = [
    { startMs: nyTime(11, 0), endMs: nyTime(12, 0) },
    { startMs: nyTime(12, 30), endMs: nyTime(13, 30) },
    ...result.proposedBlocks.map((b) => ({
      startMs: Date.parse(b.startAt),
      endMs: Date.parse(b.endAt),
    })),
  ].sort((a, b) => a.startMs - b.startMs);

  for (let i = 1; i < allIntervals.length; i++) {
    assert.ok(
      allIntervals[i]!.startMs >= allIntervals[i - 1]!.endMs,
      "Scheduled intervals must never overlap",
    );
  }
});

test("packDaySchedule respects transition buffers and reports unscheduledTasks when capacity is exhausted", () => {
  // Single 110-minute window: 09:00 - 10:50
  // With 10-min buffer:
  //   Task A (50m): 09:00 - 09:50
  //   Buffer (10m): 09:50 - 10:00
  //   Task B (50m): 10:00 - 10:50
  //   Task C (25m): no remaining room -> unscheduledTasks
  const result = packDaySchedule({
    workStartMs: utcTime(9, 0),
    workEndMs: utcTime(10, 50),
    busyIntervals: [],
    existingLockedBlocks: [],
    tasks: [
      { id: "t-1", title: "Spec review", priority: "HIGH", estimatedMinutes: 50 },
      { id: "t-2", title: "Write tests", priority: "MEDIUM", estimatedMinutes: 50 },
      { id: "t-3", title: "Triage inbox", priority: "LOW", estimatedMinutes: 25 },
    ],
    peakHours: [],
    timezone: "UTC",
    bufferMinutes: 10,
  });

  assert.equal(result.proposedBlocks.length, 2);
  assert.equal(result.unscheduledTasks.length, 1);

  assert.equal(result.proposedBlocks[0]!.taskId, "t-1");
  assert.equal(Date.parse(result.proposedBlocks[0]!.startAt), utcTime(9, 0));
  assert.equal(Date.parse(result.proposedBlocks[0]!.endAt), utcTime(9, 50));

  // Transition buffer of 10 minutes strictly enforced between t-1 and t-2
  assert.equal(result.proposedBlocks[1]!.taskId, "t-2");
  assert.equal(Date.parse(result.proposedBlocks[1]!.startAt), utcTime(10, 0));
  assert.equal(Date.parse(result.proposedBlocks[1]!.endAt), utcTime(10, 50));

  assert.equal(result.unscheduledTasks[0]!.id, "t-3");

  // Increasing buffer to 15 minutes means only 1 of the two 50-min tasks fits (50 + 15 + 50 = 115 > 110),
  // leaving 45 minutes (10:05-10:50) which fits the 25-min quick win instead!
  const tighterBuffer = packDaySchedule({
    workStartMs: utcTime(9, 0),
    workEndMs: utcTime(10, 50),
    busyIntervals: [],
    existingLockedBlocks: [],
    tasks: [
      { id: "t-1", title: "Spec review", priority: "HIGH", estimatedMinutes: 50 },
      { id: "t-2", title: "Write tests", priority: "MEDIUM", estimatedMinutes: 50 },
      { id: "t-3", title: "Triage inbox", priority: "LOW", estimatedMinutes: 25 },
    ],
    peakHours: [],
    timezone: "UTC",
    bufferMinutes: 15,
  });

  assert.equal(tighterBuffer.proposedBlocks.length, 2);
  assert.deepEqual(
    tighterBuffer.proposedBlocks.map((b) => b.taskId),
    ["t-1", "t-3"],
  );
  assert.equal(Date.parse(tighterBuffer.proposedBlocks[1]!.startAt), utcTime(10, 5));
  assert.equal(tighterBuffer.unscheduledTasks.length, 1);
  assert.equal(tighterBuffer.unscheduledTasks[0]!.id, "t-2");
});

test("computeRippleRebalance preserves past/started blocks and unaffected future blocks while relocating conflicted future blocks", () => {
  // Now is 10:15 UTC.
  // Locked blocks:
  //   b-past:      09:00 - 10:00 (past -> UNCHANGED even if meeting overlaps)
  //   b-started:   10:00 - 11:00 (already started at 10:15 -> UNCHANGED)
  //   b-conflict:  11:30 - 12:30 (conflicts with newly added 11:15 - 12:15 urgent meeting -> MOVED)
  //   b-safe:      14:00 - 15:00 (does not conflict -> UNCHANGED)
  //   b-overflow:  15:30 - 17:30 (conflicts with 15:30 - 18:00 offsite -> no 120m gap left -> UNSCHEDULED)
  const preview = computeRippleRebalance({
    workStartMs: utcTime(9, 0),
    workEndMs: utcTime(18, 0),
    nowMs: utcTime(10, 15),
    busyIntervals: [
      { startMs: utcTime(9, 30), endMs: utcTime(10, 0) }, // Overlaps past block only
      { startMs: utcTime(11, 15), endMs: utcTime(12, 15) }, // Conflicts with b-conflict
      { startMs: utcTime(15, 30), endMs: utcTime(18, 0) }, // Conflicts with b-overflow
    ],
    lockedBlocks: [
      {
        id: "b-past",
        taskId: "task-1",
        title: "Morning review",
        startMs: utcTime(9, 0),
        endMs: utcTime(10, 0),
        status: "COMPLETED",
      },
      {
        id: "b-started",
        taskId: "task-2",
        title: "Active deep session",
        startMs: utcTime(10, 0),
        endMs: utcTime(11, 0),
        status: "LOCKED",
      },
      {
        id: "b-conflict",
        taskId: "task-3",
        title: "API integration",
        startMs: utcTime(11, 30),
        endMs: utcTime(12, 30),
        status: "LOCKED",
        priority: "HIGH",
        windowType: "DEEP",
      },
      {
        id: "b-safe",
        taskId: "task-4",
        title: "Code review",
        startMs: utcTime(14, 0),
        endMs: utcTime(15, 0),
        status: "LOCKED",
      },
      {
        id: "b-overflow",
        taskId: "task-5",
        title: "Full architecture rewrite",
        startMs: utcTime(15, 30),
        endMs: utcTime(17, 30),
        status: "LOCKED",
        priority: "MEDIUM",
        windowType: "DEEP",
      },
    ],
    peakHours: [12, 13],
    timezone: "UTC",
    bufferMinutes: 5,
  });

  assert.equal(preview.movedCount, 1);
  assert.equal(preview.unscheduledCount, 1);
  assert.equal(preview.changes.length, 5);

  const byId = new Map(preview.changes.map((c) => [c.blockId, c]));

  // Past and already-started blocks stay completely untouched
  assert.equal(byId.get("b-past")?.outcome, "UNCHANGED");
  assert.equal(byId.get("b-past")?.newStartAt, byId.get("b-past")?.oldStartAt);

  assert.equal(byId.get("b-started")?.outcome, "UNCHANGED");
  assert.equal(
    byId.get("b-started")?.newStartAt,
    byId.get("b-started")?.oldStartAt,
  );

  // Non-conflicting future block stays untouched
  assert.equal(byId.get("b-safe")?.outcome, "UNCHANGED");
  assert.equal(byId.get("b-safe")?.newStartAt, byId.get("b-safe")?.oldStartAt);

  // Conflicted block moves cleanly into the free 12:15-14:00 window without overlapping 11:15-12:15 or 14:00-15:00
  const moved = byId.get("b-conflict");
  assert.ok(moved);
  assert.equal(moved.outcome, "MOVED");
  assert.ok(moved.newStartAt && moved.newEndAt);
  const newStart = Date.parse(moved.newStartAt);
  const newEnd = Date.parse(moved.newEndAt);
  assert.equal(newEnd - newStart, 60 * 60_000);
  assert.ok(newStart >= utcTime(12, 15));
  assert.ok(newEnd <= utcTime(14, 0));

  // 2-hour conflicted block cannot fit into remaining 40m/30m slices -> UNSCHEDULED
  const overflow = byId.get("b-overflow");
  assert.ok(overflow);
  assert.equal(overflow.outcome, "UNSCHEDULED");
  assert.equal(overflow.newStartAt, null);
  assert.equal(overflow.newEndAt, null);
});

test("computeRippleRebalance resolves mutually overlapping future blocks deterministically", () => {
  const preview = computeRippleRebalance({
    workStartMs: utcTime(9, 0),
    workEndMs: utcTime(13, 0),
    nowMs: utcTime(9, 0),
    busyIntervals: [],
    lockedBlocks: [
      {
        id: "b-1",
        taskId: "task-same",
        title: "Part 1",
        startMs: utcTime(10, 0),
        endMs: utcTime(11, 0),
        status: "LOCKED",
      },
      {
        id: "b-2",
        taskId: "task-same",
        title: "Part 2",
        startMs: utcTime(10, 30),
        endMs: utcTime(11, 30),
        status: "LOCKED",
      },
    ],
    peakHours: [],
    timezone: "UTC",
    bufferMinutes: 5,
  });

  assert.equal(preview.movedCount, 1);
  assert.equal(preview.unscheduledCount, 0);

  const b1 = preview.changes.find((c) => c.blockId === "b-1")!;
  const b2 = preview.changes.find((c) => c.blockId === "b-2")!;
  assert.equal(b1.outcome, "UNCHANGED");
  assert.equal(b2.outcome, "MOVED");
  assert.ok(b2.newStartAt && b2.newEndAt);
  // Relocated block must not overlap b-1 (10:00-11:00)
  const b2Start = Date.parse(b2.newStartAt);
  const b2End = Date.parse(b2.newEndAt);
  assert.ok(b2End <= utcTime(10, 0) || b2Start >= utcTime(11, 0));
});

test("findConflictingBlockIds ignores FocusFlow-managed and all-day events", () => {
  const conflicts = findConflictingBlockIds(
    [
      {
        id: "b-locked-1",
        status: "LOCKED",
        startMs: utcTime(10, 0),
        endMs: utcTime(11, 0),
      },
      {
        id: "b-locked-2",
        status: "LOCKED",
        startMs: utcTime(14, 0),
        endMs: utcTime(15, 0),
      },
      {
        id: "b-completed",
        status: "COMPLETED",
        startMs: utcTime(10, 0),
        endMs: utcTime(11, 0),
      },
    ],
    [
      {
        startMs: utcTime(0, 0),
        endMs: utcTime(23, 59),
        isAllDay: true,
        isFocusFlowManaged: false,
      },
      {
        startMs: utcTime(14, 0),
        endMs: utcTime(15, 0),
        isAllDay: false,
        isFocusFlowManaged: true,
      },
      {
        startMs: utcTime(10, 30),
        endMs: utcTime(11, 30),
        isAllDay: false,
        isFocusFlowManaged: false,
      },
    ],
  );

  assert.deepEqual(conflicts, ["b-locked-1"]);
});
