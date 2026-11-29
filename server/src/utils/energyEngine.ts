import { addDaysToDateKey, formatLocalDate } from "./streak.js";

export interface HourlyPerformanceBucket {
  hour: number;
  label: string;
  completionRate: number;
  completedSessions: number;
  abandonedSessions: number;
  totalSessions: number;
  deepWorkMinutes: number;
}

export interface EnergyWindow {
  startHour: number;
  endHour: number;
  label: string;
  completionRate: number;
  deepWorkMinutes: number;
  sessions: number;
}

export type CapacityBand = "CALIBRATING" | "RECOVERY" | "STEADY" | "PEAK";
export type BurnoutRisk = "LOW" | "MODERATE" | "HIGH";

export interface DailyFocusPoint {
  date: string;
  dayLabel: string;
  focusMinutes: number;
  focusHours: number;
  completedSessions: number;
  active: boolean;
}

export interface ConsistencyDayCell {
  date: string;
  dayLabel: string;
  focusMinutes: number;
  completedSessions: number;
  intensity: 0 | 1 | 2 | 3 | 4;
}

export interface EnergyProfileResult {
  cognitiveCapacityScore: number;
  capacityBand: CapacityBand;
  burnoutRisk: BurnoutRisk;
  hourlyPerformance: HourlyPerformanceBucket[];
  peakWindow: EnergyWindow | null;
  slumpWindow: EnergyWindow | null;
  recommendedSessionLength: 25 | 50;
  currentHour: number;
  isInPeakWindow: boolean;
  isInSlumpWindow: boolean;
  highAbandonmentRisk: boolean;
  currentHourCompletionRate: number | null;
  recent7dCompletionRate: number;
  recent7dAbandonedRate: number;
  avgFocusDurationMinutes: number;
  focusStreakDays: number;
  longestStreak30d: number;
  activeDaysLast7d: number;
  weeklyFocusHours: number;
  totalFocusHours30d: number;
  weeklyFocusSeries: DailyFocusPoint[];
  consistencyHeatmap28d: ConsistencyDayCell[];
  totalSessions30d: number;
  completedSessions30d: number;
  abandonedSessions30d: number;
  totalDeepWorkMinutes30d: number;
  hasEnoughData: boolean;
  actionableInsight: string;
}

export interface HourlyAggregateRow {
  hourBucketUtc: Date | string;
  completedCount: number;
  abandonedCount: number;
  completedSeconds: number;
}

export interface RecentWindowAggregate {
  completedCount: number;
  abandonedCount: number;
  avgCompletedSeconds: number;
  totalCompletedSeconds: number;
}

export interface ComputeEnergyProfileInput {
  hourlyRows30d: HourlyAggregateRow[];
  recent7d: RecentWindowAggregate;
  timeZone?: string;
  now?: Date;
}

export function sanitizeTimeZone(raw?: string | null): string {
  if (!raw || typeof raw !== "string") return "UTC";
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 64) return "UTC";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: trimmed });
    return trimmed;
  } catch {
    return "UTC";
  }
}

export function getLocalHour(date: Date, timeZone = "UTC"): number {
  try {
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone,
      hour: "2-digit",
      hour12: false,
    }).formatToParts(date);
    const hourStr = parts.find((p) => p.type === "hour")?.value;
    if (hourStr !== undefined) {
      const parsed = Number.parseInt(hourStr, 10);
      if (!Number.isNaN(parsed)) {
        return parsed === 24 ? 0 : Math.min(23, Math.max(0, parsed));
      }
    }
  } catch {
    // Fallback to UTC hour
  }
  return date.getUTCHours();
}

export function formatHourLabel(hour: number): string {
  const normalized = ((Math.floor(hour) % 24) + 24) % 24;
  return `${String(normalized).padStart(2, "0")}:00`;
}

export function formatHourWindow(startHour: number, spanHours = 2): string {
  const start = ((Math.floor(startHour) % 24) + 24) % 24;
  const end = (start + spanHours) % 24;
  return `${formatHourLabel(start)}–${formatHourLabel(end)}`;
}

