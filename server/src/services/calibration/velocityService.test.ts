import assert from "node:assert/strict";
import test from "node:test";
import {
  applyCalibration,
  computeChronotypeFromSessions,
  computeEwmaMultiplier,
  computeVelocityRollups,
  getConfidenceLevel,
  getLocalHourInTimezone,
} from "./velocityService.js";

test("computeEwmaMultiplier converges smoothly toward sustained underestimation", () => {
  let multiplier = 1.0;
  // Repeatedly taking 2.0x longer than estimated should steadily converge toward 2.0
  const history: number[] = [];
  for (let i = 0; i < 12; i += 1) {
    multiplier = computeEwmaMultiplier(multiplier, 4, 2, 0.25);
    history.push(multiplier);
  }

  assert.equal(history[0], 1.25);
  assert.equal(history[1], 1.44);
  assert.ok(history[history.length - 1]! > 1.9);
  assert.ok(history[history.length - 1]! <= 2.0);
});

test("computeEwmaMultiplier clamps extreme outlier ratios and final multiplier to [0.5, 3.0]", () => {
  // Huge overrun ratio (100 / 1 = 100) must clamp ratio to 3.0 -> 0.25*3 + 0.75*1 = 1.5
  assert.equal(computeEwmaMultiplier(1.0, 100, 1, 0.25), 1.5);
  // Already near ceiling stays capped at 3.0
  assert.equal(computeEwmaMultiplier(3.0, 50, 1, 0.5), 3.0);
  // Huge underrun ratio (0.01 / 10) must clamp ratio to 0.5 -> 0.25*0.5 + 0.75*1 = 0.88
  assert.equal(computeEwmaMultiplier(1.0, 0.01, 10, 0.25), 0.88);
  // Already at floor stays capped at 0.5
  assert.equal(computeEwmaMultiplier(0.5, 0.1, 10, 0.5), 0.5);
});

test("computeEwmaMultiplier guards against zero, negative, and non-finite inputs", () => {
  assert.equal(computeEwmaMultiplier(1.35, 0, 2), 1.35);
  assert.equal(computeEwmaMultiplier(1.35, -3, 2), 1.35);
  assert.equal(computeEwmaMultiplier(1.35, 2, 0), 1.35);
  assert.equal(computeEwmaMultiplier(1.35, 2, -4), 1.35);
  assert.equal(computeEwmaMultiplier(Number.NaN, 2, 0), 1.0);
  assert.equal(computeEwmaMultiplier(5.5, 0, 2), 3.0);
  assert.equal(computeEwmaMultiplier(0.1, 0, 2), 0.5);
});

test("getConfidenceLevel classifies sample counts accurately", () => {
  assert.equal(getConfidenceLevel(-1), "COLD_START");
  assert.equal(getConfidenceLevel(0), "COLD_START");
  assert.equal(getConfidenceLevel(1), "LOW");
  assert.equal(getConfidenceLevel(2), "LOW");
  assert.equal(getConfidenceLevel(3), "MEDIUM");
  assert.equal(getConfidenceLevel(7), "MEDIUM");
  assert.equal(getConfidenceLevel(8), "HIGH");
  assert.equal(getConfidenceLevel(25), "HIGH");
});

test("applyCalibration enforces cold-start guard when sampleCount < 2 and scales once >= 2", () => {
  // Cold start: 0 or 1 sample must never distort base estimate
  assert.deepEqual(applyCalibration(4, 1.8, 0), {
    calibratedPomodoros: 4,
    appliedMultiplier: 1.0,
    isCalibrated: false,
  });
  assert.deepEqual(applyCalibration(4, 1.8, 1), {
    calibratedPomodoros: 4,
    appliedMultiplier: 1.0,
    isCalibrated: false,
  });

  // Once sampleCount >= 2, multiplier applies cleanly
  assert.deepEqual(applyCalibration(4, 1.5, 2), {
    calibratedPomodoros: 6,
    appliedMultiplier: 1.5,
    isCalibrated: true,
  });

  // Clamps out-of-range multipliers and guards non-positive base estimates
  assert.deepEqual(applyCalibration(2, 5.0, 5), {
    calibratedPomodoros: 6,
    appliedMultiplier: 3.0,
    isCalibrated: true,
  });
  assert.deepEqual(applyCalibration(0, 1.5, 5), {
    calibratedPomodoros: 0,
    appliedMultiplier: 1.0,
    isCalibrated: false,
  });
  assert.deepEqual(applyCalibration(-2, 1.5, 5), {
    calibratedPomodoros: 0,
    appliedMultiplier: 1.0,
    isCalibrated: false,
  });
});

