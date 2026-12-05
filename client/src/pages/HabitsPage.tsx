import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { AnimatePresence, motion } from "framer-motion";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Flame,
  Pencil,
  Plus,
  Sparkles,
  Timer,
  Trash2,
  Trophy,
} from "lucide-react";
import { habitService } from "../features/habits/services/habitService";
import type { Habit } from "../features/habits/types";
import {
  habitFormSchema,
  type HabitFormValues,
} from "../features/habits/validation";
import { extractApiErrorMessage } from "../lib/api";
import { useToast } from "../context/toastContextValue";
import { Button } from "../components/ui/Button";
import { Modal } from "../components/ui/Modal";
import {
  InputField,
  SelectField,
  TextAreaField,
} from "../components/ui/FormFields";
import { EmptyState, ErrorBanner, LoadingRows } from "../components/ui/States";
import { PitfallsEditor } from "../components/PitfallsEditor";
import { AiUniversalBreakdownModal } from "../components/AiUniversalBreakdownModal";
import {
  AnimatedNumber,
  ListRowMotion,
  ScrollReveal,
} from "../components/motion/MotionPrimitives";
import { TACTILE_TAP } from "../components/motion/motionTokens";

const HABIT_COLORS = [
  "#0F766E",
  "#0D9488",
  "#16A34A",
  "#D97706",
  "#DC2626",
  "#475569",
];