export function isHourInWindow(
  hour: number,
  window: Pick<EnergyWindow, "startHour" | "endHour"> | null,
): boolean {
  if (!window) return false;
  const h = ((hour % 24) + 24) % 24;
  if (window.startHour < window.endHour) {
    return h >= window.startHour && h < window.endHour;
  }
  // Wrap-around midnight (e.g., 23:00–01:00)
  return h >= window.startHour || h < window.endHour;
}

export function calculateFocusStreakDays(
  activeDateKeys: Iterable<string>,
  todayKey: string,
): number {
  const dateSet = new Set<string>();
  for (const key of activeDateKeys) {
    if (key <= todayKey) {
      dateSet.add(key);
    }
  }
  if (dateSet.size === 0) return 0;

  const yesterdayKey = addDaysToDateKey(todayKey, -1);
  let cursor: string | null = dateSet.has(todayKey)
    ? todayKey
    : dateSet.has(yesterdayKey)
      ? yesterdayKey
      : null;

  let streak = 0;
  while (cursor && dateSet.has(cursor)) {
    streak += 1;
    cursor = addDaysToDateKey(cursor, -1);
  }
  return streak;
}

export interface CognitiveCapacityInputs {
  recent7dCompleted: number;
  recent7dAbandoned: number;
  avgFocusDurationMinutes: number;
  focusStreakDays: number;
  activeDaysLast7d: number;
  totalSessions30d: number;
  completionRate30d: number;
}

/**
 * Computes the 0–100 Cognitive Capacity Score weighted from:
 * - 45% recent 7-day completion rate (falls back to 30-day rate if 7d has 0 sessions)
 * - 30% average uninterrupted focus duration (45m = 100%, smooth saturation)
 * - 25% streak & weekly consistency (blends active streak up to 7d with active days in last 7d)
 */
export function computeCognitiveCapacityScore(
  input: CognitiveCapacityInputs,
): number {
  if (input.totalSessions30d <= 0) {
    return 0;
  }

  const recentTotal = input.recent7dCompleted + input.recent7dAbandoned;
  const completionRate =
    recentTotal > 0
      ? (input.recent7dCompleted / recentTotal) * 100
      : input.completionRate30d;

  // Duration score: 25m -> ~70, 45m+ -> 100, 0m -> 0
  const durationRatio = Math.min(1, Math.max(0, input.avgFocusDurationMinutes / 45));
  const durationScore =
    input.avgFocusDurationMinutes > 0
      ? Math.min(100, Math.round(Math.pow(durationRatio, 0.72) * 100))
      : 0;

  // Consistency score: blend consecutive focus streak (60%) and 7-day active cadence (40%)
  const streakNorm = Math.min(1, Math.max(0, input.focusStreakDays / 7));
  const cadenceNorm = Math.min(1, Math.max(0, input.activeDaysLast7d / 5));
  const consistencyScore = Math.round((streakNorm * 0.6 + cadenceNorm * 0.4) * 100);

  const weighted =
    completionRate * 0.45 + durationScore * 0.3 + consistencyScore * 0.25;

  return Math.min(100, Math.max(0, Math.round(weighted)));
}

interface CandidateWindow {
  startHour: number;
  endHour: number;
  completionRate: number;
  smoothedCompletionRate: number;
  deepWorkMinutes: number;
  sessions: number;
  abandonedSessions: number;
  activeHours: number;
  compositeScore: number;
}

/**
 * Identifies the highest-performing 2-hour contiguous block (peakWindow)
 * and lowest-performing non-overlapping 2-hour block (slumpWindow) from 24-hour buckets.
 */
