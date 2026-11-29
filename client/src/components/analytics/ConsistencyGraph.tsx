import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { motion } from "framer-motion";
import { Flame, Timer, TrendingUp } from "lucide-react";
import {
  analyticsService,
  type ConsistencyDayCell,
  type DailyFocusPoint,
  type EnergyProfile,
} from "../../features/analytics/services/analyticsService";
import { extractApiErrorMessage } from "../../lib/api";
import { Button } from "../ui/Button";
import { ErrorBanner } from "../ui/States";
import { AnimatedNumber } from "../motion/MotionPrimitives";
import { FOCUS_EASE } from "../motion/motionTokens";

export interface ConsistencyGraphProps {
  profile?: EnergyProfile | null;
  loading?: boolean;
  error?: string | null;
  onRetry?: () => void;
}

const INTENSITY_CLASSES: Record<0 | 1 | 2 | 3 | 4, string> = {
  0: "bg-zinc-100 border-zinc-200/80 dark:bg-zinc-800/70 dark:border-zinc-700/60",
  1: "bg-teal-100/90 border-teal-200/80 dark:bg-teal-950/90 dark:border-teal-900",
  2: "bg-teal-600/35 border-teal-600/40 dark:bg-teal-900 dark:border-teal-800",
  3: "bg-teal-700/70 border-teal-700/75 dark:bg-teal-700 dark:border-teal-600",
  4: "bg-teal-800 border-teal-900 dark:bg-teal-400 dark:border-teal-300",
};

function formatDateReadable(dateKey: string): string {
  try {
    return new Intl.DateTimeFormat(undefined, {
      weekday: "short",
      month: "short",
      day: "numeric",
      timeZone: "UTC",
    }).format(new Date(`${dateKey}T12:00:00.000Z`));
  } catch {
    return dateKey;
  }
}

function formatMinutesCompact(minutes: number): string {
  if (minutes <= 0) return "0m";
  if (minutes < 60) return `${minutes}m`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m > 0 ? `${h}h ${m}m` : `${h}h`;
}

