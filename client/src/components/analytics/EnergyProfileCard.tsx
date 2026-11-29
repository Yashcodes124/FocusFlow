import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { AnimatePresence, motion } from "framer-motion";
import {
  Activity,
  ArrowRight,
  FileText,
  RefreshCw,
  Timer,
} from "lucide-react";
import {
  analyticsService,
  type CapacityBand,
  type DailyBriefingResponse,
  type EnergyProfile,
  type HourlyPerformanceBucket,
} from "../../features/analytics/services/analyticsService";
import { extractApiErrorMessage } from "../../lib/api";
import { useToast } from "../../context/toastContextValue";
import { Button } from "../ui/Button";
import { ErrorBanner } from "../ui/States";
import { AnimatedNumber } from "../motion/MotionPrimitives";
import { FOCUS_EASE } from "../motion/motionTokens";

interface EnergyProfileCardProps {
  profile: EnergyProfile | null;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
}

const BAND_META: Record<
  CapacityBand,
  { label: string; textClass: string }
> = {
  PEAK: {
    label: "Peak readiness",
    textClass: "text-emerald-700 dark:text-emerald-400",
  },
  STEADY: {
    label: "Steady pace",
    textClass: "text-teal-800 dark:text-teal-400",
  },
  RECOVERY: {
    label: "Recovery advised",
    textClass: "text-amber-700 dark:text-amber-400",
  },
  CALIBRATING: {
    label: "Calibrating",
    textClass: "text-zinc-500 dark:text-zinc-400",
  },
};

function isHourInRange(
  hour: number,
  window: { startHour: number; endHour: number } | null,
): boolean {
  if (!window) return false;
  if (window.startHour < window.endHour) {
    return hour >= window.startHour && hour < window.endHour;
  }
  return hour >= window.startHour || hour < window.endHour;
}

function formatHourShort(hour: number): string {
  return `${String(hour).padStart(2, "0")}:00`;
}