export function findPeakAndSlumpWindows(
  hourlyPerformance: HourlyPerformanceBucket[],
): { peakWindow: EnergyWindow | null; slumpWindow: EnergyWindow | null } {
  const candidates: CandidateWindow[] = [];

  for (let start = 0; start < 24; start++) {
    const b1 = hourlyPerformance[start]!;
    const b2 = hourlyPerformance[(start + 1) % 24]!;

    // Anchor every 2-hour window on an hour with actual recorded activity so empty
    // preceding hours cannot artificially split or shift a real work block.
    if (b1.totalSessions === 0) continue;

    const completed = b1.completedSessions + b2.completedSessions;
    const abandoned = b1.abandonedSessions + b2.abandonedSessions;
    const sessions = completed + abandoned;

    const deepWorkMinutes = b1.deepWorkMinutes + b2.deepWorkMinutes;
    const completionRate = Math.round((completed / sessions) * 100);
    // Bayesian/Laplace shrinkage toward a 50% prior (weight = 4 pseudo-sessions)
    // prevents a sparse 1–2 session tail from outweighing a dense multi-hour block.
    const smoothedCompletionRate = ((completed + 2) / (sessions + 4)) * 100;
    const activeHours = (b1.totalSessions > 0 ? 1 : 0) + (b2.totalSessions > 0 ? 1 : 0);

    candidates.push({
      startHour: start,
      endHour: (start + 2) % 24,
      completionRate,
      smoothedCompletionRate,
      deepWorkMinutes,
      sessions,
      abandonedSessions: abandoned,
      activeHours,
      compositeScore: 0,
    });
  }

  if (candidates.length === 0) {
    return { peakWindow: null, slumpWindow: null };
  }

  const maxMinutes = Math.max(
    1,
    ...candidates.map((c) => c.deepWorkMinutes),
  );

  for (const c of candidates) {
    const volumeScore = (c.deepWorkMinutes / maxMinutes) * 100;
    // Smoothed completion reliability drives 75%, deep-work volume drives 25%
    c.compositeScore = c.smoothedCompletionRate * 0.75 + volumeScore * 0.25;
  }

  // Peak: highest compositeScore, tie-break by more active hours, higher completionRate, more deepWorkMinutes, earlier hour
  const sortedForPeak = [...candidates].sort((a, b) => {
    if (Math.abs(b.compositeScore - a.compositeScore) > 0.001) {
      return b.compositeScore - a.compositeScore;
    }
    if (b.activeHours !== a.activeHours) {
      return b.activeHours - a.activeHours;
    }
    if (b.completionRate !== a.completionRate) {
      return b.completionRate - a.completionRate;
    }
    if (b.deepWorkMinutes !== a.deepWorkMinutes) {
      return b.deepWorkMinutes - a.deepWorkMinutes;
    }
    return a.startHour - b.startHour;
  });

  const best = sortedForPeak[0]!;
  const peakWindow: EnergyWindow = {
    startHour: best.startHour,
    endHour: best.endHour,
    label: formatHourWindow(best.startHour, 2),
    completionRate: best.completionRate,
    deepWorkMinutes: best.deepWorkMinutes,
    sessions: best.sessions,
  };

  // Non-overlapping candidates for slump window
  const peakHours = new Set([best.startHour, (best.startHour + 1) % 24]);
  const nonOverlapping = candidates.filter(
    (c) => !peakHours.has(c.startHour) && !peakHours.has((c.startHour + 1) % 24),
  );

  if (nonOverlapping.length === 0) {
    return { peakWindow, slumpWindow: null };
  }

  // Slump: lowest Bayesian-smoothed completion rate first, then more abandoned sessions,
  // then more active hours, then lowest compositeScore
  const sortedForSlump = [...nonOverlapping].sort((a, b) => {
    if (Math.abs(a.smoothedCompletionRate - b.smoothedCompletionRate) > 0.001) {
      return a.smoothedCompletionRate - b.smoothedCompletionRate;
    }
    if (b.abandonedSessions !== a.abandonedSessions) {
      return b.abandonedSessions - a.abandonedSessions;
    }
    if (b.activeHours !== a.activeHours) {
      return b.activeHours - a.activeHours;
    }
    if (a.compositeScore !== b.compositeScore) {
      return a.compositeScore - b.compositeScore;
    }
    return a.startHour - b.startHour;
  });

  const worst = sortedForSlump[0]!;
  // Avoid flagging a slump if every active block is equally high-performing (e.g., all >= 95% and equal rate)
  const slumpWindow: EnergyWindow | null =
    worst.completionRate >= 95 && worst.completionRate === best.completionRate
      ? null
      : {
          startHour: worst.startHour,
          endHour: worst.endHour,
          label: formatHourWindow(worst.startHour, 2),
          completionRate: worst.completionRate,
          deepWorkMinutes: worst.deepWorkMinutes,
          sessions: worst.sessions,
        };

  return { peakWindow, slumpWindow };
}

