import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  calculateLongestStreakInWindow,
  computeConsistencyIntensity,
  computeEnergyProfile,
} from "../utils/energyEngine.js";

describe("energyEngine consistency graph metrics", () => {
  it("computes weeklyFocusSeries (7d), consistencyHeatmap28d (28d), focus hours, and consecutive streaks", () => {
    const now = new Date("2026-11-28T15:00:00.000Z");

    const profile = computeEnergyProfile({
      now,
      timeZone: "UTC",
      hourlyRows30d: [
        // 3 consecutive days ending today (Nov 26, 27, 28)
        {
          hourBucketUtc: "2026-11-28T09:00:00.000Z",
          completedCount: 2,
          abandonedCount: 0,
          completedSeconds: 3600, // 60m
        },
        {
          hourBucketUtc: "2026-11-27T10:00:00.000Z",
          completedCount: 2,
          abandonedCount: 0,
          completedSeconds: 5400, // 90m
        },
        {
          hourBucketUtc: "2026-11-26T09:00:00.000Z",
          completedCount: 1,
          abandonedCount: 0,
          completedSeconds: 1800, // 30m
        },
        // Earlier 4-day streak (Nov 10–13) to test longestStreak30d > focusStreakDays
        {
          hourBucketUtc: "2026-11-10T09:00:00.000Z",
          completedCount: 1,
          abandonedCount: 0,
          completedSeconds: 1500,
        },
        {
          hourBucketUtc: "2026-11-11T09:00:00.000Z",
          completedCount: 1,
          abandonedCount: 0,
          completedSeconds: 1500,
        },
        {
          hourBucketUtc: "2026-11-12T09:00:00.000Z",
          completedCount: 1,
          abandonedCount: 0,
          completedSeconds: 1500,
        },
        {
          hourBucketUtc: "2026-11-13T09:00:00.000Z",
          completedCount: 1,
          abandonedCount: 0,
          completedSeconds: 1500,
        },
      ],
      recent7d: {
        completedCount: 5,
        abandonedCount: 0,
        avgCompletedSeconds: 2160,
        totalCompletedSeconds: 10800,
      },
    });

    assert.equal(profile.weeklyFocusSeries.length, 7);
    assert.equal(profile.consistencyHeatmap28d.length, 28);
    assert.equal(profile.weeklyFocusSeries[6]?.date, "2026-11-28");
    assert.equal(profile.weeklyFocusSeries[6]?.focusMinutes, 60);
    assert.equal(profile.weeklyFocusSeries[5]?.focusMinutes, 90);
    assert.equal(profile.weeklyFocusSeries[4]?.focusMinutes, 30);
    assert.equal(profile.weeklyFocusHours, 3.0);
    assert.equal(profile.activeDaysLast7d, 3);
    assert.equal(profile.focusStreakDays, 3);
    assert.equal(profile.longestStreak30d, 4);
    assert.equal(profile.totalFocusHours30d, 4.7);

    // Intensity should scale cleanly to 4 on the peak 90m day and 0 on inactive days
    const peakCell = profile.consistencyHeatmap28d.find(
      (c) => c.date === "2026-11-27",
    );
    const idleCell = profile.consistencyHeatmap28d.find(
      (c) => c.date === "2026-11-25",
    );
    assert.equal(peakCell?.intensity, 4);
    assert.equal(idleCell?.intensity, 0);
  });

  it("handles empty focus history gracefully with zeroed series and heatmap", () => {
    const profile = computeEnergyProfile({
      now: new Date("2026-11-28T15:00:00.000Z"),
      timeZone: "UTC",
      hourlyRows30d: [],
      recent7d: {
        completedCount: 0,
        abandonedCount: 0,
        avgCompletedSeconds: 0,
        totalCompletedSeconds: 0,
      },
    });

    assert.equal(profile.weeklyFocusHours, 0);
    assert.equal(profile.totalFocusHours30d, 0);
    assert.equal(profile.activeDaysLast7d, 0);
    assert.equal(profile.focusStreakDays, 0);
    assert.equal(profile.longestStreak30d, 0);
    assert.equal(profile.weeklyFocusSeries.length, 7);
    assert.equal(profile.consistencyHeatmap28d.length, 28);
    assert.ok(profile.consistencyHeatmap28d.every((c) => c.intensity === 0));
  });

  it("computes intensity buckets and longest streaks deterministically", () => {
    assert.equal(computeConsistencyIntensity(0, 120), 0);
    assert.equal(computeConsistencyIntensity(15, 120), 1);
    assert.equal(computeConsistencyIntensity(40, 120), 2);
    assert.equal(computeConsistencyIntensity(70, 120), 3);
    assert.equal(computeConsistencyIntensity(100, 120), 4);

    assert.equal(
      calculateLongestStreakInWindow(
        ["2026-11-20", "2026-11-21", "2026-11-22", "2026-11-25"],
        "2026-11-28",
        30,
      ),
      3,
    );
  });
});