export function EnergyProfileCard({
  profile,
  loading,
  error,
  onRetry,
}: EnergyProfileCardProps) {
  const navigate = useNavigate();
  const toast = useToast();
  const [selectedHour, setSelectedHour] = useState<number | null>(null);
  const [briefing, setBriefing] = useState<DailyBriefingResponse | null>(null);
  const [briefingLoading, setBriefingLoading] = useState(false);
  const [briefingError, setBriefingError] = useState<string | null>(null);

  const activeBucket: HourlyPerformanceBucket | null = useMemo(() => {
    if (!profile) return null;
    if (selectedHour !== null) {
      return profile.hourlyPerformance[selectedHour] ?? null;
    }
    const current = profile.hourlyPerformance[profile.currentHour];
    if (current && current.totalSessions > 0) return current;
    if (profile.peakWindow) {
      return profile.hourlyPerformance[profile.peakWindow.startHour] ?? null;
    }
    return current ?? null;
  }, [profile, selectedHour]);

  const maxDeepWorkMinutes = useMemo(() => {
    if (!profile) return 60;
    return Math.max(
      25,
      ...profile.hourlyPerformance.map((b) => b.deepWorkMinutes),
    );
  }, [profile]);

  // Compute smooth SVG polyline/area path across the 24 hourly buckets
  const areaMetrics = useMemo(() => {
    if (!profile) return { linePath: "", areaPath: "" };
    const width = 480;
    const height = 88;
    const step = width / 24;
    const points = profile.hourlyPerformance.map((bucket, idx) => {
      const x = idx * step + step / 2;
      const pct =
        bucket.totalSessions > 0
          ? Math.max(8, bucket.completionRate)
          : 0;
      const y = height - (pct / 100) * (height - 10) - 4;
      return { x, y };
    });

    const linePath = points
      .map((pt, idx) => `${idx === 0 ? "M" : "L"}${pt.x.toFixed(1)},${pt.y.toFixed(1)}`)
      .join(" ");
    const areaPath = `${linePath} L${(width - step / 2).toFixed(1)},${height} L${(step / 2).toFixed(1)},${height} Z`;
    return { linePath, areaPath };
  }, [profile]);

  const handleGenerateBriefing = async () => {
    setBriefingError(null);
    setBriefingLoading(true);
    const isRefresh = Boolean(briefing);
    try {
      const res = await analyticsService.generateDailyBriefing();
      setBriefing(res);
      toast.info(isRefresh ? "Daily briefing refreshed" : "Daily briefing ready", {
        description: `Recommended preset: ${res.recommendedSessionLength}m`,
      });
    } catch (err) {
      const msg = extractApiErrorMessage(err, "Could not generate daily briefing.");
      setBriefingError(msg);
      toast.error("Briefing unavailable", { description: msg });
    } finally {
      setBriefingLoading(false);
    }
  };

  if (loading) {
    return (
      <section
        aria-label="Cognitive capacity and energy curve"
        className="rounded-xl border border-zinc-200 bg-white p-5 sm:p-6 dark:border-zinc-800 dark:bg-zinc-900"
      >
        <div className="flex items-start justify-between gap-4">
          <div className="space-y-2">
            <div className="h-4 w-56 animate-pulse rounded bg-zinc-200 dark:bg-zinc-800" />
            <div className="h-3 w-72 animate-pulse rounded bg-zinc-100 dark:bg-zinc-800/70" />
          </div>
          <div className="h-10 w-20 animate-pulse rounded bg-zinc-200 dark:bg-zinc-800" />
        </div>
        <div className="mt-6 h-28 w-full animate-pulse rounded-lg bg-zinc-100 dark:bg-zinc-800/70" />
      </section>
    );
  }

  if (error) {
    return <ErrorBanner message={error} onRetry={onRetry} />;
  }

  if (!profile) {
    return null;
  }

  const bandMeta = BAND_META[profile.capacityBand];
  const isEmpty = profile.totalSessions30d === 0;

  return (
    <section
      aria-labelledby="energy-engine-heading"
      data-testid="energy-profile-card"
      className="rounded-xl border border-zinc-200 bg-white p-5 sm:p-6 dark:border-zinc-800 dark:bg-zinc-900"
    >
      {/* Top Header & Capacity Score */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <Activity
              className="h-4 w-4 shrink-0 text-teal-700 dark:text-teal-400"
              aria-hidden="true"
            />
            <h2
              id="energy-engine-heading"
              className="text-base font-semibold tracking-tight text-zinc-900 dark:text-zinc-100"
            >
              Cognitive capacity &amp; energy curve
            </h2>
          </div>
          <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
            Last 30 days ·{" "}
            <span className="font-mono tabular-nums">
              {profile.completedSessions30d}
            </span>{" "}
            completed,{" "}
            <span className="font-mono tabular-nums">
              {profile.abandonedSessions30d}
            </span>{" "}
            cancelled ·{" "}
            <span className="font-mono tabular-nums">
              {profile.focusStreakDays}d
            </span>{" "}
            focus streak
          </p>
        </div>

        <div className="flex items-baseline gap-2.5 sm:text-right">
          <div>
            <p className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
              Capacity score
            </p>
            <div className="mt-0.5 flex items-baseline gap-1 sm:justify-end">
              <span
                data-testid="cognitive-capacity-score"
                className="font-mono text-3xl font-semibold tracking-tight tabular-nums text-zinc-900 dark:text-zinc-100"
              >
                <AnimatedNumber value={profile.cognitiveCapacityScore} />
              </span>
              <span className="font-mono text-xs tabular-nums text-zinc-400">
                /100
              </span>
            </div>
            <p className={`text-xs font-medium ${bandMeta.textClass}`}>
              {bandMeta.label}
              {profile.burnoutRisk === "HIGH" ? " · Burnout risk" : ""}
            </p>
          </div>
        </div>
      </div>

      {/* Key Metrics Strip (Hairline Divided, Zero Nested Cards) */}
      <div className="mt-5 grid grid-cols-1 gap-4 border-y border-zinc-200/80 py-4 sm:grid-cols-3 sm:gap-0 sm:divide-x sm:divide-zinc-200/80 dark:border-zinc-800 dark:sm:divide-zinc-800">
        <div className="sm:pr-5">
          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            Peak window
          </p>
          <p
            data-testid="energy-peak-window"
            className="mt-1 font-mono text-sm font-semibold tabular-nums text-zinc-900 dark:text-zinc-100"
          >
            {profile.peakWindow ? profile.peakWindow.label : "Calibrating"}
          </p>
          <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
            {profile.peakWindow
              ? `${profile.peakWindow.completionRate}% completion · ${profile.peakWindow.deepWorkMinutes}m deep work`
              : "Log sessions to map your peak"}
          </p>
        </div>

        <div className="sm:px-5">
          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            Slump window
          </p>
          <p
            data-testid="energy-slump-window"
            className="mt-1 font-mono text-sm font-semibold tabular-nums text-zinc-900 dark:text-zinc-100"
          >
            {profile.slumpWindow ? profile.slumpWindow.label : "None detected"}
          </p>
          <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
            {profile.slumpWindow
              ? `${profile.slumpWindow.completionRate}% completion · ${profile.slumpWindow.sessions} session${profile.slumpWindow.sessions === 1 ? "" : "s"}`
              : "Consistent completion across hours"}
          </p>
        </div>

        <div className="flex items-start justify-between gap-2 sm:pl-5">
          <div>
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              Recommended preset
            </p>
            <p
              data-testid="energy-recommended-preset"
              className="mt-1 font-mono text-sm font-semibold tabular-nums text-zinc-900 dark:text-zinc-100"
            >
              {profile.recommendedSessionLength}m{" "}
              <span className="font-sans font-normal text-zinc-500 dark:text-zinc-400">
                {profile.recommendedSessionLength === 50
                  ? "deep work"
                  : "micro-sprint"}
              </span>
            </p>
            <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
              7d rate:{" "}
              <span className="font-mono tabular-nums">
                {profile.recent7dCompletionRate}%
              </span>{" "}
              · Avg{" "}
              <span className="font-mono tabular-nums">
                {profile.avgFocusDurationMinutes}m
              </span>
            </p>
          </div>
          <button
            type="button"
            onClick={() =>
              navigate(`/focus?preset=${profile.recommendedSessionLength}`)
            }
            aria-label={`Apply ${profile.recommendedSessionLength} minute preset in Focus mode`}
            className="inline-flex min-h-[32px] shrink-0 items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-medium text-teal-700 transition-colors hover:bg-teal-50 whitespace-nowrap dark:text-teal-400 dark:hover:bg-teal-950/50"
          >
            <span>Apply</span>
            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Interactive 24-Hour Energy Curve Visualization */}
      {isEmpty ? (
        <div className="mt-5 flex flex-col items-start justify-between gap-4 rounded-lg border border-dashed border-zinc-200 bg-zinc-50/70 p-4 sm:flex-row sm:items-center dark:border-zinc-800 dark:bg-zinc-950/40">
          <div>
            <p className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
              No focus history recorded yet
            </p>
            <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
              {profile.actionableInsight}
            </p>
          </div>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => navigate("/focus")}
          >
            <Timer className="h-3.5 w-3.5" aria-hidden="true" />
            Start first session
          </Button>
        </div>
      ) : (
        <div className="mt-5 space-y-3">
          {/* Interactive Hover Readout */}
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-medium text-zinc-700 dark:text-zinc-300">
              24-hour completion &amp; focus curve
            </span>
            {activeBucket && (
              <span
                data-testid="energy-hour-readout"
                className="font-mono tabular-nums text-zinc-500 dark:text-zinc-400"
              >
                {formatHourShort(activeBucket.hour)}–
                {formatHourShort((activeBucket.hour + 1) % 24)} ·{" "}
                {activeBucket.totalSessions > 0 ? (
                  <>
                    <strong className="font-semibold text-zinc-900 dark:text-zinc-100">
                      {activeBucket.completionRate}%
                    </strong>{" "}
                    ({activeBucket.completedSessions}/{activeBucket.totalSessions}) ·{" "}
                    {activeBucket.deepWorkMinutes}m
                  </>
                ) : (
                  "No sessions logged"
                )}
              </span>
            )}
          </div>

          {/* 24-Bucket Bar + Subtle Area Curve Chart */}
          <div className="relative pt-1">
            {/* Subtle SVG Area Curve Backdrop */}
            <svg
              viewBox="0 0 480 88"
              preserveAspectRatio="none"
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-0 top-1 h-24 w-full"
            >
              <defs>
                <linearGradient id="energyAreaFill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#0F766E" stopOpacity="0.14" />
                  <stop offset="100%" stopColor="#0F766E" stopOpacity="0.0" />
                </linearGradient>
              </defs>
              {areaMetrics.areaPath && (
                <path d={areaMetrics.areaPath} fill="url(#energyAreaFill)" />
              )}
              {areaMetrics.linePath && (
                <path
                  d={areaMetrics.linePath}
                  fill="none"
                  stroke="#0F766E"
                  strokeOpacity="0.38"
                  strokeWidth="1.25"
                />
              )}
            </svg>

            <div
              role="group"
              aria-label="Hourly focus completion rate across 24 hours"
              className="relative grid h-24 grid-cols-24 items-end gap-1"
            >
              {profile.hourlyPerformance.map((bucket) => {
                const isPeak = isHourInRange(bucket.hour, profile.peakWindow);
                const isSlump = isHourInRange(bucket.hour, profile.slumpWindow);
                const isNow = bucket.hour === profile.currentHour;
                const isSelected = activeBucket?.hour === bucket.hour;

                // Height reflects completion rate when active, scaled slightly by deep work so 0% abandoned sessions still render a short indicator bar
                const barHeightPct =
                  bucket.totalSessions === 0
                    ? 5
                    : Math.max(
                        16,
                        Math.round(
                          bucket.completionRate * 0.82 +
                            (bucket.deepWorkMinutes / maxDeepWorkMinutes) * 18,
                        ),
                      );

                let barColor = "bg-zinc-200/80 dark:bg-zinc-800";
                if (bucket.totalSessions > 0) {
                  if (isPeak) {
                    barColor = "bg-teal-700 dark:bg-teal-600";
                  } else if (isSlump) {
                    barColor = "bg-amber-500/85 dark:bg-amber-500/80";
                  } else {
                    barColor = "bg-zinc-400/80 dark:bg-zinc-500";
                  }
                }

                return (
                  <button
                    key={bucket.hour}
                    type="button"
                    data-testid={`energy-bar-${bucket.hour}`}
                    onMouseEnter={() => setSelectedHour(bucket.hour)}
                    onFocus={() => setSelectedHour(bucket.hour)}
                    onClick={() => setSelectedHour(bucket.hour)}
                    aria-label={`${formatHourShort(bucket.hour)}: ${
                      bucket.totalSessions > 0
                        ? `${bucket.completionRate}% completion, ${bucket.deepWorkMinutes} minutes deep work`
                        : "no sessions"
                    }`}
                    className="group relative flex h-full flex-col justify-end rounded-xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-teal-600"
                  >
                    <motion.span
                      initial={{ scaleY: 0 }}
                      animate={{ scaleY: 1 }}
                      transition={{
                        duration: 0.4,
                        delay: bucket.hour * 0.012,
                        ease: FOCUS_EASE,
                      }}
                      style={{
                        height: `${Math.min(100, barHeightPct)}%`,
                        transformOrigin: "bottom",
                      }}
                      className={`block w-full rounded-t-[3px] transition-opacity ${barColor} ${
                        isSelected
                          ? "opacity-100 ring-1 ring-zinc-900/20 dark:ring-white/30"
                          : "opacity-85 group-hover:opacity-100"
                      }`}
                    />
                    {isNow && (
                      <span
                        aria-hidden="true"
                        className="absolute -bottom-1.5 left-1/2 h-1 w-1 -translate-x-1/2 rounded-full bg-zinc-900 dark:bg-zinc-100"
                      />
                    )}
                  </button>
                );
              })}
            </div>

            {/* Clean X-Axis Hour Labels */}
            <div className="mt-2.5 flex items-center justify-between font-mono text-[10px] tabular-nums text-zinc-400 dark:text-zinc-500">
              <span>00:00</span>
              <span>06:00</span>
              <span>12:00</span>
              <span>18:00</span>
              <span>23:00</span>
            </div>
          </div>

          {/* Unboxed Quiet Legend */}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-zinc-500 dark:text-zinc-400">
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-xs bg-teal-700" aria-hidden="true" />
              Peak window
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-xs bg-amber-500" aria-hidden="true" />
              Slump window
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-xs bg-zinc-400" aria-hidden="true" />
              Other active hours
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-1.5 w-1.5 rounded-full bg-zinc-900 dark:bg-zinc-100" aria-hidden="true" />
              Current hour ({formatHourShort(profile.currentHour)})
            </span>
          </div>
        </div>
      )}

      {/* Actionable Insight & Optional Daily Briefing */}
      <div className="mt-5 flex flex-col gap-3 border-t border-zinc-200/80 pt-4 sm:flex-row sm:items-start sm:justify-between dark:border-zinc-800">
        <p className="text-xs leading-5 text-zinc-600 dark:text-zinc-300">
          {profile.actionableInsight}
        </p>

        <Button
          variant="secondary"
          size="sm"
          loading={briefingLoading}
          onClick={handleGenerateBriefing}
          data-testid="daily-briefing-btn"
          className="shrink-0 self-start"
        >
          {briefing ? (
            <>
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              Refresh briefing
            </>
          ) : (
            <>
              <FileText className="h-3.5 w-3.5" aria-hidden="true" />
              Daily briefing
            </>
          )}
        </Button>
      </div>

      {briefingError && (
        <p
          role="alert"
          className="mt-2 text-xs font-medium text-red-600 dark:text-red-400"
        >
          {briefingError}
        </p>
      )}

      <AnimatePresence initial={false}>
        {briefing && (
          <motion.div
            key={briefing.generatedAt}
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={{ duration: 0.25, ease: FOCUS_EASE }}
            data-testid="daily-briefing-panel"
            className="mt-3 rounded-lg border border-zinc-200 bg-zinc-50/80 px-4 py-3 text-xs leading-5 text-zinc-700 dark:border-zinc-800 dark:bg-zinc-950/60 dark:text-zinc-300"
          >
            <p className="font-medium text-zinc-900 dark:text-zinc-100">
              Daily energy briefing
            </p>
            <p className="mt-1">{briefing.briefing}</p>
          </motion.div>
        )}
      </AnimatePresence>
    </section>
  );
}