export function HabitsPage() {
  const navigate = useNavigate();
  const toast = useToast();
  const [habits, setHabits] = useState<Habit[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [aiBreakdownOpen, setAiBreakdownOpen] = useState(false);
  const [editingHabit, setEditingHabit] = useState<Habit | null>(null);
  const [pitfallsToAvoid, setPitfallsToAvoid] = useState<string[]>([]);
  const [formError, setFormError] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const {
    register,
    handleSubmit,
    reset,
    control,
    setValue,
    formState: { errors, isSubmitting },
  } = useForm<HabitFormValues>({
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    resolver: zodResolver(habitFormSchema) as any,
    defaultValues: {
      name: "",
      description: "",
      frequency: "DAILY",
      target: 1,
      estimatedMinutes: 15,
      color: "#0F766E",
    },
  });

  const selectedColor = useWatch({ control, name: "color" });

  const loadHabits = useCallback(async () => {
    setError(null);
    try {
      const data = await habitService.list();
      setHabits(data);
    } catch (err) {
      setError(extractApiErrorMessage(err, "Failed to load habits."));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    habitService
      .list()
      .then((data) => {
        if (!active) return;
        setHabits(data);
        setError(null);
      })
      .catch((err) => {
        if (!active) return;
        setError(extractApiErrorMessage(err, "Failed to load habits."));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const openCreateModal = (prefill?: {
    name?: string;
    description?: string;
    pitfallsToAvoid?: string[];
  }) => {
    setEditingHabit(null);
    setFormError(null);
    setPitfallsToAvoid(prefill?.pitfallsToAvoid ?? []);
    reset({
      name: prefill?.name ?? "",
      description: prefill?.description ?? "",
      frequency: "DAILY",
      target: 1,
      estimatedMinutes: 15,
      color: "#0F766E",
    });
    setModalOpen(true);
  };

  const openEditModal = (habit: Habit) => {
    setEditingHabit(habit);
    setFormError(null);
    setPitfallsToAvoid(habit.pitfallsToAvoid ?? []);
    reset({
      name: habit.name,
      description: habit.description ?? "",
      frequency: habit.frequency,
      target: habit.target,
      estimatedMinutes: habit.estimatedMinutes ?? 15,
      color: habit.color,
    });
    setModalOpen(true);
  };

  const submitHabit = async (values: HabitFormValues, launchFocus: boolean) => {
    setFormError(null);
    try {
      const payload = {
        name: values.name.trim(),
        description: values.description?.trim() || null,
        frequency: values.frequency,
        target: Number(values.target),
        estimatedMinutes: Number(values.estimatedMinutes) || 15,
        color: values.color,
        pitfallsToAvoid,
      };
      let saved: Habit;
      if (editingHabit) {
        saved = await habitService.update(editingHabit.id, payload);
        setHabits((prev) =>
          prev.map((h) => (h.id === editingHabit.id ? saved : h)),
        );
        toast.success("Habit updated", { description: saved.name });
      } else {
        saved = await habitService.create(payload);
        setHabits((prev) => [...prev, saved]);
        toast.success("Habit created", { description: saved.name });
      }
      setModalOpen(false);
      if (launchFocus) {
        navigate(`/focus?habitId=${saved.id}`);
      }
    } catch (err) {
      const msg = extractApiErrorMessage(err, "Could not save habit.");
      setFormError(msg);
      toast.error("Could not save habit", { description: msg });
    }
  };

  const handleToggleDate = async (
    habit: Habit,
    date: string,
    currentlyCompleted: boolean,
  ) => {
    const key = `${habit.id}:${date}`;
    setBusyKey(key);
    setError(null);
    try {
      const updated = await habitService.checkIn(habit.id, {
        date,
        completed: !currentlyCompleted,
      });
      setHabits((prev) => prev.map((h) => (h.id === habit.id ? updated : h)));
      toast.success(
        currentlyCompleted ? "Check-in removed" : "Habit checked in",
        {
          description: currentlyCompleted
            ? `${habit.name} (${date})`
            : `${habit.name} · ${updated.currentStreak}d streak`,
        },
      );
    } catch (err) {
      const msg = extractApiErrorMessage(err, "Could not update check-in.");
      setError(msg);
      toast.error("Check-in failed", { description: msg });
    } finally {
      setBusyKey(null);
    }
  };

  const handleDelete = async (habit: Habit) => {
    setBusyKey(habit.id);
    try {
      await habitService.remove(habit.id);
      setHabits((prev) => prev.filter((h) => h.id !== habit.id));
      toast.info("Habit deleted", { description: habit.name });
    } catch (err) {
      const msg = extractApiErrorMessage(err, "Could not delete habit.");
      setError(msg);
      toast.error("Could not delete habit", { description: msg });
    } finally {
      setBusyKey(null);
    }
  };

  const completedTodayCount = habits.filter((h) => h.completedToday).length;
  const todayCompletionPct =
    habits.length > 0
      ? Math.round((completedTodayCount / habits.length) * 100)
      : 0;
  const longestStreak = habits.reduce(
    (max, h) => Math.max(max, h.bestStreak),
    0,
  );
  const weeklyAveragePct =
    habits.length > 0
      ? Math.round(
          (habits.reduce((sum, h) => sum + h.weeklyCompletedCount, 0) /
            (habits.length * 7)) *
            100,
        )
      : 0;

  return (
    <div className="space-y-6">
      <ScrollReveal immediate yOffset={8}>
        <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h1 className="font-display text-2xl font-semibold tracking-[-0.025em] text-ink">
              Habits
            </h1>
            <p className="mt-1 text-sm text-ink-muted">
              Consistent daily check-ins with timezone-accurate streaks and 7-day cadence tracking.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setAiBreakdownOpen(true)}
            >
              <Sparkles className="h-3.5 w-3.5 text-brand" aria-hidden="true" />
              <span>AI Break Down Habit</span>
            </Button>
            <Button size="sm" onClick={() => openCreateModal()}>
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              <span>New habit</span>
            </Button>
          </div>
        </div>
      </ScrollReveal>

      {/* Summary Strip */}
      {habits.length > 0 && (
        <ScrollReveal immediate delay={0.02} yOffset={6}>
          <div className="surface-card grid grid-cols-1 divide-y divide-line overflow-hidden rounded-xl sm:grid-cols-3 sm:divide-x sm:divide-y-0">
            <div className="p-4 sm:px-5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-ink-muted">
                  Completed today
                </span>
                <CheckCircle2
                  className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400"
                  aria-hidden="true"
                />
              </div>
              <div className="mt-1.5 flex items-baseline justify-between gap-2">
                <p className="font-mono text-2xl font-semibold tabular-nums text-ink">
                  <AnimatedNumber value={completedTodayCount} />
                  <span className="text-base font-normal text-ink-muted">
                    /{habits.length}
                  </span>
                </p>
                <span className="font-mono text-xs font-medium tabular-nums text-emerald-700 dark:text-emerald-400">
                  {todayCompletionPct}%
                </span>
              </div>
              <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-subtle">
                <div
                  className="h-full rounded-full bg-emerald-600 transition-all duration-300 dark:bg-emerald-500"
                  style={{ width: `${todayCompletionPct}%` }}
                />
              </div>
            </div>

            <div className="p-4 sm:px-5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-ink-muted">
                  7-day consistency
                </span>
                <Flame className="h-3.5 w-3.5 text-brand" aria-hidden="true" />
              </div>
              <p className="mt-1.5 font-mono text-2xl font-semibold tabular-nums text-ink">
                <AnimatedNumber value={weeklyAveragePct} format={(v) => `${Math.round(v)}%`} />
              </p>
              <p className="mt-1 text-xs text-ink-muted">
                Average completion across active routines
              </p>
            </div>

            <div className="p-4 sm:px-5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-ink-muted">
                  Best streak
                </span>
                <Trophy className="h-3.5 w-3.5 text-amber-500" aria-hidden="true" />
              </div>
              <p className="mt-1.5 font-mono text-2xl font-semibold tabular-nums text-ink">
                <AnimatedNumber value={longestStreak} />
                <span className="ml-0.5 text-base font-normal text-ink-muted">
                  days
                </span>
              </p>
              <p className="mt-1 text-xs text-ink-muted">
                Personal record across tracked habits
              </p>
            </div>
          </div>
        </ScrollReveal>
      )}

      {error && <ErrorBanner message={error} onRetry={loadHabits} />}

      {loading ? (
        <LoadingRows count={4} />
      ) : habits.length === 0 ? (
        <EmptyState
          icon={<Flame className="h-4 w-4" />}
          title="Build your first daily habit"
          description="Track consistent routines with honest day-by-day check-ins and automatic streak tracking."
          action={
            <div className="flex flex-wrap items-center justify-center gap-2">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setAiBreakdownOpen(true)}
              >
                <Sparkles className="h-4 w-4 text-brand" aria-hidden="true" />
                AI Break Down Habit
              </Button>
              <Button size="sm" onClick={() => openCreateModal()}>
                <Plus className="h-4 w-4" aria-hidden="true" />
                Create habit
              </Button>
            </div>
          }
        />
      ) : (
        <ScrollReveal immediate delay={0.04}>
          <div className="surface-card divide-y divide-line overflow-hidden rounded-xl">
            <AnimatePresence initial={false}>
              {habits.map((habit, idx) => {
                const todayEntry = habit.recent7Days[habit.recent7Days.length - 1];
                const todayKey = todayEntry?.date ?? "";
                const weeklyPct = Math.round((habit.weeklyCompletedCount / 7) * 100);

                return (
                  <ListRowMotion
                    key={habit.id}
                    delay={Math.min(idx * 0.04, 0.2)}
                    className="flex flex-col gap-4 p-4 transition-colors hover:bg-subtle/40 sm:p-5 lg:flex-row lg:items-center lg:justify-between"
                  >
                    {/* Left: Check-in CTA + Name + Meta */}
                    <div className="flex min-w-0 flex-1 items-start gap-3.5">
                      <motion.button
                        type="button"
                        whileTap={{ scale: 0.92 }}
                        disabled={busyKey === `${habit.id}:${todayKey}`}
                        onClick={() =>
                          todayKey &&
                          handleToggleDate(habit, todayKey, habit.completedToday)
                        }
                        aria-label={
                          habit.completedToday
                            ? `Uncheck "${habit.name}" for today`
                            : `Check in "${habit.name}" for today`
                        }
                        className={`mt-0.5 flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-full border-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/70 ${
                          habit.completedToday
                            ? "border-emerald-600 bg-emerald-600 text-white"
                            : "border-line-strong bg-surface hover:border-brand"
                        }`}
                      >
                        {habit.completedToday && (
                          <Check className="h-3.5 w-3.5 stroke-[2.5]" aria-hidden="true" />
                        )}
                      </motion.button>

                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span
                            className="h-2.5 w-2.5 shrink-0 rounded-full"
                            style={{ backgroundColor: habit.color }}
                            aria-hidden="true"
                          />
                          <h2 className="truncate text-sm font-semibold text-ink">
                            {habit.name}
                          </h2>
                        </div>

                        {habit.description && (
                          <p className="mt-0.5 text-xs leading-relaxed text-ink-muted">
                            {habit.description}
                          </p>
                        )}

                        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-muted">
                          <span className="inline-flex items-center gap-1 font-mono font-medium tabular-nums text-ink-secondary">
                            <Flame
                              className={`h-3.5 w-3.5 ${
                                habit.currentStreak > 0
                                  ? "text-amber-500"
                                  : "text-line-strong"
                              }`}
                              aria-hidden="true"
                            />
                            {habit.currentStreak}d current
                          </span>
                          <span aria-hidden="true">·</span>
                          <span className="inline-flex items-center gap-1 font-mono tabular-nums">
                            <Trophy
                              className="h-3.5 w-3.5 text-ink-muted/70"
                              aria-hidden="true"
                            />
                            {habit.bestStreak}d best
                          </span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono tabular-nums">
                            {habit.weeklyCompletedCount}/7 wk ({weeklyPct}%)
                          </span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono tabular-nums">
                            {habit.estimatedMinutes ?? 15}m/day
                          </span>
                        </div>

                        {(habit.pitfallsToAvoid?.length ?? 0) > 0 && (
                          <p className="mt-1.5 flex items-center gap-1.5 text-xs text-amber-700 dark:text-amber-400">
                            <AlertTriangle
                              className="h-3.5 w-3.5 shrink-0"
                              aria-hidden="true"
                            />
                            <span className="truncate">
                              Avoid: {habit.pitfallsToAvoid.join(" · ")}
                            </span>
                          </p>
                        )}
                      </div>
                    </div>

                    {/* Right: 7-Day Interactive History Grid + Actions */}
                    <div className="flex flex-wrap items-center justify-between gap-4 pl-9 lg:justify-end lg:pl-0">
                      <div
                        className="flex items-center gap-1.5"
                        role="group"
                        aria-label={`Last 7 days history for ${habit.name}`}
                      >
                        {habit.recent7Days.map((day, dayIdx) => {
                          const label = new Intl.DateTimeFormat(undefined, {
                            weekday: "narrow",
                            timeZone: "UTC",
                          }).format(new Date(`${day.date}T12:00:00.000Z`));
                          const cellBusy = busyKey === `${habit.id}:${day.date}`;
                          const isTodayCell =
                            dayIdx === habit.recent7Days.length - 1;

                          return (
                            <motion.button
                              key={day.date}
                              type="button"
                              whileTap={TACTILE_TAP}
                              disabled={cellBusy}
                              onClick={() =>
                                handleToggleDate(habit, day.date, day.completed)
                              }
                              title={`${day.date}: ${day.completed ? "Completed" : "Missed"}`}
                              aria-label={`${habit.name} on ${day.date}: ${day.completed ? "completed" : "not completed"}`}
                              aria-pressed={day.completed}
                              className={`flex h-9 w-8 cursor-pointer flex-col items-center justify-center rounded-lg border text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/70 ${
                                day.completed
                                  ? "border-emerald-600 bg-emerald-600 text-white shadow-2xs"
                                  : isTodayCell
                                    ? "border-brand/50 bg-surface text-ink hover:border-brand"
                                    : "border-line bg-subtle/70 text-ink-muted hover:border-line-strong hover:text-ink"
                              }`}
                            >
                              <span>{label}</span>
                            </motion.button>
                          );
                        })}
                      </div>

                      <div className="flex items-center gap-1">
                        <motion.button
                          type="button"
                          whileTap={TACTILE_TAP}
                          onClick={() => navigate(`/focus?habitId=${habit.id}`)}
                          title="Enter Focus Mode for this habit"
                          aria-label={`Focus on habit "${habit.name}"`}
                          className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-ink-muted transition-colors hover:bg-subtle hover:text-brand"
                        >
                          <Timer className="h-4 w-4" aria-hidden="true" />
                        </motion.button>
                        <button
                          type="button"
                          onClick={() => openEditModal(habit)}
                          aria-label={`Edit habit "${habit.name}"`}
                          className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-ink-muted transition-colors hover:bg-subtle hover:text-ink"
                        >
                          <Pencil className="h-4 w-4" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          disabled={busyKey === habit.id}
                          onClick={() => handleDelete(habit)}
                          aria-label={`Delete habit "${habit.name}"`}
                          className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-ink-muted transition-colors hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950/40 dark:hover:text-red-400"
                        >
                          <Trash2 className="h-4 w-4" aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  </ListRowMotion>
                );
              })}
            </AnimatePresence>
          </div>
        </ScrollReveal>
      )}

      {/* Create / Edit Habit Modal */}
      <Modal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title={editingHabit ? "Edit habit" : "Create habit"}
        description="Define a clear, repeatable daily or weekly commitment."
      >
        <form
          onSubmit={handleSubmit((values) => submitHabit(values, false))}
          className="space-y-4"
          noValidate
        >
          {formError && <ErrorBanner message={formError} />}

          <InputField
            label="Habit name"
            placeholder="Morning deep work review"
            error={errors.name?.message}
            {...register("name")}
          />

          <TextAreaField
            label="Description"
            rows={2}
            placeholder="Optional cue or minimum daily standard…"
            error={errors.description?.message}
            {...register("description")}
          />

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <SelectField
              label="Frequency"
              error={errors.frequency?.message}
              {...register("frequency")}
            >
              <option value="DAILY">Daily</option>
              <option value="WEEKLY">Weekly</option>
              <option value="MONTHLY">Monthly</option>
            </SelectField>

            <InputField
              label="Target per cycle"
              type="number"
              min={1}
              max={31}
              error={errors.target?.message}
              {...register("target")}
            />

            <InputField
              label="Daily minutes"
              type="number"
              min={1}
              max={480}
              error={errors.estimatedMinutes?.message}
              {...register("estimatedMinutes")}
            />
          </div>

          <fieldset className="space-y-2">
            <legend className="text-[13px] font-medium text-ink-secondary">
              Indicator color
            </legend>
            <div className="flex items-center gap-2.5">
              {HABIT_COLORS.map((hex) => (
                <button
                  key={hex}
                  type="button"
                  onClick={() => setValue("color", hex)}
                  aria-label={`Select color ${hex}`}
                  aria-pressed={selectedColor === hex}
                  className={`h-7 w-7 cursor-pointer rounded-full transition-transform ${
                    selectedColor === hex
                      ? "ring-2 ring-brand ring-offset-2 ring-offset-elevated"
                      : "hover:scale-105"
                  }`}
                  style={{ backgroundColor: hex }}
                />
              ))}
            </div>
          </fieldset>

          <PitfallsEditor
            items={pitfallsToAvoid}
            onChange={setPitfallsToAvoid}
            placeholder="e.g. Skipping on travel days or starting too late at night…"
          />

          <div className="flex flex-wrap items-center justify-end gap-2.5 border-t border-line pt-4">
            <Button variant="secondary" onClick={() => setModalOpen(false)}>
              Cancel
            </Button>
            <Button
              type="button"
              variant="secondary"
              loading={isSubmitting}
              onClick={handleSubmit((values) => submitHabit(values, true))}
            >
              <Timer className="h-4 w-4" aria-hidden="true" />
              Save &amp; Focus
            </Button>
            <Button type="submit" loading={isSubmitting}>
              {editingHabit ? "Save changes" : "Create habit"}
            </Button>
          </div>
        </form>
      </Modal>

      {/* AI Habit Routine Breakdown Modal */}
      <AiUniversalBreakdownModal
        open={aiBreakdownOpen}
        onClose={() => setAiBreakdownOpen(false)}
        contextType="habit"
        onApplyToHabit={(draft) => {
          openCreateModal(draft);
          toast.info("AI habit plan pre-filled", {
            description: "Review your routine and guardrails, then save.",
          });
        }}
        onCreateTasks={(count) => {
          toast.success("Supporting tasks created", {
            description: `Added ${count} habit setup ${count === 1 ? "task" : "tasks"} to Tasks.`,
            action: {
              label: "Open tasks",
              onClick: () => navigate("/tasks"),
            },
          });
        }}
      />
    </div>
  );
}
