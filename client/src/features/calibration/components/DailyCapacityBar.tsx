import { useEffect, useMemo, useState } from "react";
import { motion } from "framer-motion";
import {
  AlertTriangle,
  ArrowRight,
  CalendarClock,
  Check,
  Gauge,
  Sparkles,
} from "lucide-react";
import {
  calibrationService,
  type AutoDeferResultDTO,
  type DailyCapacityDTO,
} from "../services/calibrationService";
import { extractApiErrorMessage } from "../../../lib/api";
import { useToast } from "../../../context/toastContextValue";
import { Button } from "../../../components/ui/Button";
import { Modal } from "../../../components/ui/Modal";
import { FOCUS_EASE, TACTILE_TAP } from "../../../components/motion/motionTokens";

interface DailyCapacityBarProps {
  refreshKey?: number;
  onDeferred?: () => Promise<void> | void;
  className?: string;
}

const PRIORITY_TEXT: Record<"LOW" | "MEDIUM" | "HIGH", { label: string; className: string }> = {
  HIGH: { label: "High", className: "font-medium text-red-600 dark:text-red-400" },
  MEDIUM: { label: "Medium", className: "font-medium text-amber-600 dark:text-amber-400" },
  LOW: { label: "Low", className: "text-zinc-500 dark:text-zinc-400" },
};

function formatMins(minutes: number): string {
  const safe = Math.max(0, Math.round(minutes));
  return `${safe}m`;
}

function getCapacityTone(utilizationPct: number, isOvercommitted: boolean) {
  if (isOvercommitted || utilizationPct > 100) {
    return {
      barClass: "bg-rose-600 dark:bg-rose-500",
      statusTextClass: "text-rose-700 dark:text-rose-400",
      borderAccentClass: "border-rose-200 dark:border-rose-900/70",
      statusLabel: "Overcommitted",
    };
  }
  if (utilizationPct >= 85) {
    return {
      barClass: "bg-amber-500 dark:bg-amber-400",
      statusTextClass: "text-amber-700 dark:text-amber-400",
      borderAccentClass: "border-zinc-200 dark:border-zinc-800",
      statusLabel: "Near capacity",
    };
  }
  return {
    barClass: "bg-emerald-600 dark:bg-emerald-500",
    statusTextClass: "text-emerald-700 dark:text-emerald-400",
    borderAccentClass: "border-zinc-200 dark:border-zinc-800",
    statusLabel: "On track",
  };
}

interface AutoDeferConfirmBodyProps {
  preview: AutoDeferResultDTO;
  currentCapacity: DailyCapacityDTO;
  onClose: () => void;
  onCommitted: (result: AutoDeferResultDTO) => Promise<void> | void;
}

