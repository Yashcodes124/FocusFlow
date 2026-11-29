import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  AlertTriangle,
  Archive,
  ArrowLeft,
  ArrowRight,
  Calendar,
  Check,
  Clock,
  Lock,
  Sparkles,
  Sunrise,
} from "lucide-react";
import {
  scheduleService,
  type MorningRitualDataDTO,
  type TriageAction,
} from "../services/scheduleService";
import { extractApiErrorMessage } from "../../../lib/api";
import { useToast } from "../../../context/toastContextValue";
import { Modal } from "../../../components/ui/Modal";
import { Button } from "../../../components/ui/Button";
import { ErrorBanner } from "../../../components/ui/States";

interface MorningStartupModalProps {
  open: boolean;
  onClose: () => void;
  onCompleted?: () => Promise<void> | void;
}

const STEPS = [
  { id: 1, label: "1. Triage Overdue" },
  { id: 2, label: "2. Review Capacity & Meetings" },
  { id: 3, label: "3. Lock Day Plan" },
] as const;

function formatClock(iso: string, timeZone?: string): string {
  try {
    return new Intl.DateTimeFormat("en-US", {
      timeZone: timeZone || "UTC",
      hour: "numeric",
      minute: "2-digit",
    }).format(new Date(iso));
  } catch {
    return new Date(iso).toLocaleTimeString([], {
      hour: "numeric",
      minute: "2-digit",
    });
  }
}

