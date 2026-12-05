import React, { useCallback, useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { AnimatePresence, motion } from "framer-motion";
import {
  ArrowRight,
  Check,
  CheckCircle2,
  Circle,
  Clock,
  Flame,
  ListTodo,
  Plus,
  Sunrise,
  Sunset,
  Timer,
} from "lucide-react";
import { useAuth } from "../context/AuthContext";
import { useToast } from "../context/toastContextValue";
import {
  dashboardService,
  type DashboardSummary,
} from "../features/dashboard/services/dashboardService";
import {
  analyticsService,
  type EnergyProfile,
} from "../features/analytics/services/analyticsService";
import { taskService } from "../features/tasks/services/taskService";
import { habitService } from "../features/habits/services/habitService";
import type { Task, TaskPriority } from "../features/tasks/types";
import { extractApiErrorMessage } from "../lib/api";
import {
  formatFullDate,
  formatMinutesHuman,
  formatShortDate,
  getGreeting,
} from "../utils/dates";
import { Button } from "../components/ui/Button";
import { EmptyState, ErrorBanner, LoadingRows } from "../components/ui/States";
import { isEditableElement, TASKS_CHANGED_EVENT } from "../utils/shortcuts";
import { EnergyProfileCard } from "../components/analytics/EnergyProfileCard";
import { ConsistencyGraph } from "../components/analytics/ConsistencyGraph";
import { DailyCapacityBar } from "../features/calibration/components/DailyCapacityBar";
import { MorningStartupModal } from "../features/schedule/components/MorningStartupModal";
import { EveningShutdownModal } from "../features/schedule/components/EveningShutdownModal";
import {
  AnimatedNumber,
  ListRowMotion,
  ScrollReveal,
  StaggerGroup,
  StaggerItem,
} from "../components/motion/MotionPrimitives";
import { TACTILE_TAP } from "../components/motion/motionTokens";

const PRIORITY_TEXT: Record<TaskPriority, { label: string; className: string; dotClass: string }> = {
  HIGH: {
    label: "High",
    className: "font-medium text-red-600 dark:text-red-400",
    dotClass: "bg-red-500",
  },
  MEDIUM: {
    label: "Medium",
    className: "font-medium text-amber-700 dark:text-amber-400",
    dotClass: "bg-amber-500",
  },
  LOW: {
    label: "Low",
    className: "text-ink-muted",
    dotClass: "bg-zinc-400 dark:bg-zinc-500",
  },
};

export function DashboardPage() {
  const { user } = useAuth();
  const toast = useToast();
  const navigate = useNavigate();
  const [summary, setSummary] = useState<DashboardSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [energyProfile, setEnergyProfile] = useState<EnergyProfile | null>(null);
  const [energyLoading, setEnergyLoading] = useState(true);
  const [energyError, setEnergyError] = useState<string | null>(null);

  // Quick capture state
  const [quickTitle, setQuickTitle] = useState("");
  const [quickPriority, setQuickPriority] = useState<TaskPriority>("MEDIUM");
  const [dueToday, setDueToday] = useState(true);
  const [capturing, setCapturing] = useState(false);
  const [captureError, setCaptureError] = useState<string | null>(null);
  const [busyTaskId, setBusyTaskId] = useState<string | null>(null);
  const [busyHabitId, setBusyHabitId] = useState<string | null>(null);
  const [capacityRefreshKey, setCapacityRefreshKey] = useState(0);
  const [morningModalOpen, setMorningModalOpen] = useState(false);
  const [eveningModalOpen, setEveningModalOpen] = useState(false);

  const loadEnergyProfile = useCallback(async () => {
    setEnergyError(null);
    try {
      const data = await analyticsService.getEnergyProfile();
      setEnergyProfile(data);
    } catch (err) {
      setEnergyError(
        extractApiErrorMessage(err, "Failed to load energy profile."),
      );
    } finally {
      setEnergyLoading(false);
    }
  }, []);

  const loadDashboard = useCallback(async () => {
    setError(null);
    setCapacityRefreshKey((prev) => prev + 1);
    try {
      const data = await dashboardService.getSummary();
      setSummary(data);
    } catch (err) {
      setError(extractApiErrorMessage(err, "Failed to load dashboard."));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    dashboardService
      .getSummary()
      .then((data) => {
        if (!active) return;
        setSummary(data);
        setError(null);
      })
      .catch((err) => {
        if (!active) return;
        setError(extractApiErrorMessage(err, "Failed to load dashboard."));
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    analyticsService
      .getEnergyProfile()
      .then((data) => {
        if (!active) return;
        setEnergyProfile(data);
        setEnergyError(null);
      })
      .catch((err) => {
        if (!active) return;
        setEnergyError(
          extractApiErrorMessage(err, "Failed to load energy profile."),
        );
      })
      .finally(() => {
        if (active) setEnergyLoading(false);
      });

    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const onTasksChanged = () => {
      void loadDashboard();
    };
    window.addEventListener(TASKS_CHANGED_EVENT, onTasksChanged);
    return () => {
      window.removeEventListener(TASKS_CHANGED_EVENT, onTasksChanged);
    };
  }, [loadDashboard]);

  // Dashboard keyboard shortcuts: Shift+M (Morning Plan) & Shift+E (Evening Shutdown)
  useEffect(() => {
    const handleRitualShortcut = (event: KeyboardEvent) => {
      if (
        event.repeat ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        !event.shiftKey ||
        isEditableElement(event.target)
      ) {
        return;
      }
      if (
        morningModalOpen ||
        eveningModalOpen ||
        Boolean(document.querySelector('[role="dialog"]'))
      ) {
        return;
      }
      const lower = event.key.toLowerCase();
      if (lower === "m") {
        event.preventDefault();
        setMorningModalOpen(true);
      } else if (lower === "e") {
        event.preventDefault();
        setEveningModalOpen(true);
      }
    };
    window.addEventListener("keydown", handleRitualShortcut);
    return () => window.removeEventListener("keydown", handleRitualShortcut);
  }, [morningModalOpen, eveningModalOpen]);

  const handleQuickCapture = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = quickTitle.trim();
    if (!trimmed) {
      setCaptureError("Enter a task title to capture.");
      return;
    }
    setCaptureError(null);
    setCapturing(true);
    try {
      const todayIso = new Date().toISOString().slice(0, 10);
      await taskService.create({
        title: trimmed,
        priority: quickPriority,
        status: "TODO",
        dueDate: dueToday ? todayIso : null,
      });
      setQuickTitle("");
      toast.success("Task created", { description: trimmed });
      await loadDashboard();
    } catch (err) {
      const msg = extractApiErrorMessage(err, "Failed to create task.");
      setCaptureError(msg);
      toast.error("Could not create task", { description: msg });
    } finally {
      setCapturing(false);
    }
  };

  const handleToggleTask = async (task: Task) => {
    setBusyTaskId(task.id);
    const wasCompleted = task.status === "COMPLETED";
    try {
      await taskService.toggleComplete(task.id);
      toast.success(wasCompleted ? "Task reopened" : "Task completed", {
        description: task.title,
      });
      await loadDashboard();
    } catch (err) {
      const msg = extractApiErrorMessage(err, "Could not update task.");
      setError(msg);
      toast.error("Could not update task", { description: msg });
    } finally {
      setBusyTaskId(null);
    }
  };

  const handleToggleHabit = async (habitId: string, currentlyCompleted: boolean) => {
    setBusyHabitId(habitId);
    const habitName = summary?.habits.find((h) => h.id === habitId)?.name;
    try {
      await habitService.checkIn(habitId, { completed: !currentlyCompleted });
      toast.success(currentlyCompleted ? "Check-in removed" : "Habit checked in", {
        description: habitName,
      });
      await loadDashboard();
    } catch (err) {
      const msg = extractApiErrorMessage(err, "Could not update habit.");
      setError(msg);
      toast.error("Could not update habit", { description: msg });
    } finally {
      setBusyHabitId(null);
    }
  };

  const renderTaskRow = (task: Task, isOverdue = false, index = 0) => {
    const completed = task.status === "COMPLETED";
    const priorityInfo = PRIORITY_TEXT[task.priority];
    return (
      <ListRowMotion
        key={task.id}
        delay={Math.min(index * 0.03, 0.18)}
        className="group flex items-center justify-between gap-3 px-4 py-3 transition-colors hover:bg-subtle/60"
      >
        <div className="flex min-w-0 flex-1 items-start gap-3">
          <motion.button
            type="button"
            whileTap={TACTILE_TAP}
            disabled={busyTaskId === task.id}
            onClick={() => handleToggleTask(task)}
            aria-label={
              completed
                ? `Mark "${task.title}" incomplete`
                : `Mark "${task.title}" complete`
            }
            className={`mt-0.5 flex h-[18px] w-[18px] shrink-0 cursor-pointer items-center justify-center rounded-[5px] border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/70 ${
              completed
                ? "border-emerald-600 bg-emerald-600 text-white"
                : "border-line-strong bg-surface hover:border-brand"
            }`}
          >
            {completed && <Check className="h-3 w-3 stroke-[2.5]" aria-hidden="true" />}
          </motion.button>

          <div className="min-w-0 flex-1">
            <p
              className={`truncate text-sm font-medium transition-colors ${
                completed
                  ? "text-ink-muted line-through"
                  : "text-ink"
              }`}
            >
              {task.title}
            </p>
            <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-ink-muted">
              <span className={`inline-flex items-center gap-1.5 ${priorityInfo.className}`}>
                <span
                  className={`h-1.5 w-1.5 rounded-full ${priorityInfo.dotClass}`}
                  aria-hidden="true"
                />
                {priorityInfo.label}
              </span>
              {task.category && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="inline-flex items-center gap-1.5">
                    <span
                      className="h-2 w-2 rounded-full"
                      style={{ backgroundColor: task.category.color }}
                      aria-hidden="true"
                    />
                    {task.category.name}
                  </span>
                </>
              )}
              {task.estimatedMinutes && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums">
                    {task.estimatedMinutes}m
                  </span>
                </>
              )}
              {task.dueDate && (
                <>
                  <span aria-hidden="true">·</span>
                  <span
                    className={
                      isOverdue
                        ? "font-medium text-red-600 dark:text-red-400"
                        : ""
                    }
                  >
                    {isOverdue ? "Overdue " : "Due "}
                    {formatShortDate(task.dueDate)}
                  </span>
                </>
              )}
            </div>
          </div>
        </div>

        {!completed && (
          <motion.button
            type="button"
            whileTap={TACTILE_TAP}
            onClick={() => navigate(`/focus?taskId=${task.id}`)}
            aria-label={`Start focus session for "${task.title}"`}
            className="inline-flex min-h-[30px] shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium text-ink-muted transition-colors hover:bg-surface hover:text-brand hover:ring-1 hover:ring-line"
          >
            <Timer className="h-3.5 w-3.5" aria-hidden="true" />
            <span className="hidden sm:inline">Focus</span>
          </motion.button>
        )}
      </ListRowMotion>
    );
  };

  const firstName = user?.name?.split(" ")[0] || "there";
  const overview = summary?.overview;

  return (
    <div className="space-y-7">
      {/* Header Row */}
      <ScrollReveal immediate yOffset={8}>
        <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <p className="font-mono text-xs uppercase tracking-[0.06em] text-ink-muted">
              {formatFullDate()}
            </p>
            <h1 className="mt-1 font-display text-2xl font-semibold tracking-[-0.025em] text-ink sm:text-[28px]">
              {getGreeting()}, {firstName}
            </h1>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setMorningModalOpen(true)}
              data-testid="open-morning-ritual-btn"
              title="Morning Startup Plan (Shift+M)"
            >
              <Sunrise
                className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400"
                aria-hidden="true"
              />
              <span>Morning Plan</span>
              <kbd className="hidden rounded border border-line bg-subtle px-1 py-0.5 font-mono text-[10px] text-ink-muted sm:inline">
                ⇧M
              </kbd>
            </Button>

            <Button
              variant="secondary"
              size="sm"
              onClick={() => setEveningModalOpen(true)}
              data-testid="open-evening-ritual-btn"
              title="Evening Shutdown Ritual (Shift+E)"
            >
              <Sunset
                className="h-3.5 w-3.5 text-indigo-600 dark:text-indigo-400"
                aria-hidden="true"
              />
              <span>Evening Shutdown</span>
              <kbd className="hidden rounded border border-line bg-subtle px-1 py-0.5 font-mono text-[10px] text-ink-muted sm:inline">
                ⇧E
              </kbd>
            </Button>

            <Button
              variant="accent"
              onClick={() => navigate("/focus")}
              size="sm"
              className="min-h-[36px] px-3.5"
            >
              <Timer className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Start focus</span>
            </Button>
          </div>
        </div>
      </ScrollReveal>

      {error && <ErrorBanner message={error} onRetry={loadDashboard} />}

      {/* Executive Metrics Strip */}
      <section aria-label="Daily overview">
        <StaggerGroup
          immediate
          className="surface-card grid grid-cols-2 divide-x divide-y divide-line overflow-hidden rounded-xl sm:grid-cols-4 sm:divide-y-0"
        >
          <StaggerItem className="p-4 sm:px-5 sm:py-4">
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-medium text-ink-muted">Open tasks</p>
              <ListTodo className="h-3.5 w-3.5 text-ink-muted/70" aria-hidden="true" />
            </div>
            <p className="mt-2 font-mono text-2xl font-semibold tracking-tight tabular-nums text-ink">
              {overview ? <AnimatedNumber value={overview.openTasksCount} /> : "—"}
            </p>
            <p className="mt-1 text-xs text-ink-muted">
              {overview
                ? overview.overdueCount > 0
                  ? `${overview.overdueCount} overdue`
                  : `${overview.dueTodayCount} due today`
                : "Loading…"}
            </p>
          </StaggerItem>

          <StaggerItem className="p-4 sm:px-5 sm:py-4">
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-medium text-ink-muted">Completed today</p>
              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600/80 dark:text-emerald-400/80" aria-hidden="true" />
            </div>
            <p className="mt-2 font-mono text-2xl font-semibold tracking-tight tabular-nums text-ink">
              {overview ? (
                <AnimatedNumber value={overview.completedTodayCount} />
              ) : (
                "—"
              )}
            </p>
            <p className="mt-1 text-xs text-ink-muted">
              {overview
                ? `${overview.completedTasksTotal} total finished`
                : "Loading…"}
            </p>
          </StaggerItem>

          <StaggerItem className="p-4 sm:px-5 sm:py-4">
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-medium text-ink-muted">Habits today</p>
              <Flame className="h-3.5 w-3.5 text-amber-500/80" aria-hidden="true" />
            </div>
            <p className="mt-2 font-mono text-2xl font-semibold tracking-tight tabular-nums text-ink">
              {overview ? (
                <>
                  <AnimatedNumber value={overview.habitsCompletedToday} />
                  <span className="text-base font-normal text-ink-muted">
                    /{overview.habitsTotal}
                  </span>
                </>
              ) : (
                "—"
              )}
            </p>
            <p className="mt-1 text-xs text-ink-muted">
              {overview && overview.habitsTotal > 0
                ? `${Math.round((overview.habitsCompletedToday / overview.habitsTotal) * 100)}% completed`
                : "No habits tracked yet"}
            </p>
          </StaggerItem>

          <StaggerItem className="p-4 sm:px-5 sm:py-4">
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-medium text-ink-muted">Focus today</p>
              <Clock className="h-3.5 w-3.5 text-brand/80" aria-hidden="true" />
            </div>
            <p className="mt-2 font-mono text-2xl font-semibold tracking-tight tabular-nums text-ink">
              {overview ? (
                <AnimatedNumber
                  value={overview.todayFocusMinutes}
                  format={(v) => formatMinutesHuman(Math.round(v))}
                />
              ) : (
                "—"
              )}
            </p>
            <p className="mt-1 text-xs text-ink-muted">
              {overview
                ? `${overview.todayFocusSessions} session${overview.todayFocusSessions === 1 ? "" : "s"} · ${formatMinutesHuman(overview.weeklyFocusMinutes)} wk`
                : "Loading…"}
            </p>
          </StaggerItem>
        </StaggerGroup>
      </section>

      {/* Daily Focus Capacity & Overcommit Guard */}
      <ScrollReveal immediate delay={0.03} yOffset={8}>
        <DailyCapacityBar
          refreshKey={capacityRefreshKey}
          onDeferred={loadDashboard}
        />
      </ScrollReveal>

      {/* Primary Actionable Workspace: Today's Execution & Daily Habits (Above/Near the Fold) */}
      {loading ? (
        <LoadingRows count={5} />
      ) : summary ? (
        <div className="grid grid-cols-1 gap-7 lg:grid-cols-12">
          {/* Left 7 Cols: Quick Capture + Overdue + Today's Tasks + Upcoming */}
          <div className="space-y-6 lg:col-span-7">
            {/* Integrated Quick Task Capture */}
            <section aria-label="Quick capture">
              <form
                onSubmit={handleQuickCapture}
                className="surface-card flex flex-col gap-2.5 rounded-xl p-2.5 transition-colors focus-within:border-brand/60 sm:flex-row sm:items-center"
              >
                <label htmlFor="quick-task-input" className="sr-only">
                  Quick capture a task
                </label>
                <input
                  id="quick-task-input"
                  type="text"
                  value={quickTitle}
                  onChange={(e) => {
                    setQuickTitle(e.target.value);
                    if (captureError) setCaptureError(null);
                  }}
                  placeholder="Capture a task for today…"
                  className="min-h-[38px] flex-1 bg-transparent px-2.5 text-sm text-ink placeholder:text-ink-muted/75 focus:outline-none"
                />

                <div className="flex flex-wrap items-center gap-2 sm:flex-nowrap">
                  <label htmlFor="quick-priority" className="sr-only">
                    Task priority
                  </label>
                  <select
                    id="quick-priority"
                    value={quickPriority}
                    onChange={(e) =>
                      setQuickPriority(e.target.value as TaskPriority)
                    }
                    className="min-h-[34px] rounded-lg border border-line bg-subtle px-2.5 text-xs font-medium text-ink-secondary focus:border-brand focus:outline-none"
                  >
                    <option value="HIGH">High</option>
                    <option value="MEDIUM">Medium</option>
                    <option value="LOW">Low</option>
                  </select>

                  <label className="inline-flex min-h-[34px] cursor-pointer items-center gap-1.5 rounded-lg border border-line bg-subtle/60 px-2.5 text-xs font-medium text-ink-secondary">
                    <input
                      type="checkbox"
                      checked={dueToday}
                      onChange={(e) => setDueToday(e.target.checked)}
                      className="h-3.5 w-3.5 rounded border-line-strong text-brand"
                    />
                    <span>Today</span>
                  </label>

                  <Button
                    type="submit"
                    size="sm"
                    loading={capturing}
                    className="w-full sm:w-auto"
                  >
                    <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                    Add
                  </Button>
                </div>
              </form>
              {captureError && (
                <p
                  role="alert"
                  className="mt-1.5 text-xs font-medium text-red-600 dark:text-red-400"
                >
                  {captureError}
                </p>
              )}
            </section>

            {summary.overdueTasks.length > 0 && (
              <section aria-labelledby="overdue-heading" className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <h2
                    id="overdue-heading"
                    className="text-sm font-semibold text-red-600 dark:text-red-400"
                  >
                    Overdue ({summary.overdueTasks.length})
                  </h2>
                  <Link
                    to="/tasks?due=overdue"
                    className="text-xs font-medium text-ink-muted transition-colors hover:text-ink"
                  >
                    View all
                  </Link>
                </div>
                <div className="surface-card divide-y divide-line overflow-hidden rounded-xl border-red-200/80 dark:border-red-900/50">
                  <AnimatePresence initial={false}>
                    {summary.overdueTasks.map((task, idx) =>
                      renderTaskRow(task, true, idx),
                    )}
                  </AnimatePresence>
                </div>
              </section>
            )}

            <section aria-labelledby="today-tasks-heading" className="space-y-2.5">
              <div className="flex items-center justify-between">
                <h2
                  id="today-tasks-heading"
                  className="text-sm font-semibold text-ink"
                >
                  Today&apos;s tasks
                </h2>
                <Link
                  to="/tasks"
                  className="inline-flex items-center gap-1 text-xs font-medium text-brand hover:underline"
                >
                  <span>All tasks</span>
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                </Link>
              </div>

              {summary.todayTasks.length > 0 ? (
                <div className="surface-card divide-y divide-line overflow-hidden rounded-xl">
                  <AnimatePresence initial={false}>
                    {summary.todayTasks.map((task, idx) =>
                      renderTaskRow(task, false, idx),
                    )}
                  </AnimatePresence>
                </div>
              ) : (
                <EmptyState
                  icon={<ListTodo className="h-4 w-4" />}
                  title="Nothing scheduled for today yet"
                  description="Use the quick capture bar above to add a task due today, or schedule items from your task list."
                  action={
                    <Link to="/tasks">
                      <Button variant="secondary" size="sm">
                        Open task list
                      </Button>
                    </Link>
                  }
                />
              )}
            </section>

            {(summary.upcomingTasks.length > 0 ||
              summary.unscheduledOpenTasks.length > 0) && (
              <section aria-labelledby="upcoming-heading" className="space-y-2.5">
                <h2
                  id="upcoming-heading"
                  className="text-sm font-semibold text-ink"
                >
                  Upcoming &amp; backlog
                </h2>
                <div className="surface-card divide-y divide-line overflow-hidden rounded-xl">
                  <AnimatePresence initial={false}>
                    {[
                      ...summary.upcomingTasks,
                      ...summary.unscheduledOpenTasks,
                    ]
                      .slice(0, 6)
                      .map((task, idx) => renderTaskRow(task, false, idx))}
                  </AnimatePresence>
                </div>
              </section>
            )}
          </div>

          {/* Right 5 Cols: Daily Habits */}
          <div className="space-y-6 lg:col-span-5">
            <section aria-labelledby="habits-heading" className="space-y-2.5">
              <div className="flex items-center justify-between">
                <h2
                  id="habits-heading"
                  className="text-sm font-semibold text-ink"
                >
                  Daily habits
                </h2>
                <Link
                  to="/habits"
                  className="inline-flex items-center gap-1 text-xs font-medium text-brand hover:underline"
                >
                  <span>Manage</span>
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                </Link>
              </div>

              {summary.habits.length > 0 ? (
                <StaggerGroup
                  immediate
                  className="surface-card divide-y divide-line overflow-hidden rounded-xl"
                >
                  {summary.habits.map((habit) => {
                    const weekPct = Math.min(
                      100,
                      Math.round((habit.weeklyCompletedCount / 7) * 100),
                    );
                    return (
                      <StaggerItem
                        key={habit.id}
                        className="flex items-center justify-between gap-3 px-4 py-3 transition-colors hover:bg-subtle/50"
                      >
                        <motion.button
                          type="button"
                          whileTap={TACTILE_TAP}
                          disabled={busyHabitId === habit.id}
                          onClick={() =>
                            handleToggleHabit(habit.id, habit.completedToday)
                          }
                          className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 rounded text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/70"
                        >
                          {habit.completedToday ? (
                            <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-emerald-600 text-white">
                              <Check className="h-3.5 w-3.5 stroke-[2.5]" aria-hidden="true" />
                            </span>
                          ) : (
                            <Circle
                              className="h-5 w-5 shrink-0 text-line-strong transition-colors hover:text-brand"
                              aria-hidden="true"
                            />
                          )}
                          <div className="min-w-0 flex-1">
                            <p
                              className={`truncate text-sm font-medium ${
                                habit.completedToday
                                  ? "text-ink-muted line-through"
                                  : "text-ink"
                              }`}
                            >
                              {habit.name}
                            </p>
                            <div className="mt-1 flex items-center gap-2">
                              <div className="h-1 w-16 overflow-hidden rounded-full bg-subtle">
                                <div
                                  className="h-full rounded-full bg-teal-600 dark:bg-teal-400"
                                  style={{ width: `${weekPct}%` }}
                                />
                              </div>
                              <span className="font-mono text-[11px] tabular-nums text-ink-muted">
                                {habit.weeklyCompletedCount}/7 wk
                              </span>
                            </div>
                          </div>
                        </motion.button>

                        <span className="inline-flex shrink-0 items-center gap-1 font-mono text-xs font-medium tabular-nums text-ink-secondary">
                          <Flame
                            className={`h-3.5 w-3.5 ${
                              habit.currentStreak > 0
                                ? "text-amber-500"
                                : "text-line-strong"
                            }`}
                            aria-hidden="true"
                          />
                          {habit.currentStreak}d
                        </span>
                      </StaggerItem>
                    );
                  })}
                </StaggerGroup>
              ) : (
                <EmptyState
                  icon={<Flame className="h-4 w-4" />}
                  title="No habits added yet"
                  description="Track repeating routines like morning planning, exercise, or reading to build consistent streaks."
                  action={
                    <Link to="/habits">
                      <Button variant="secondary" size="sm">
                        Create your first habit
                      </Button>
                    </Link>
                  }
                />
              )}
            </section>
          </div>
        </div>
      ) : null}

      {/* Insights & Deep-Work Telemetry */}
      <div className="space-y-6 border-t border-line pt-7">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="font-display text-base font-semibold tracking-tight text-ink">
              Productivity insights &amp; rhythm
            </h2>
            <p className="mt-0.5 text-xs text-ink-muted">
              Long-term consistency trends and hourly deep-work readiness derived from completed focus blocks.
            </p>
          </div>
        </div>

        <ScrollReveal delay={0.04}>
          <ConsistencyGraph
            profile={energyProfile}
            loading={energyLoading}
            error={energyError}
            onRetry={loadEnergyProfile}
          />
        </ScrollReveal>

        <ScrollReveal delay={0.06}>
          <EnergyProfileCard
            profile={energyProfile}
            loading={energyLoading}
            error={energyError}
            onRetry={loadEnergyProfile}
          />
        </ScrollReveal>
      </div>

      <MorningStartupModal
        open={morningModalOpen}
        onClose={() => setMorningModalOpen(false)}
        onCompleted={loadDashboard}
      />

      <EveningShutdownModal
        open={eveningModalOpen}
        onClose={() => setEveningModalOpen(false)}
      />
    </div>
  );
}