function AutoDeferConfirmBody({
  preview,
  currentCapacity,
  onClose,
  onCommitted,
}: AutoDeferConfirmBodyProps) {
  const toast = useToast();
  const [selectedIds, setSelectedIds] = useState<string[]>(() =>
    preview.deferredTasks.map((item) => item.taskId),
  );
  const [committing, setCommitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);

  const toggleTask = (taskId: string) => {
    setSelectedIds((prev) =>
      prev.includes(taskId)
        ? prev.filter((id) => id !== taskId)
        : [...prev, taskId],
    );
  };

  const predictedFreedMinutes = useMemo(
    () =>
      preview.deferredTasks.reduce(
        (sum, item) => (selectedSet.has(item.taskId) ? sum + item.calibratedMinutes : sum),
        0,
      ),
    [preview.deferredTasks, selectedSet],
  );

  const predictedPlannedMinutes = Math.max(
    0,
    currentCapacity.plannedTaskMinutes - predictedFreedMinutes,
  );
  const available = currentCapacity.availableForTasksMinutes;
  const predictedUtilizationPct =
    available > 0
      ? Math.round((predictedPlannedMinutes / available) * 100)
      : predictedPlannedMinutes > 0
        ? 100
        : 0;
  const stillOvercommitted = predictedPlannedMinutes > available;

  const handleConfirm = async () => {
    if (selectedIds.length === 0 || committing) return;
    setCommitting(true);
    setSubmitError(null);
    try {
      const result = await calibrationService.commitAutoDefer(selectedIds);
      toast.success(
        `Deferred ${result.deferredCount} ${result.deferredCount === 1 ? "task" : "tasks"}`,
        {
          description: `Freed ${formatMins(result.freedMinutes)} by moving work to ${result.targetDate}.`,
        },
      );
      await onCommitted(result);
    } catch (err) {
      const msg = extractApiErrorMessage(err, "Could not defer selected tasks.");
      setSubmitError(msg);
      toast.error("Auto-defer failed", { description: msg });
    } finally {
      setCommitting(false);
    }
  };

  return (
    <div className="space-y-4" data-testid="auto-defer-modal">
      <div className="rounded-lg border border-zinc-200 bg-zinc-50 px-3.5 py-3 dark:border-zinc-800 dark:bg-zinc-950/60">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="text-zinc-600 dark:text-zinc-400">
            Predicted capacity after deferring{" "}
            <span className="font-mono font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
              {selectedIds.length}
            </span>{" "}
            {selectedIds.length === 1 ? "task" : "tasks"} to{" "}
            <span className="font-mono font-medium tabular-nums text-zinc-900 dark:text-zinc-100">
              {preview.targetDate}
            </span>
          </span>
          <span
            className={`font-mono font-semibold tabular-nums ${
              stillOvercommitted
                ? "text-rose-600 dark:text-rose-400"
                : predictedUtilizationPct >= 85
                  ? "text-amber-600 dark:text-amber-400"
                  : "text-emerald-600 dark:text-emerald-400"
            }`}
          >
            {formatMins(predictedPlannedMinutes)} / {formatMins(available)} (
            {predictedUtilizationPct}%)
          </span>
        </div>
        <div className="mt-2 flex items-center gap-2 text-xs text-zinc-500 dark:text-zinc-400">
          <span className="font-mono tabular-nums">
            {currentCapacity.utilizationPct}% now
          </span>
          <ArrowRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span className="font-mono font-medium tabular-nums text-zinc-800 dark:text-zinc-200">
            {predictedUtilizationPct}% after freeing {formatMins(predictedFreedMinutes)}
          </span>
        </div>
      </div>

      {submitError && (
        <p
          role="alert"
          className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300"
        >
          {submitError}
        </p>
      )}

      {preview.deferredTasks.length === 0 ? (
        <p className="py-4 text-center text-sm text-zinc-500 dark:text-zinc-400">
          No eligible lower-priority tasks are available to defer automatically.
        </p>
      ) : (
        <div className="divide-y divide-zinc-200 overflow-hidden rounded-lg border border-zinc-200 bg-white dark:divide-zinc-800 dark:border-zinc-800 dark:bg-zinc-900">
          {preview.deferredTasks.map((task) => {
            const checked = selectedSet.has(task.taskId);
            const pStyle = PRIORITY_TEXT[task.priority];
            return (
              <label
                key={task.taskId}
                className={`flex cursor-pointer items-start gap-3 px-3.5 py-3 transition-colors hover:bg-zinc-50 dark:hover:bg-zinc-800/40 ${
                  checked ? "" : "opacity-60"
                }`}
              >
                <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center">
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggleTask(task.taskId)}
                    aria-label={`Defer "${task.title}" to tomorrow`}
                    className="h-4 w-4 rounded border-zinc-300 text-teal-700 focus:ring-teal-600 dark:border-zinc-600 dark:bg-zinc-900"
                  />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-start justify-between gap-2">
                    <span className="truncate text-sm font-medium text-zinc-900 dark:text-zinc-100">
                      {task.title}
                    </span>
                    <span className="shrink-0 font-mono text-xs font-medium tabular-nums text-zinc-700 dark:text-zinc-300">
                      {formatMins(task.calibratedMinutes)}
                    </span>
                  </div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-zinc-500 dark:text-zinc-400">
                    <span className={pStyle.className}>{pStyle.label}</span>
                    {task.categoryName && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>{task.categoryName}</span>
                      </>
                    )}
                    <span aria-hidden="true">·</span>
                    <span>{task.reason}</span>
                  </div>
                </div>
              </label>
            );
          })}
        </div>
      )}

      <div className="flex items-center justify-end gap-2 border-t border-zinc-200 pt-3 dark:border-zinc-800">
        <Button variant="ghost" size="sm" onClick={onClose} disabled={committing}>
          Keep today
        </Button>
        <Button
          size="sm"
          loading={committing}
          disabled={selectedIds.length === 0}
          onClick={handleConfirm}
          data-testid="auto-defer-confirm-btn"
        >
          <Check className="h-3.5 w-3.5" aria-hidden="true" />
          Defer {selectedIds.length}{" "}
          {selectedIds.length === 1 ? "task" : "tasks"} to tomorrow
        </Button>
      </div>
    </div>
  );
}