export function ConsistencyGraph({
  profile: externalProfile,
  loading: externalLoading,
  error: externalError,
  onRetry: externalRetry,
}: ConsistencyGraphProps) {
  const navigate = useNavigate();
  const isControlled = externalProfile !== undefined || externalLoading !== undefined;

  const [fetchedProfile, setFetchedProfile] = useState<EnergyProfile | null>(null);
  const [fetchedLoading, setFetchedLoading] = useState(!isControlled);
  const [fetchedError, setFetchedError] = useState<string | null>(null);
  const [refreshTick, setRefreshTick] = useState(0);

  const [selectedDayDate, setSelectedDayDate] = useState<string | null>(null);
  const [selectedHeatDate, setSelectedHeatDate] = useState<string | null>(null);

  const triggerStandaloneRetry = useCallback(() => {
    setFetchedLoading(true);
    setFetchedError(null);
    setRefreshTick((prev) => prev + 1);
  }, []);

  useEffect(() => {
    if (isControlled) return;
    let cancelled = false;
    analyticsService
      .getEnergyProfile()
      .then((data) => {
        if (!cancelled) {
          setFetchedProfile(data);
          setFetchedError(null);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setFetchedError(
            extractApiErrorMessage(err, "Could not load focus consistency."),
          );
        }
      })
      .finally(() => {
        if (!cancelled) setFetchedLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [isControlled, refreshTick]);

  const profile = isControlled ? externalProfile ?? null : fetchedProfile;
  const loading = isControlled ? Boolean(externalLoading) : fetchedLoading;
  const error = isControlled ? externalError ?? null : fetchedError;
  const handleRetry = externalRetry ?? triggerStandaloneRetry;

  const weeklySeries: DailyFocusPoint[] = useMemo(
    () => profile?.weeklyFocusSeries ?? [],
    [profile],
  );

  const heatmapCells: ConsistencyDayCell[] = useMemo(
    () => profile?.consistencyHeatmap28d ?? [],
    [profile],
  );

  const activeDay: DailyFocusPoint | null = useMemo(() => {
    if (weeklySeries.length === 0) return null;
    if (selectedDayDate) {
      const match = weeklySeries.find((d) => d.date === selectedDayDate);
      if (match) return match;
    }
    return weeklySeries[weeklySeries.length - 1] ?? null;
  }, [weeklySeries, selectedDayDate]);

  const activeHeatCell: ConsistencyDayCell | null = useMemo(() => {
    if (heatmapCells.length === 0) return null;
    if (selectedHeatDate) {
      const match = heatmapCells.find((c) => c.date === selectedHeatDate);
      if (match) return match;
    }
    return heatmapCells[heatmapCells.length - 1] ?? null;
  }, [heatmapCells, selectedHeatDate]);

  const maxDailyMinutes = useMemo(
    () => Math.max(60, ...weeklySeries.map((d) => d.focusMinutes)),
    [weeklySeries],
  );

  // Smooth SVG momentum trend line across the 7 days (aligned to the h-20 bar region)
  const trendGeometry = useMemo(() => {
    if (weeklySeries.length === 0) return { linePath: "", areaPath: "" };
    const width = 420;
    const height = 80;
    const step = width / weeklySeries.length;
    const pts = weeklySeries.map((day, idx) => {
      const x = idx * step + step / 2;
      const ratio = day.focusMinutes / maxDailyMinutes;
      const y = height - Math.max(0.05, ratio) * (height - 10) - 4;
      return { x, y };
    });

    const linePath = pts
      .map((pt, idx) => {
        if (idx === 0) return `M${pt.x.toFixed(1)},${pt.y.toFixed(1)}`;
        const prev = pts[idx - 1]!;
        const cx = ((prev.x + pt.x) / 2).toFixed(1);
        return `C${cx},${prev.y.toFixed(1)} ${cx},${pt.y.toFixed(1)} ${pt.x.toFixed(1)},${pt.y.toFixed(1)}`;
      })
      .join(" ");

    const lastPt = pts[pts.length - 1]!;
    const firstPt = pts[0]!;
    const areaPath = `${linePath} L${lastPt.x.toFixed(1)},${height} L${firstPt.x.toFixed(1)},${height} Z`;
    return { linePath, areaPath };
  }, [weeklySeries, maxDailyMinutes]);

  if (loading) {
    return (
      <section
        aria-label="Weekly focus consistency"
        className="rounded-xl border border-zinc-200 bg-white p-5 sm:p-6 dark:border-zinc-800 dark:bg-zinc-900"
      >
        <div className="flex items-start justify-between gap-4">
          <div className="space-y-2">
            <div className="h-4 w-48 animate-pulse rounded bg-zinc-200 dark:bg-zinc-800" />
            <div className="h-3 w-64 animate-pulse rounded bg-zinc-100 dark:bg-zinc-800/70" />
          </div>
          <div className="h-10 w-24 animate-pulse rounded bg-zinc-200 dark:bg-zinc-800" />
        </div>
        <div className="mt-6 h-32 w-full animate-pulse rounded-lg bg-zinc-100 dark:bg-zinc-800/70" />
      </section>
    );
  }

  if (error) {
    return <ErrorBanner message={error} onRetry={handleRetry} />;
  }

  if (!profile) {
    return null;
  }

  const weeklyHours = profile.weeklyFocusHours ?? 0;
  const totalHours30d =
    profile.totalFocusHours30d ??
    Number(((profile.totalDeepWorkMinutes30d ?? 0) / 60).toFixed(1));
  const streakDays = profile.focusStreakDays ?? 0;
  const longestStreak = profile.longestStreak30d ?? streakDays;
  const activeDays7d = profile.activeDaysLast7d ?? 0;
  const isEmpty = profile.totalSessions30d === 0;

  return (
    <section
      aria-labelledby="consistency-graph-heading"
      data-testid="consistency-graph"
      className="rounded-xl border border-zinc-200 bg-white p-5 sm:p-6 dark:border-zinc-800 dark:bg-zinc-900"
    >
      {/* Header Row */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <TrendingUp
              className="h-4 w-4 shrink-0 text-teal-700 dark:text-teal-400"
              aria-hidden="true"
            />
            <h2
              id="consistency-graph-heading"
              className="text-base font-semibold tracking-tight text-zinc-900 dark:text-zinc-100"
            >
              Focus consistency
            </h2>
          </div>
          <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
            Weekly focus momentum &amp; 28-day streak cadence
          </p>
        </div>

        <div className="flex items-baseline gap-5 sm:text-right">
          <div>
            <p className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
              Total focus (30d)
            </p>
            <p
              data-testid="consistency-total-hours"
              className="mt-0.5 font-mono text-2xl font-semibold tracking-tight tabular-nums text-zinc-900 dark:text-zinc-100"
            >
              <AnimatedNumber
                value={totalHours30d}
                format={(v) => `${v.toFixed(1)}h`}
              />
            </p>
          </div>
          <div className="border-l border-zinc-200 pl-5 dark:border-zinc-800">
            <p className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
              Active streak
            </p>
            <p
              data-testid="consistency-streak-days"
              className="mt-0.5 inline-flex items-center gap-1.5 font-mono text-2xl font-semibold tracking-tight tabular-nums text-zinc-900 dark:text-zinc-100"
            >
              <Flame
                className={`h-4 w-4 shrink-0 ${
                  streakDays > 0
                    ? "text-amber-600 dark:text-amber-400"
                    : "text-zinc-300 dark:text-zinc-600"
                }`}
                aria-hidden="true"
              />
              <span>
                <AnimatedNumber value={streakDays} />d
              </span>
            </p>
          </div>
        </div>
      </div>

      {/* Hairline-Divided Key Metrics Strip */}
      <div className="mt-5 grid grid-cols-1 gap-4 border-y border-zinc-200/80 py-3.5 sm:grid-cols-3 sm:gap-0 sm:divide-x sm:divide-zinc-200/80 dark:border-zinc-800 dark:sm:divide-zinc-800">
        <div className="sm:pr-5">
          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            This week
          </p>
          <p
            data-testid="consistency-weekly-hours"
            className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-zinc-900 dark:text-zinc-100"
          >
            {weeklyHours.toFixed(1)} hrs
          </p>
          <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
            <span className="font-mono tabular-nums">{activeDays7d}/7</span>{" "}
            active days
          </p>
        </div>

        <div className="sm:px-5">
          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            Consecutive active days
          </p>
          <p className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
            {streakDays} {streakDays === 1 ? "day" : "days"}
          </p>
          <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
            Best in 30d:{" "}
            <span className="font-mono tabular-nums">{longestStreak}d</span>
          </p>
        </div>

        <div className="sm:pl-5">
          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            Session completion (7d)
          </p>
          <p className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
            {profile.recent7dCompletionRate}%
          </p>
          <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
            Avg block{" "}
            <span className="font-mono tabular-nums">
              {profile.avgFocusDurationMinutes}m
            </span>
          </p>
        </div>
      </div>

      {isEmpty ? (
        <div className="mt-5 flex flex-col items-start justify-between gap-4 rounded-lg border border-dashed border-zinc-200 bg-zinc-50/70 p-4 sm:flex-row sm:items-center dark:border-zinc-800 dark:bg-zinc-950/50">
          <div>
            <p className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
              Start your focus streak today
            </p>
            <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
              Complete a focus block to illuminate your 7-day momentum curve and
              28-day consistency map.
            </p>
          </div>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => navigate("/focus")}
          >
            <Timer className="h-3.5 w-3.5" aria-hidden="true" />
            Start focus session
          </Button>
        </div>
      ) : (
        <div className="mt-5 grid grid-cols-1 gap-6 lg:grid-cols-12">
          {/* 7-Day Focus Momentum Bar + Spline Area Chart */}
          <div className="space-y-3 lg:col-span-7">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-medium text-zinc-700 dark:text-zinc-300">
                7-day focus momentum
              </span>
              {activeDay && (
                <span
                  data-testid="consistency-day-readout"
                  className="font-mono tabular-nums text-zinc-500 dark:text-zinc-400"
                >
                  {formatDateReadable(activeDay.date)} ·{" "}
                  <strong className="font-semibold text-zinc-900 dark:text-zinc-100">
                    {formatMinutesCompact(activeDay.focusMinutes)}
                  </strong>{" "}
                  ({activeDay.completedSessions}{" "}
                  {activeDay.completedSessions === 1 ? "session" : "sessions"})
                </span>
              )}
            </div>

            <div className="relative pt-1">
              {/* Smooth Pine-Teal Trend Curve Overlay aligned strictly to the h-20 bar band */}
              <svg
                viewBox="0 0 420 80"
                preserveAspectRatio="none"
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-0 top-[26px] h-20 w-full"
              >
                <defs>
                  <linearGradient
                    id="consistencyTrendFill"
                    x1="0"
                    y1="0"
                    x2="0"
                    y2="1"
                  >
                    <stop offset="0%" stopColor="#0F766E" stopOpacity="0.14" />
                    <stop offset="100%" stopColor="#0F766E" stopOpacity="0.0" />
                  </linearGradient>
                </defs>
                {trendGeometry.areaPath && (
                  <path
                    d={trendGeometry.areaPath}
                    fill="url(#consistencyTrendFill)"
                  />
                )}
                {trendGeometry.linePath && (
                  <path
                    d={trendGeometry.linePath}
                    fill="none"
                    stroke="#0F766E"
                    strokeOpacity="0.5"
                    strokeWidth="1.5"
                  />
                )}
              </svg>

              <div
                role="group"
                aria-label="Daily focus minutes over the last 7 days"
                className="relative grid grid-cols-7 items-end gap-2"
              >
                {weeklySeries.map((day, idx) => {
                  const pct =
                    day.focusMinutes > 0
                      ? Math.max(
                          12,
                          Math.round((day.focusMinutes / maxDailyMinutes) * 100),
                        )
                      : 5;
                  const isSelected = activeDay?.date === day.date;
                  const isToday = idx === weeklySeries.length - 1;

                  return (
                    <button
                      key={day.date}
                      type="button"
                      data-testid={`consistency-bar-${day.date}`}
                      onMouseEnter={() => setSelectedDayDate(day.date)}
                      onFocus={() => setSelectedDayDate(day.date)}
                      onClick={() => setSelectedDayDate(day.date)}
                      aria-label={`${formatDateReadable(day.date)}: ${day.focusMinutes} minutes across ${day.completedSessions} sessions`}
                      className="group flex h-full cursor-pointer flex-col items-center justify-end gap-1.5 rounded-md focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-teal-600"
                    >
                      <span className="font-mono text-[10px] tabular-nums text-zinc-400 transition-colors group-hover:text-zinc-700 dark:text-zinc-500 dark:group-hover:text-zinc-200">
                        {day.focusMinutes > 0
                          ? formatMinutesCompact(day.focusMinutes)
                          : "—"}
                      </span>
                      <div className="flex h-20 w-full items-end rounded-md bg-zinc-100/80 p-1 dark:bg-zinc-800/60">
                        <motion.span
                          initial={{ scaleY: 0 }}
                          animate={{ scaleY: 1 }}
                          transition={{
                            duration: 0.38,
                            delay: idx * 0.035,
                            ease: FOCUS_EASE,
                          }}
                          style={{
                            height: `${Math.min(100, pct)}%`,
                            transformOrigin: "bottom",
                          }}
                          className={`block w-full rounded-[4px] transition-opacity ${
                            day.focusMinutes > 0
                              ? isToday
                                ? "bg-teal-700 dark:bg-teal-400"
                                : "bg-teal-600/85 dark:bg-teal-500/85"
                              : "bg-zinc-200 dark:bg-zinc-700/80"
                          } ${
                            isSelected
                              ? "opacity-100 ring-1 ring-zinc-900/25 dark:ring-white/30"
                              : "opacity-85 group-hover:opacity-100"
                          }`}
                        />
                      </div>
                      <span
                        className={`text-[11px] font-medium ${
                          isToday
                            ? "text-zinc-900 dark:text-zinc-100"
                            : "text-zinc-500 dark:text-zinc-400"
                        }`}
                      >
                        {day.dayLabel}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* 28-Day (4-Week) Consistency Matrix Heatmap */}
          <div className="space-y-3 border-t border-zinc-200/80 pt-5 lg:col-span-5 lg:border-l lg:border-t-0 lg:pl-6 lg:pt-0 dark:border-zinc-800">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-medium text-zinc-700 dark:text-zinc-300">
                28-day consistency map
              </span>
              {activeHeatCell && (
                <span
                  data-testid="consistency-heatmap-readout"
                  className="font-mono text-[11px] tabular-nums text-zinc-500 dark:text-zinc-400"
                >
                  {formatDateReadable(activeHeatCell.date)} ·{" "}
                  <strong className="font-semibold text-zinc-900 dark:text-zinc-100">
                    {formatMinutesCompact(activeHeatCell.focusMinutes)}
                  </strong>
                </span>
              )}
            </div>

            <div
              role="grid"
              aria-label="28-day focus consistency matrix"
              className="grid grid-cols-7 gap-1.5"
            >
              {heatmapCells.map((cell) => {
                const isSelected = activeHeatCell?.date === cell.date;
                return (
                  <button
                    key={cell.date}
                    type="button"
                    data-testid={`consistency-cell-${cell.date}`}
                    onMouseEnter={() => setSelectedHeatDate(cell.date)}
                    onFocus={() => setSelectedHeatDate(cell.date)}
                    onClick={() => setSelectedHeatDate(cell.date)}
                    aria-label={`${formatDateReadable(cell.date)}: ${cell.focusMinutes} minutes (${cell.completedSessions} sessions)`}
                    className={`aspect-square w-full cursor-pointer rounded-[5px] border transition-transform hover:scale-105 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 ${
                      INTENSITY_CLASSES[cell.intensity]
                    } ${
                      isSelected
                        ? "ring-1 ring-zinc-900/50 dark:ring-white/60"
                        : ""
                    }`}
                  />
                );
              })}
            </div>

            <div className="flex items-center justify-between pt-1 text-[11px] text-zinc-500 dark:text-zinc-400">
              <span>4 weeks ago</span>
              <span className="inline-flex items-center gap-1">
                <span>Less</span>
                {([0, 1, 2, 3, 4] as const).map((level) => (
                  <span
                    key={level}
                    aria-hidden="true"
                    className={`h-2.5 w-2.5 rounded-[3px] border ${INTENSITY_CLASSES[level]}`}
                  />
                ))}
                <span>More</span>
              </span>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