function getTimeOfDayDescriptor(hour: number): string {
  if (hour >= 5 && hour < 12) return "Morning";
  if (hour >= 12 && hour < 17) return "Afternoon";
  if (hour >= 17 && hour < 21) return "Evening";
  return "Late-night";
}

export function buildActionableInsight(params: {
  hasEnoughData: boolean;
  totalSessions30d: number;
  cognitiveCapacityScore: number;
  peakWindow: EnergyWindow | null;
  slumpWindow: EnergyWindow | null;
  isInPeakWindow: boolean;
  isInSlumpWindow: boolean;
  highAbandonmentRisk: boolean;
  recommendedSessionLength: 25 | 50;
  currentHour: number;
  recent7dAbandonedRate: number;
}): string {
  if (params.totalSessions30d === 0) {
    return "Complete your first focus session to map your daily energy curve and unlock personalized session sizing.";
  }

  if (!params.hasEnoughData) {
    const peakNote = params.peakWindow
      ? ` Early data points toward ${params.peakWindow.label} as a productive block.`
      : "";
    return `Calibrating your rhythm (${params.totalSessions30d} session${params.totalSessions30d === 1 ? "" : "s"} logged).${peakNote} Keep logging focus blocks to sharpen peak and slump detection.`;
  }

  const period = getTimeOfDayDescriptor(params.currentHour);

  if (params.isInSlumpWindow && params.slumpWindow) {
    return `${period} energy dip detected (${params.slumpWindow.label}, ${params.slumpWindow.completionRate}% completion). Switch to 25m micro-sprints and save heavy architecture work for ${params.peakWindow ? params.peakWindow.label : "your next high-focus block"}.`;
  }

  if (params.highAbandonmentRisk) {
    return `Session drop-off climbed to ${params.recent7dAbandonedRate}% over the last 7 days. Lower friction with 25m micro-sprints and take a full 5–15m break between blocks to rebuild momentum.`;
  }

  if (params.isInPeakWindow && params.peakWindow) {
    return `You are inside your peak focus window (${params.peakWindow.label}, ${params.peakWindow.completionRate}% completion). Protect this block for your hardest task with a ${params.recommendedSessionLength}m deep-work sprint.`;
  }

  if (params.peakWindow && params.slumpWindow) {
    return `Your strongest deep-work window is ${params.peakWindow.label} (${params.peakWindow.completionRate}% completion), while focus dips around ${params.slumpWindow.label}. Schedule complex tasks during peak hours and use ${params.recommendedSessionLength}m blocks right now.`;
  }

  if (params.peakWindow) {
    return `Strongest focus consistency occurs around ${params.peakWindow.label} (${params.peakWindow.completionRate}% completion). Use ${params.recommendedSessionLength}m blocks to maintain steady cognitive capacity (${params.cognitiveCapacityScore}/100).`;
  }

  return `Cognitive capacity is at ${params.cognitiveCapacityScore}/100. Run structured ${params.recommendedSessionLength}m focus blocks with intentional breaks to sustain output.`;
}