export function DailyCapacityBar({
  refreshKey = 0,
  onDeferred,
  className = "",
}: DailyCapacityBarProps) {
  const toast = useToast();
  const [capacity, setCapacity] = useState<DailyCapacityDTO | null>(null);
  const [loading, setLoading] = useState(true);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [preview, setPreview] = useState<AutoDeferResultDTO | null>(null);

  useEffect(() => {
    let active = true;
    calibrationService
      .getTodayCapacity()
      .then((data) => {
        if (active) setCapacity(data);
      })
      .catch(() => {
        // Non-fatal: keep previous capacity or hide gracefully
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [refreshKey]);

  const handleOpenPreview = async () => {
    setPreviewLoading(true);
    try {
      const result = await calibrationService.previewAutoDefer();
      setPreview(result);
    } catch (err) {
      toast.error("Could not load auto-defer preview", {
        description: extractApiErrorMessage(err),
      });
    } finally {
      setPreviewLoading(false);
    }
  };

  if (loading && !capacity) {
    return (
      <div
        aria-label="Loading daily focus capacity"
        className={`rounded-xl border border-zinc-200 bg-white p-4 sm:px-5 sm:py-4 dark:border-zinc-800 dark:bg-zinc-900 ${className}`}
      >
        <div className="flex items-center justify-between gap-4">
          <div className="h-4 w-44 animate-pulse rounded bg-zinc-200 dark:bg-zinc-800" />
          <div className="h-4 w-32 animate-pulse rounded bg-zinc-200 dark:bg-zinc-800" />
        </div>
        <div className="mt-3 h-2 w-full animate-pulse rounded-full bg-zinc-100 dark:bg-zinc-800" />
        <div className="mt-3 flex flex-wrap gap-4">
          <div className="h-3 w-24 animate-pulse rounded bg-zinc-100 dark:bg-zinc-800" />
          <div className="h-3 w-28 animate-pulse rounded bg-zinc-100 dark:bg-zinc-800" />
          <div className="h-3 w-28 animate-pulse rounded bg-zinc-100 dark:bg-zinc-800" />
        </div>
      </div>
    );
  }

  if (!capacity) return null;

  const tone = getCapacityTone(capacity.utilizationPct, capacity.isOvercommitted);
  const clampedBarPct = Math.min(100, Math.max(0, capacity.utilizationPct));

  return (
    <>
      <section
        aria-label="Daily focus capacity"
        data-testid="daily-capacity-bar"
        className={`rounded-xl border bg-white p-4 sm:px-5 sm:py-4 dark:bg-zinc-900 ${tone.borderAccentClass} ${className}`}
      >
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
            <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              {capacity.isOvercommitted ? (
                <AlertTriangle
                  className="h-4 w-4 text-rose-600 dark:text-rose-400"
                  aria-hidden="true"
                />
              ) : (
                <Gauge
                  className="h-4 w-4 text-zinc-500 dark:text-zinc-400"
                  aria-hidden="true"
                />
              )}
              Planned vs. Available Focus Capacity
            </span>
            <span aria-hidden="true" className="text-zinc-300 dark:text-zinc-700">
              ·
            </span>
            <span className={`text-xs font-medium ${tone.statusTextClass}`}>
              {capacity.isOvercommitted
                ? `Overcommitted by ${formatMins(capacity.overcommitMinutes)}`
                : tone.statusLabel}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <span
              data-testid="capacity-utilization-summary"
              className="font-mono text-sm font-semibold tabular-nums text-zinc-900 dark:text-zinc-100"
            >
              {formatMins(capacity.plannedTaskMinutes)} /{" "}
              {formatMins(capacity.availableForTasksMinutes)}{" "}
              <span className={`text-xs font-medium ${tone.statusTextClass}`}>
                ({capacity.utilizationPct}%)
              </span>
            </span>

            {capacity.isOvercommitted && (
              <motion.div whileTap={TACTILE_TAP}>
                <Button
                  size="sm"
                  variant="danger"
                  loading={previewLoading}
                  onClick={handleOpenPreview}
                  data-testid="auto-defer-trigger-btn"
                >
                  <CalendarClock className="h-3.5 w-3.5" aria-hidden="true" />
                  Auto-Defer Excess
                </Button>
              </motion.div>
            )}
          </div>
        </div>

        {/* Progress Bar */}
        <div
          role="progressbar"
          aria-label="Daily focus capacity utilization"
          aria-valuenow={Math.min(200, capacity.utilizationPct)}
          aria-valuemin={0}
          aria-valuemax={100}
          className="mt-3 h-2 w-full overflow-hidden rounded-full bg-zinc-100 dark:bg-zinc-800"
        >
          <motion.div
            initial={false}
            animate={{ width: `${clampedBarPct}%` }}
            transition={{ duration: 0.35, ease: FOCUS_EASE }}
            className={`h-full rounded-full ${tone.barClass}`}
          />
        </div>

        {/* Compact Breakdown Row */}
        <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-zinc-500 dark:text-zinc-400">
          <span>
            Budget{" "}
            <strong className="font-mono font-medium tabular-nums text-zinc-700 dark:text-zinc-200">
              {formatMins(capacity.dailyBudgetMinutes)}
            </strong>
          </span>
          <span aria-hidden="true">·</span>
          <span>
            Habits Reserved{" "}
            <strong className="font-mono font-medium tabular-nums text-zinc-700 dark:text-zinc-200">
              {formatMins(capacity.habitReservedMinutes)}
            </strong>
          </span>
          {(capacity.calendarBusyMinutes ?? 0) > 0 && (
            <>
              <span aria-hidden="true">·</span>
              <span data-testid="capacity-meetings-minutes">
                Meetings{" "}
                <strong className="font-mono font-medium tabular-nums text-zinc-700 dark:text-zinc-200">
                  {formatMins(capacity.calendarBusyMinutes ?? 0)}
                </strong>
              </span>
            </>
          )}
          <span aria-hidden="true">·</span>
          <span>
            Tasks Planned{" "}
            <strong className="font-mono font-medium tabular-nums text-zinc-700 dark:text-zinc-200">
              {formatMins(capacity.plannedTaskMinutes)}
            </strong>
          </span>
          <span aria-hidden="true">·</span>
          <span>
            Completed Today{" "}
            <strong className="font-mono font-medium tabular-nums text-zinc-700 dark:text-zinc-200">
              {formatMins(capacity.completedTodayMinutes)}
            </strong>
          </span>
          {capacity.calibratedTaskCount > 0 && (
            <>
              <span aria-hidden="true">·</span>
              <span className="inline-flex items-center gap-1 text-teal-700 dark:text-teal-400">
                <Sparkles className="h-3 w-3" aria-hidden="true" />
                Velocity-calibrated ({capacity.calibratedTaskCount}{" "}
                {capacity.calibratedTaskCount === 1 ? "task" : "tasks"})
              </span>
            </>
          )}
        </div>
      </section>

      <Modal
        open={Boolean(preview)}
        onClose={() => setPreview(null)}
        title="Auto-Defer Excess Tasks"
        description="Uncheck any task you want to keep on today's plate before moving the rest to tomorrow."
        maxWidthClass="max-w-lg"
      >
        {preview && (
          <AutoDeferConfirmBody
            preview={preview}
            currentCapacity={capacity}
            onClose={() => setPreview(null)}
            onCommitted={async (result) => {
              setCapacity(result.updatedCapacity);
              setPreview(null);
              await onDeferred?.();
            }}
          />
        )}
      </Modal>
    </>
  );
}