test("computeVelocityRollups separates global baseline and per-category EWMA rollups", () => {
  const { global, byCategory } = computeVelocityRollups([
    { categoryId: "eng", estimatedPomodoros: 2, actualPomodoros: 4 }, // ratio 2.0 -> 1.25
    { categoryId: "design", estimatedPomodoros: 4, actualPomodoros: 2 }, // ratio 0.5 -> 0.88
    { categoryId: "eng", estimatedPomodoros: 2, actualPomodoros: 4 }, // eng: 0.25*2 + 0.75*1.25 = 1.44
    { categoryId: null, estimatedPomodoros: 0, actualPomodoros: 3 }, // ignored invalid sample
  ]);

  assert.equal(global.sampleCount, 3);
  assert.equal(global.avgEstimatedPomodoros, 2.67);
  assert.equal(global.avgActualPomodoros, 3.33);

  const eng = byCategory.find((c) => c.categoryId === "eng");
  const design = byCategory.find((c) => c.categoryId === "design");
  assert.ok(eng);
  assert.ok(design);
  assert.equal(eng.sampleCount, 2);
  assert.equal(eng.multiplier, 1.44);
  assert.equal(design.sampleCount, 1);
  assert.equal(design.multiplier, 0.88);
});

test("computeChronotypeFromSessions buckets sessions in user timezone and extracts top 3 peakHours", () => {
  // America/New_York in January is UTC-5:
  // 14:00Z -> 09:00 local, 15:00Z -> 10:00 local, 19:00Z -> 14:00 local, 21:00Z -> 16:00 local
  assert.equal(
    getLocalHourInTimezone(new Date("2026-01-15T14:00:00.000Z"), "America/New_York"),
    9,
  );
  // Invalid timezone falls back gracefully to UTC
  assert.equal(
    getLocalHourInTimezone(new Date("2026-01-15T14:00:00.000Z"), "Invalid/Zone"),
    14,
  );

  const { chronotype, peakHours } = computeChronotypeFromSessions(
    [
      // Hour 9: 3 completed, 0 abandoned (100% rate, 75 min) -> #1 peak
      { startedAt: "2026-01-15T14:05:00.000Z", state: "COMPLETED", elapsedSec: 1500 },
      { startedAt: "2026-01-16T14:15:00.000Z", state: "COMPLETED", elapsedSec: 1500 },
      { startedAt: "2026-01-17T14:30:00.000Z", state: "COMPLETED", elapsedSec: 1500 },
      // Hour 10: 2 completed, 0 abandoned (100% rate, 50 min) -> #2 peak
      { startedAt: "2026-01-15T15:00:00.000Z", state: "COMPLETED", elapsedSec: 1500 },
      { startedAt: "2026-01-16T15:10:00.000Z", state: "COMPLETED", elapsedSec: 1500 },
      // Hour 14: 2 completed, 1 abandoned (67% rate) -> #3 peak
      { startedAt: "2026-01-15T19:00:00.000Z", state: "COMPLETED", elapsedSec: 1500 },
      { startedAt: "2026-01-16T19:00:00.000Z", state: "COMPLETED", elapsedSec: 1500 },
      { startedAt: "2026-01-17T19:00:00.000Z", state: "ABANDONED", elapsedSec: 600 },
      // Hour 16: 1 completed, 2 abandoned (33% rate) -> #4 (excluded from top 3)
      { startedAt: "2026-01-15T21:00:00.000Z", state: "COMPLETED", elapsedSec: 1500 },
      { startedAt: "2026-01-16T21:00:00.000Z", state: "ABANDONED", elapsedSec: 300 },
      { startedAt: "2026-01-17T21:00:00.000Z", state: "ABANDONED", elapsedSec: 300 },
      // Hour 7: only 1 session (100% rate, but below 2-session minimum -> excluded from peakHours)
      { startedAt: "2026-01-15T12:00:00.000Z", state: "COMPLETED", elapsedSec: 1500 },
      // Active RUNNING session must be ignored
      { startedAt: "2026-01-15T12:15:00.000Z", state: "RUNNING", elapsedSec: 300 },
    ],
    "America/New_York",
  );

  assert.equal(chronotype.length, 24);
  assert.deepEqual(peakHours, [9, 10, 14]);
  assert.equal(chronotype[9]?.completedCount, 3);
  assert.equal(chronotype[9]?.completionRate, 1);
  assert.equal(chronotype[9]?.totalFocusMinutes, 75);
  assert.equal(chronotype[14]?.completedCount, 2);
  assert.equal(chronotype[14]?.abandonedCount, 1);
  assert.equal(chronotype[14]?.completionRate, 0.67);
  assert.equal(chronotype[7]?.completedCount, 1);
});