export function buildDeterministicDailyBriefing(
  profile: EnergyProfileResult,
): string {
  if (profile.totalSessions30d === 0) {
    return "Start with a single 25-minute focus sprint on your highest-priority task today. Once FocusFlow has a few completed sessions across different hours, your daily briefing will map your exact peak deep-work window and protect you from afternoon slumps.";
  }

  const parts: string[] = [];
  parts.push(
    `Cognitive capacity stands at ${profile.cognitiveCapacityScore}/100 (${profile.recent7dCompletionRate}% 7-day completion rate, ${profile.avgFocusDurationMinutes}m average uninterrupted block).`,
  );

  if (profile.peakWindow) {
    parts.push(
      `Protect ${profile.peakWindow.label} for high-leverage work—you complete ${profile.peakWindow.completionRate}% of sessions during that window.`,
    );
  }

  if (profile.slumpWindow) {
    parts.push(
      `Around ${profile.slumpWindow.label}, drop down to 25-minute micro-sprints or batch low-friction administrative tasks.`,
    );
  } else if (profile.highAbandonmentRisk) {
    parts.push(
      "Recent early stops signal fatigue—cap sprints at 25 minutes today and step away from your screen during breaks.",
    );
  } else {
    parts.push(
      `Your recommended preset right now is ${profile.recommendedSessionLength} minutes.`,
    );
  }

  return parts.join(" ");
}

function formatShortWeekday(dateKey: string): string {
  try {
    return new Intl.DateTimeFormat("en-US", {
      weekday: "short",
      timeZone: "UTC",
    }).format(new Date(`${dateKey}T12:00:00.000Z`));
  } catch {
    return dateKey.slice(5);
  }
}

export function calculateLongestStreakInWindow(
  activeDateKeys: Iterable<string>,
  endDateKey: string,
  windowDays = 30,
): number {
  const activeSet = new Set<string>(activeDateKeys);
  let longest = 0;
  let current = 0;
  for (let offset = -(windowDays - 1); offset <= 0; offset++) {
    const key = addDaysToDateKey(endDateKey, offset);
    if (activeSet.has(key)) {
      current += 1;
      if (current > longest) longest = current;
    } else {
      current = 0;
    }
  }
  return longest;
}

export function computeConsistencyIntensity(
  focusMinutes: number,
  maxMinutes: number,
): 0 | 1 | 2 | 3 | 4 {
  if (focusMinutes <= 0) return 0;
  const baseline = Math.max(60, maxMinutes);
  const ratio = focusMinutes / baseline;
  if (ratio >= 0.75) return 4;
  if (ratio >= 0.5) return 3;
  if (ratio >= 0.25) return 2;
  return 1;
}