export function MorningStartupModal({
  open,
  onClose,
  onCompleted,
}: MorningStartupModalProps) {
  const toast = useToast();
  const navigate = useNavigate();

  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [data, setData] = useState<MorningRitualDataDTO | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [decisions, setDecisions] = useState<Record<string, TriageAction>>({});
  const [submittingTriage, setSubmittingTriage] = useState(false);
  const [lockingPlan, setLockingPlan] = useState(false);

  const loadMorningData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await scheduleService.getMorningRitual();
      setData(result);
      setDecisions((prev) => {
        const next: Record<string, TriageAction> = {};
        for (const task of result.overdueTasks) {
          next[task.id] = prev[task.id] ?? "today";
        }
        return next;
      });
    } catch (err) {
      setError(extractApiErrorMessage(err, "Failed to load morning plan."));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    let active = true;
    scheduleService
      .getMorningRitual()
      .then((result) => {
        if (!active) return;
        setData(result);
        setError(null);
        setStep(1);
        const initial: Record<string, TriageAction> = {};
        for (const task of result.overdueTasks) {
          initial[task.id] = "today";
        }
        setDecisions(initial);
      })
      .catch((err) => {
        if (!active) return;
        setError(extractApiErrorMessage(err, "Failed to load morning plan."));
      });
    return () => {
      active = false;
    };
  }, [open]);

  const handleSetDecision = (taskId: string, action: TriageAction) => {
    setDecisions((prev) => ({ ...prev, [taskId]: action }));
  };

  const handleCommitTriageAndNext = async () => {
    if (!data) return;
    if (data.overdueTasks.length === 0) {
      setStep(2);
      return;
    }

    const payload = data.overdueTasks.map((task) => ({
      taskId: task.id,
      action: decisions[task.id] ?? "today",
    }));

    setSubmittingTriage(true);
    setError(null);
    try {
      const res = await scheduleService.submitMorningTriage(payload);
      toast.success(
        `Triaged ${res.updatedCount} overdue ${res.updatedCount === 1 ? "task" : "tasks"}`,
      );
      // Reload fresh capacity & proposed blocks after triage updates due dates
      const refreshed = await scheduleService.getMorningRitual();
      setData(refreshed);
      setDecisions({});
      setStep(2);
      await onCompleted?.();
    } catch (err) {
      const msg = extractApiErrorMessage(err, "Could not apply triage decisions.");
      setError(msg);
      toast.error("Triage failed", { description: msg });
    } finally {
      setSubmittingTriage(false);
    }
  };

  const handleLockDayPlan = async () => {
    if (!data || data.proposedBlocks.length === 0) {
      onClose();
      return;
    }
    setLockingPlan(true);
    setError(null);
    try {
      const locked = await scheduleService.lockBlocks(
        data.proposedBlocks.map((b) => ({
          taskId: b.taskId,
          title: b.title,
          startAt: b.startAt,
          endAt: b.endAt,
          windowType: b.windowType,
        })),
      );
      toast.success(
        `Locked ${locked.length} focus ${locked.length === 1 ? "block" : "blocks"} for today`,
      );
      await onCompleted?.();
      onClose();
      navigate("/schedule");
    } catch (err) {
      const msg = extractApiErrorMessage(err, "Could not lock today's plan.");
      setError(msg);
      toast.error("Lock plan failed", { description: msg });
    } finally {
      setLockingPlan(false);
    }
  };

  const capacity = data?.todayCapacity;
  const capacityPct = capacity
    ? Math.min(100, Math.max(0, capacity.utilizationPct))
    : 0;
  const capacityTone = useMemo(() => {
    if (!capacity) return "bg-emerald-600";
    if (capacity.isOvercommitted || capacity.utilizationPct > 100) {
      return "bg-rose-600 dark:bg-rose-500";
    }
    if (capacity.utilizationPct >= 85) {
      return "bg-amber-500 dark:bg-amber-400";
    }
    return "bg-emerald-600 dark:bg-emerald-500";
  }, [capacity]);

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Morning Startup Plan"
      description="Clear overdue carry-over, verify meeting capacity, and lock realistic focus blocks."
      maxWidthClass="max-w-2xl"
    >
      <div className="space-y-5" data-testid="morning-startup-modal">
        {/* 3-Step Segmented Stepper */}
        <div
          role="tablist"
          aria-label="Morning startup steps"
          className="grid grid-cols-1 gap-1.5 rounded-lg bg-zinc-100 p-1 sm:grid-cols-3 dark:bg-zinc-950/70"
        >
          {STEPS.map((item) => {
            const active = step === item.id;
            const completed = step > item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setStep(item.id)}
                className={`flex min-h-[36px] cursor-pointer items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap transition-colors ${
                  active
                    ? "bg-white text-zinc-900 shadow-xs dark:bg-zinc-800 dark:text-zinc-100"
                    : completed
                      ? "text-teal-700 hover:text-teal-800 dark:text-teal-400"
                      : "text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-200"
                }`}
              >
                {completed && <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />}
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>

        {error && <ErrorBanner message={error} onRetry={loadMorningData} />}

        {!data && !error ? (
          <div className="space-y-3 py-4" aria-label="Loading morning plan">
            <div className="h-12 animate-pulse rounded-lg bg-zinc-100 dark:bg-zinc-800" />
            <div className="h-12 animate-pulse rounded-lg bg-zinc-100 dark:bg-zinc-800" />
            <div className="h-12 animate-pulse rounded-lg bg-zinc-100 dark:bg-zinc-800" />
          </div>
        ) : data && step === 1 ? (
          <div className="space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                Overdue carry-over ({data.overdueTasks.length})
              </h3>
              <span className="text-xs text-zinc-500 dark:text-zinc-400">
                Choose a fast disposition for each item
              </span>
            </div>

            {data.overdueTasks.length === 0 ? (
              <div className="rounded-lg border border-dashed border-zinc-200 bg-zinc-50/70 px-4 py-7 text-center dark:border-zinc-800 dark:bg-zinc-950/40">
                <Sunrise
                  className="mx-auto h-5 w-5 text-emerald-600 dark:text-emerald-400"
                  aria-hidden="true"
                />
                <p className="mt-2 text-sm font-medium text-zinc-900 dark:text-zinc-100">
                  Clean slate — no overdue tasks!
                </p>
                <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
                  Continue to review your meeting load and calibrated focus capacity.
                </p>
              </div>
            ) : (
              <ul className="max-h-72 divide-y divide-zinc-200 overflow-y-auto rounded-lg border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
                {data.overdueTasks.map((task) => {
                  const chosen = decisions[task.id] ?? "today";
                  return (
                    <li
                      key={task.id}
                      className="flex flex-col gap-2.5 px-3.5 py-3 sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium text-zinc-900 dark:text-zinc-100">
                          {task.title}
                        </p>
                        <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-zinc-500 dark:text-zinc-400">
                          <span className="font-medium text-rose-600 dark:text-rose-400">
                            {task.daysOverdue}{" "}
                            {task.daysOverdue === 1 ? "day" : "days"} overdue
                          </span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono tabular-nums">
                            {task.estimatedMinutes}m
                          </span>
                          {task.categoryName && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>{task.categoryName}</span>
                            </>
                          )}
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-1 rounded-lg bg-zinc-100 p-0.5 dark:bg-zinc-950">
                        {(
                          [
                            { id: "today", label: "Today" },
                            { id: "tomorrow", label: "Tomorrow" },
                            { id: "archive", label: "Archive" },
                          ] as const
                        ).map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => handleSetDecision(task.id, opt.id)}
                            className={`min-h-[30px] cursor-pointer rounded-md px-2.5 py-1 text-xs font-medium whitespace-nowrap transition-colors ${
                              chosen === opt.id
                                ? opt.id === "archive"
                                  ? "bg-zinc-800 text-white dark:bg-zinc-200 dark:text-zinc-900"
                                  : "bg-teal-700 text-white dark:bg-teal-600"
                                : "text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100"
                            }`}
                          >
                            {opt.id === "archive" && (
                              <Archive
                                className="mr-1 inline h-3 w-3"
                                aria-hidden="true"
                              />
                            )}
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}

            <div className="flex items-center justify-between gap-2 pt-2">
              <Button variant="ghost" onClick={onClose}>
                Close
              </Button>
              <Button
                loading={submittingTriage || loading}
                onClick={handleCommitTriageAndNext}
                data-testid="morning-step1-next"
              >
                {data.overdueTasks.length > 0
                  ? "Apply triage & continue"
                  : "Review capacity"}
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </Button>
            </div>
          </div>
        ) : data && step === 2 ? (
          <div className="space-y-4">
            {/* Calibrated Capacity Summary */}
            {capacity && (
              <div className="rounded-lg border border-zinc-200 bg-zinc-50/70 p-4 dark:border-zinc-800 dark:bg-zinc-950/40">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                    {capacity.isOvercommitted && (
                      <AlertTriangle
                        className="h-4 w-4 text-rose-600 dark:text-rose-400"
                        aria-hidden="true"
                      />
                    )}
                    Today&apos;s Calibrated Focus Capacity
                  </span>
                  <span className="font-mono text-sm font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
                    {capacity.plannedTaskMinutes}m /{" "}
                    {capacity.availableForTasksMinutes}m ({capacity.utilizationPct}%)
                  </span>
                </div>

                <div className="mt-2.5 h-2 w-full overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800">
                  <div
                    className={`h-full rounded-full transition-all ${capacityTone}`}
                    style={{ width: `${capacityPct}%` }}
                  />
                </div>

                <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-zinc-500 dark:text-zinc-400">
                  <span>
                    Budget{" "}
                    <strong className="font-mono font-medium tabular-nums text-zinc-800 dark:text-zinc-200">
                      {capacity.dailyBudgetMinutes}m
                    </strong>
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>
                    Meetings{" "}
                    <strong className="font-mono font-medium tabular-nums text-zinc-800 dark:text-zinc-200">
                      {capacity.calendarBusyMinutes ?? 0}m
                    </strong>
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>
                    Habits{" "}
                    <strong className="font-mono font-medium tabular-nums text-zinc-800 dark:text-zinc-200">
                      {capacity.habitReservedMinutes}m
                    </strong>
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>
                    Tasks{" "}
                    <strong className="font-mono font-medium tabular-nums text-zinc-800 dark:text-zinc-200">
                      {capacity.plannedTaskMinutes}m
                    </strong>
                  </span>
                </div>
              </div>
            )}

            {/* Today's Meetings */}
            <div>
              <h3 className="mb-2 flex items-center gap-1.5 text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                <Calendar className="h-4 w-4 text-zinc-500" aria-hidden="true" />
                Today&apos;s Calendar Events ({data.todayEvents.length})
              </h3>
              {data.todayEvents.length === 0 ? (
                <p className="rounded-lg border border-dashed border-zinc-200 px-3.5 py-4 text-xs text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
                  No meetings scheduled today — full focus budget is open.
                </p>
              ) : (
                <ul className="max-h-48 divide-y divide-zinc-200 overflow-y-auto rounded-lg border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
                  {data.todayEvents.map((ev) => (
                    <li
                      key={ev.id}
                      className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-sm"
                    >
                      <span className="truncate font-medium text-zinc-900 dark:text-zinc-100">
                        {ev.title}
                      </span>
                      <span className="shrink-0 font-mono text-xs tabular-nums text-zinc-500 dark:text-zinc-400">
                        {formatClock(ev.startAt, data.timezone)} –{" "}
                        {formatClock(ev.endAt, data.timezone)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="flex items-center justify-between gap-2 pt-2">
              <Button variant="secondary" onClick={() => setStep(1)}>
                <ArrowLeft className="h-4 w-4" aria-hidden="true" />
                Back
              </Button>
              <Button
                onClick={() => setStep(3)}
                data-testid="morning-step2-next"
              >
                Preview day plan
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </Button>
            </div>
          </div>
        ) : data ? (
          <div className="space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h3 className="flex items-center gap-1.5 text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                <Sparkles
                  className="h-4 w-4 text-teal-700 dark:text-teal-400"
                  aria-hidden="true"
                />
                Proposed Focus Blocks ({data.proposedBlocks.length})
              </h3>
              {data.unscheduledTasks.length > 0 && (
                <span className="text-xs font-medium text-amber-700 dark:text-amber-400">
                  {data.unscheduledTasks.length} overflow{" "}
                  {data.unscheduledTasks.length === 1 ? "task" : "tasks"}
                </span>
              )}
            </div>

            {data.proposedBlocks.length === 0 ? (
              <div className="rounded-lg border border-dashed border-zinc-200 px-4 py-6 text-center text-xs text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
                No remaining focus blocks to propose for today&apos;s window. You can
                plan tomorrow on the Schedule timeline anytime.
              </div>
            ) : (
              <ul className="max-h-64 space-y-2 overflow-y-auto">
                {data.proposedBlocks.map((block) => (
                  <li
                    key={`${block.taskId}-${block.startAt}`}
                    className="flex flex-col gap-1 rounded-lg border border-dashed border-teal-400/80 bg-teal-50/40 px-3.5 py-2.5 sm:flex-row sm:items-center sm:justify-between dark:border-teal-700 dark:bg-teal-950/30"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-zinc-900 dark:text-zinc-100">
                        {block.title}
                      </p>
                      <p className="mt-0.5 text-xs text-zinc-600 dark:text-zinc-400">
                        {block.windowType === "DEEP" && block.isPeakHourMatch
                          ? "Deep Peak"
                          : block.windowType === "DEEP"
                            ? "Deep Window"
                            : "Shallow Gap"}{" "}
                        · {block.reason}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5 font-mono text-xs font-medium tabular-nums text-teal-800 dark:text-teal-300">
                      <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>
                        {formatClock(block.startAt, data.timezone)} –{" "}
                        {formatClock(block.endAt, data.timezone)}
                      </span>
                    </div>
                  </li>
                ))}
              </ul>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
              <Button variant="secondary" onClick={() => setStep(2)}>
                <ArrowLeft className="h-4 w-4" aria-hidden="true" />
                Back
              </Button>
              <div className="flex items-center gap-2">
                <Button variant="ghost" onClick={onClose}>
                  Skip to work
                </Button>
                {data.proposedBlocks.length > 0 && (
                  <Button
                    loading={lockingPlan}
                    onClick={handleLockDayPlan}
                    data-testid="morning-lock-plan-btn"
                  >
                    <Lock className="h-4 w-4" aria-hidden="true" />
                    Lock Today&apos;s Plan
                  </Button>
                )}
              </div>
            </div>
          </div>
        ) : null}
      </div>
    </Modal>
  );
}
