import { describe, expect, it } from "vitest";
import {
  buildDeterministicDailyBriefing,
  calculateFocusStreakDays,
  computeCognitiveCapacityScore,
  computeEnergyProfile,
  findPeakAndSlumpWindows,
  formatHourWindow,
  isHourInWindow,
  sanitizeTimeZone,
  type HourlyPerformanceBucket,
} from "../utils/energyEngine.js";

function makeEmptyHourlyBuckets(): HourlyPerformanceBucket[] {
  return Array.from({ length: 24 }, (_, hour) => ({
    hour,
    label: `${String(hour).padStart(2, "0")}:00`,
    completionRate: 0,
    completedSessions: 0,
    abandonedSessions: 0,
    totalSessions: 0,
    deepWorkMinutes: 0,
  }));
}

describe("Adaptive Burnout & Energy Pattern Engine", () => {
  describe("computeCognitiveCapacityScore", () => {
    it("returns 0 when user has no historical focus sessions", () => {
      const score = computeCognitiveCapacityScore({
        recent7dCompleted: 0,
        recent7dAbandoned: 0,
        avgFocusDurationMinutes: 0,
        focusStreakDays: 0,
        activeDaysLast7d: 0,
        totalSessions30d: 0,
        completionRate30d: 0,
      });
      expect(score).toBe(0);
    });

    it("returns 100 for peak completion rate, 45m+ duration, and 7-day focus streak", () => {
      const score = computeCognitiveCapacityScore({
        recent7dCompleted: 14,
        recent7dAbandoned: 0,
        avgFocusDurationMinutes: 50,
        focusStreakDays: 7,
        activeDaysLast7d: 7,
        totalSessions30d: 30,
        completionRate30d: 100,
      });
      expect(score).toBe(100);
    });

    it("scores higher for strong completion & streak than high abandonment", () => {
      const strong = computeCognitiveCapacityScore({
        recent7dCompleted: 9,
        recent7dAbandoned: 1,
        avgFocusDurationMinutes: 40,
        focusStreakDays: 5,
        activeDaysLast7d: 5,
        totalSessions30d: 20,
        completionRate30d: 90,
      });

      const fatigued = computeCognitiveCapacityScore({
        recent7dCompleted: 2,
        recent7dAbandoned: 6,
        avgFocusDurationMinutes: 15,
        focusStreakDays: 1,
        activeDaysLast7d: 2,
        totalSessions30d: 12,
        completionRate30d: 40,
      });

      expect(strong).toBeGreaterThanOrEqual(80);
      expect(fatigued).toBeLessThan(45);
      expect(strong).toBeGreaterThan(fatigued);
    });

    it("falls back to 30-day completion rate when recent 7 days have 0 sessions", () => {
      const score = computeCognitiveCapacityScore({
        recent7dCompleted: 0,
        recent7dAbandoned: 0,
        avgFocusDurationMinutes: 25,
        focusStreakDays: 0,
        activeDaysLast7d: 0,
        totalSessions30d: 8,
        completionRate30d: 80,
      });
      expect(score).toBeGreaterThan(45);
      expect(score).toBeLessThan(70);
    });
  });

  describe("findPeakAndSlumpWindows", () => {
    it("returns null windows when all 24 hour buckets are empty", () => {
      const { peakWindow, slumpWindow } = findPeakAndSlumpWindows(
        makeEmptyHourlyBuckets(),
      );
      expect(peakWindow).toBeNull();
      expect(slumpWindow).toBeNull();
    });

    it("identifies 09:00–11:00 as peakWindow and 15:00–17:00 as slumpWindow", () => {
      const buckets = makeEmptyHourlyBuckets();

      // Strong morning focus (09:00–11:00): 8 completed, 0 abandoned, 240m
      buckets[9] = {
        ...buckets[9]!,
        completedSessions: 4,
        abandonedSessions: 0,
        totalSessions: 4,
        completionRate: 100,
        deepWorkMinutes: 120,
      };
      buckets[10] = {
        ...buckets[10]!,
        completedSessions: 4,
        abandonedSessions: 0,
        totalSessions: 4,
        completionRate: 100,
        deepWorkMinutes: 120,
      };

      // Afternoon dip (15:00–17:00): 1 completed, 5 abandoned, 25m
      buckets[15] = {
        ...buckets[15]!,
        completedSessions: 1,
        abandonedSessions: 3,
        totalSessions: 4,
        completionRate: 25,
        deepWorkMinutes: 25,
      };
      buckets[16] = {
        ...buckets[16]!,
        completedSessions: 0,
        abandonedSessions: 2,
        totalSessions: 2,
        completionRate: 0,
        deepWorkMinutes: 0,
      };

      const { peakWindow, slumpWindow } = findPeakAndSlumpWindows(buckets);
      expect(peakWindow).not.toBeNull();
      expect(peakWindow?.label).toBe("09:00–11:00");
      expect(peakWindow?.completionRate).toBe(100);
      expect(peakWindow?.deepWorkMinutes).toBe(240);

      expect(slumpWindow).not.toBeNull();
      expect(slumpWindow?.label).toBe("15:00–17:00");
      expect(slumpWindow?.completionRate).toBe(17);
    });

    it("ensures slumpWindow never overlaps peakWindow hours", () => {
      const buckets = makeEmptyHourlyBuckets();
      buckets[9] = {
        ...buckets[9]!,
        completedSessions: 5,
        abandonedSessions: 0,
        totalSessions: 5,
        completionRate: 100,
        deepWorkMinutes: 150,
      };
      buckets[10] = {
        ...buckets[10]!,
        completedSessions: 2,
        abandonedSessions: 1,
        totalSessions: 3,
        completionRate: 67,
        deepWorkMinutes: 50,
      };
      buckets[14] = {
        ...buckets[14]!,
        completedSessions: 1,
        abandonedSessions: 3,
        totalSessions: 4,
        completionRate: 25,
        deepWorkMinutes: 25,
      };

      const { peakWindow, slumpWindow } = findPeakAndSlumpWindows(buckets);
      expect(peakWindow?.startHour).toBe(9);
      expect(slumpWindow).not.toBeNull();
      const peakHours = new Set([
        peakWindow!.startHour,
        (peakWindow!.startHour + 1) % 24,
      ]);
      expect(peakHours.has(slumpWindow!.startHour)).toBe(false);
      expect(peakHours.has((slumpWindow!.startHour + 1) % 24)).toBe(false);
    });
  });

  describe("computeEnergyProfile end-to-end", () => {
    it("recommends 50m deep work during peak window with strong 7d stats", () => {
      const now = new Date("2026-11-21T09:30:00.000Z");
      const profile = computeEnergyProfile({
        timeZone: "UTC",
        now,
        hourlyRows30d: [
          {
            hourBucketUtc: "2026-11-17T09:00:00.000Z",
            completedCount: 2,
            abandonedCount: 0,
            completedSeconds: 6000,
          },
          {
            hourBucketUtc: "2026-11-18T10:00:00.000Z",
            completedCount: 2,
            abandonedCount: 0,
            completedSeconds: 6000,
          },
          {
            hourBucketUtc: "2026-11-19T09:00:00.000Z",
            completedCount: 2,
            abandonedCount: 0,
            completedSeconds: 6000,
          },
          {
            hourBucketUtc: "2026-11-20T09:00:00.000Z",
            completedCount: 2,
            abandonedCount: 0,
            completedSeconds: 6000,
          },
          {
            hourBucketUtc: "2026-11-21T09:00:00.000Z",
            completedCount: 1,
            abandonedCount: 0,
            completedSeconds: 3000,
          },
          {
            hourBucketUtc: "2026-11-19T15:00:00.000Z",
            completedCount: 0,
            abandonedCount: 2,
            completedSeconds: 0,
          },
          {
            hourBucketUtc: "2026-11-20T16:00:00.000Z",
            completedCount: 1,
            abandonedCount: 2,
            completedSeconds: 1500,
          },
        ],
        recent7d: {
          completedCount: 10,
          abandonedCount: 2,
          avgCompletedSeconds: 2850,
          totalCompletedSeconds: 28500,
        },
      });

      expect(profile.hourlyPerformance).toHaveLength(24);
      expect(profile.peakWindow?.label).toBe("09:00–11:00");
      expect(profile.slumpWindow?.label).toBe("15:00–17:00");
      expect(profile.isInPeakWindow).toBe(true);
      expect(profile.isInSlumpWindow).toBe(false);
      expect(profile.recommendedSessionLength).toBe(50);
      expect(profile.cognitiveCapacityScore).toBeGreaterThanOrEqual(75);
      expect(profile.focusStreakDays).toBe(5);
      expect(profile.actionableInsight).toContain("09:00–11:00");
    });

    it("detects afternoon slump window and switches recommendation to 25m micro-sprint", () => {
      const now = new Date("2026-11-21T15:20:00.000Z");
      const profile = computeEnergyProfile({
        timeZone: "UTC",
        now,
        hourlyRows30d: [
          {
            hourBucketUtc: "2026-11-20T09:00:00.000Z",
            completedCount: 3,
            abandonedCount: 0,
            completedSeconds: 7200,
          },
          {
            hourBucketUtc: "2026-11-20T10:00:00.000Z",
            completedCount: 2,
            abandonedCount: 0,
            completedSeconds: 4800,
          },
          {
            hourBucketUtc: "2026-11-20T15:00:00.000Z",
            completedCount: 1,
            abandonedCount: 3,
            completedSeconds: 1200,
          },
          {
            hourBucketUtc: "2026-11-20T16:00:00.000Z",
            completedCount: 0,
            abandonedCount: 2,
            completedSeconds: 0,
          },
        ],
        recent7d: {
          completedCount: 6,
          abandonedCount: 5,
          avgCompletedSeconds: 2200,
          totalCompletedSeconds: 13200,
        },
      });

      expect(profile.isInSlumpWindow).toBe(true);
      expect(profile.highAbandonmentRisk).toBe(true);
      expect(profile.recommendedSessionLength).toBe(25);
      expect(profile.burnoutRisk).toBe("HIGH");
      expect(profile.actionableInsight).toMatch(/25m/i);
      expect(buildDeterministicDailyBriefing(profile)).toContain("09:00–11:00");
    });

    it("handles empty history gracefully without NaN values", () => {
      const profile = computeEnergyProfile({
        timeZone: "America/Los_Angeles",
        now: new Date("2026-11-21T18:00:00.000Z"),
        hourlyRows30d: [],
        recent7d: {
          completedCount: 0,
          abandonedCount: 0,
          avgCompletedSeconds: 0,
          totalCompletedSeconds: 0,
        },
      });

      expect(profile.cognitiveCapacityScore).toBe(0);
      expect(profile.capacityBand).toBe("CALIBRATING");
      expect(profile.hasEnoughData).toBe(false);
      expect(profile.peakWindow).toBeNull();
      expect(profile.slumpWindow).toBeNull();
      expect(profile.recommendedSessionLength).toBe(25);
      expect(profile.hourlyPerformance).toHaveLength(24);
      expect(profile.actionableInsight.length).toBeGreaterThan(20);
    });
  });

  describe("helpers", () => {
    it("formats midnight wrap-around windows and checks membership accurately", () => {
      expect(formatHourWindow(23, 2)).toBe("23:00–01:00");
      expect(isHourInWindow(23, { startHour: 23, endHour: 1 })).toBe(true);
      expect(isHourInWindow(0, { startHour: 23, endHour: 1 })).toBe(true);
      expect(isHourInWindow(1, { startHour: 23, endHour: 1 })).toBe(false);
    });

    it("calculates focus streaks across consecutive days and sanitizes invalid timezones", () => {
      expect(
        calculateFocusStreakDays(
          ["2026-11-18", "2026-11-19", "2026-11-20"],
          "2026-11-21",
        ),
      ).toBe(3);
      expect(
        calculateFocusStreakDays(["2026-11-15", "2026-11-16"], "2026-11-21"),
      ).toBe(0);
      expect(sanitizeTimeZone("America/New_York")).toBe("America/New_York");
      expect(sanitizeTimeZone("Invalid/Zone; DROP TABLE")).toBe("UTC");
    });
  });
});