export function computeEnergyProfile(
  input: ComputeEnergyProfileInput,
): EnergyProfileResult {
  const timeZone = sanitizeTimeZone(input.timeZone);
  const now = input.now ?? new Date();
  const todayKey = formatLocalDate(now, timeZone);
  const currentHour = getLocalHour(now, timeZone);

  const buckets: HourlyPerformanceBucket[] = Array.from(
    { length: 24 },
    (_, hour) => ({
      hour,
      label: formatHourLabel(hour),
      completionRate: 0,
      completedSessions: 0,
      abandonedSessions: 0,
      totalSessions: 0,
      deepWorkMinutes: 0,
    }),
  );

  const activeDateKeys = new Set<string>();
  const activeDatesLast7d = new Set<string>();
  const dailyTotalsMap = new Map<
    string,
    { completedSeconds: number; completedSessions: number }
  >();
  const sevenDaysAgoKey = addDaysToDateKey(todayKey, -6);

  let completedSessions30d = 0;
  let abandonedSessions30d = 0;
  let totalCompletedSeconds30d = 0;

  for (const row of input.hourlyRows30d) {
    const dt =
      row.hourBucketUtc instanceof Date
        ? row.hourBucketUtc
        : new Date(row.hourBucketUtc);
    if (Number.isNaN(dt.getTime())) continue;

    const localHour = getLocalHour(dt, timeZone);
    const completed = Math.max(0, Number(row.completedCount) || 0);
    const abandoned = Math.max(0, Number(row.abandonedCount) || 0);
    const seconds = Math.max(0, Number(row.completedSeconds) || 0);

    const bucket = buckets[localHour]!;
    bucket.completedSessions += completed;
    bucket.abandonedSessions += abandoned;
    bucket.totalSessions += completed + abandoned;
    bucket.deepWorkMinutes += Math.round(seconds / 60);

    completedSessions30d += completed;
    abandonedSessions30d += abandoned;
    totalCompletedSeconds30d += seconds;

    if (completed > 0 || seconds > 0) {
      const dateKey = formatLocalDate(dt, timeZone);
      const prev = dailyTotalsMap.get(dateKey) ?? {
        completedSeconds: 0,
        completedSessions: 0,
      };
      prev.completedSeconds += seconds;
      prev.completedSessions += completed;
      dailyTotalsMap.set(dateKey, prev);

      if (completed > 0) {
        activeDateKeys.add(dateKey);
        if (dateKey >= sevenDaysAgoKey && dateKey <= todayKey) {
          activeDatesLast7d.add(dateKey);
        }
      }
    }
  }

  for (const bucket of buckets) {
    bucket.completionRate =
      bucket.totalSessions > 0
        ? Math.round((bucket.completedSessions / bucket.totalSessions) * 100)
        : 0;
  }

  const totalSessions30d = completedSessions30d + abandonedSessions30d;
  const completionRate30d =
    totalSessions30d > 0
      ? Math.round((completedSessions30d / totalSessions30d) * 100)
      : 0;

  const recentCompleted = Math.max(0, Number(input.recent7d.completedCount) || 0);
  const recentAbandoned = Math.max(0, Number(input.recent7d.abandonedCount) || 0);
  const recentTotal = recentCompleted + recentAbandoned;

  const recent7dCompletionRate =
    recentTotal > 0
      ? Math.round((recentCompleted / recentTotal) * 100)
      : completionRate30d;
  const recent7dAbandonedRate =
    recentTotal > 0
      ? Math.round((recentAbandoned / recentTotal) * 100)
      : totalSessions30d > 0
        ? 100 - completionRate30d
        : 0;

  const avgSeconds =
    recentCompleted > 0 && input.recent7d.avgCompletedSeconds > 0
      ? input.recent7d.avgCompletedSeconds
      : completedSessions30d > 0
        ? totalCompletedSeconds30d / completedSessions30d
        : 0;
  const avgFocusDurationMinutes = Math.round(avgSeconds / 60);

  const focusStreakDays = calculateFocusStreakDays(activeDateKeys, todayKey);
  const longestStreak30d = calculateLongestStreakInWindow(
    activeDateKeys,
    todayKey,
    30,
  );

  // Build last-7-day chronological focus series
  const weeklyFocusSeries: DailyFocusPoint[] = [];
  let weeklySeconds = 0;
  for (let offset = -6; offset <= 0; offset++) {
    const dateKey = addDaysToDateKey(todayKey, offset);
    const entry = dailyTotalsMap.get(dateKey);
    const secs = entry?.completedSeconds ?? 0;
    const sessions = entry?.completedSessions ?? 0;
    const focusMinutes = Math.round(secs / 60);
    weeklySeconds += secs;
    weeklyFocusSeries.push({
      date: dateKey,
      dayLabel: formatShortWeekday(dateKey),
      focusMinutes,
      focusHours: Number((focusMinutes / 60).toFixed(1)),
      completedSessions: sessions,
      active: sessions > 0 || focusMinutes > 0,
    });
  }

  // Build 28-day (4-week) consistency heatmap
  const raw28d: Array<{
    date: string;
    dayLabel: string;
    focusMinutes: number;
    completedSessions: number;
  }> = [];
  let max28dMinutes = 0;
  for (let offset = -27; offset <= 0; offset++) {
    const dateKey = addDaysToDateKey(todayKey, offset);
    const entry = dailyTotalsMap.get(dateKey);
    const focusMinutes = Math.round((entry?.completedSeconds ?? 0) / 60);
    if (focusMinutes > max28dMinutes) max28dMinutes = focusMinutes;
    raw28d.push({
      date: dateKey,
      dayLabel: formatShortWeekday(dateKey),
      focusMinutes,
      completedSessions: entry?.completedSessions ?? 0,
    });
  }

  const consistencyHeatmap28d: ConsistencyDayCell[] = raw28d.map((cell) => ({
    ...cell,
    intensity: computeConsistencyIntensity(cell.focusMinutes, max28dMinutes),
  }));

  const weeklyFocusHours = Number((weeklySeconds / 3600).toFixed(1));
  const totalDeepWorkMinutes30d = Math.round(totalCompletedSeconds30d / 60);
  const totalFocusHours30d = Number((totalCompletedSeconds30d / 3600).toFixed(1));
  const activeDaysLast7d = activeDatesLast7d.size;

  const cognitiveCapacityScore = computeCognitiveCapacityScore({
    recent7dCompleted: recentCompleted,
    recent7dAbandoned: recentAbandoned,
    avgFocusDurationMinutes,
    focusStreakDays,
    activeDaysLast7d,
    totalSessions30d,
    completionRate30d,
  });

  const { peakWindow, slumpWindow } = findPeakAndSlumpWindows(buckets);
  const isInPeakWindow = isHourInWindow(currentHour, peakWindow);
  const isInSlumpWindow = isHourInWindow(currentHour, slumpWindow);

  const currentBucket = buckets[currentHour]!;
  const currentHourCompletionRate =
    currentBucket.totalSessions > 0 ? currentBucket.completionRate : null;

  const hasEnoughData = totalSessions30d >= 3;
  const highAbandonmentRisk =
    (recentTotal >= 2 && recent7dAbandonedRate >= 35) ||
    (currentBucket.totalSessions >= 2 && currentBucket.completionRate < 55) ||
    (hasEnoughData && cognitiveCapacityScore < 50);

  let recommendedSessionLength: 25 | 50 = 25;
  if (
    hasEnoughData &&
    !isInSlumpWindow &&
    !highAbandonmentRisk &&
    cognitiveCapacityScore >= 70 &&
    (isInPeakWindow ||
      (currentHourCompletionRate !== null && currentHourCompletionRate >= 75) ||
      (currentHourCompletionRate === null && recent7dCompletionRate >= 80))
  ) {
    recommendedSessionLength = 50;
  }

  let capacityBand: CapacityBand = "CALIBRATING";
  if (totalSessions30d > 0) {
    if (cognitiveCapacityScore >= 78) capacityBand = "PEAK";
    else if (cognitiveCapacityScore >= 55) capacityBand = "STEADY";
    else capacityBand = "RECOVERY";
  }

  let burnoutRisk: BurnoutRisk = "LOW";
  if (highAbandonmentRisk || (hasEnoughData && cognitiveCapacityScore < 48)) {
    burnoutRisk = "HIGH";
  } else if (
    isInSlumpWindow ||
    (hasEnoughData && cognitiveCapacityScore < 68)
  ) {
    burnoutRisk = "MODERATE";
  }

  const actionableInsight = buildActionableInsight({
    hasEnoughData,
    totalSessions30d,
    cognitiveCapacityScore,
    peakWindow,
    slumpWindow,
    isInPeakWindow,
    isInSlumpWindow,
    highAbandonmentRisk,
    recommendedSessionLength,
    currentHour,
    recent7dAbandonedRate,
  });

  return {
    cognitiveCapacityScore,
    capacityBand,
    burnoutRisk,
    hourlyPerformance: buckets,
    peakWindow,
    slumpWindow,
    recommendedSessionLength,
    currentHour,
    isInPeakWindow,
    isInSlumpWindow,
    highAbandonmentRisk,
    currentHourCompletionRate,
    recent7dCompletionRate,
    recent7dAbandonedRate,
    avgFocusDurationMinutes,
    focusStreakDays,
    longestStreak30d,
    activeDaysLast7d,
    weeklyFocusHours,
    totalFocusHours30d,
    weeklyFocusSeries,
    consistencyHeatmap28d,
    totalSessions30d,
    completedSessions30d,
    abandonedSessions30d,
    totalDeepWorkMinutes30d,
    hasEnoughData,
    actionableInsight,
  };
}
