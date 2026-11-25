import { useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Clock,
  Sparkles,
} from "lucide-react";
import { taskService } from "../features/tasks/services/taskService";
import type {
  AiBreakdownContextType,
  AiUniversalBreakdownResponse,
  TaskPriority,
} from "../features/tasks/types";
import { extractApiErrorMessage } from "../lib/api";
import { Modal } from "./ui/Modal";
import { Button } from "./ui/Button";
import { ErrorBanner } from "./ui/States";
import { FOCUS_EASE, TACTILE_TAP } from "./motion/motionTokens";

interface AiUniversalBreakdownModalProps {
  open: boolean;
  onClose: () => void;
  contextType: AiBreakdownContextType;
  initialPrompt?: string;
  targetMinutes?: number;
  onCreateTasks?: (count: number) => Promise<void> | void;
  onApplyToHabit?: (draft: {
    name: string;
    description: string;
    pitfallsToAvoid: string[];
  }) => void;
  onApplyFocusPlan?: (plan: AiUniversalBreakdownResponse) => void;
}

const CONTEXT_META: Record<
  AiBreakdownContextType,
  {
    title: string;
    description: string;
    inputLabel: string;
    placeholder: string;
    ctaLabel: string;
  }
> = {
  task: {
    title: "AI Task Breakdown",
    description: "Turn a complex task into sequenced steps and common mistakes to avoid.",
    inputLabel: "What task do you want to break down?",
    placeholder: "e.g. Ship onboarding analytics dashboard with export support",
    ctaLabel: "Generate breakdown",
  },
  habit: {
    title: "AI Habit Routine Breakdown",
    description:
      "Design a repeatable micro-routine and identify distractions that usually derail it.",
    inputLabel: "Describe the habit you want to build",
    placeholder: "e.g. Read 25 pages of technical books every evening without scrolling",
    ctaLabel: "Build habit plan",
  },
  note: {
    title: "AI Note Breakdown",
    description:
      "Turn unstructured notes into concrete, prioritized tasks and guardrails.",
    inputLabel: "Note content to break down",
    placeholder: "Paste or refine the note you want turned into an action plan…",
    ctaLabel: "Break down note",
  },
  focus: {
    title: "AI Focus Session Breakdown",
    description:
      "Split your upcoming deep-work block into timed mini-sprints with focus guardrails.",
    inputLabel: "What are you aiming to accomplish in this focus block?",
    placeholder: "e.g. Draft architecture RFC and resolve open database migration questions",
    ctaLabel: "Plan focus sprints",
  },
};

function mapPriority(value: "low" | "medium" | "high"): TaskPriority {
  if (value === "high") return "HIGH";
  if (value === "low") return "LOW";
  return "MEDIUM";
}

export function AiUniversalBreakdownModal(props: AiUniversalBreakdownModalProps) {
  const meta = CONTEXT_META[props.contextType];

  return (
    <Modal
      open={props.open}
      onClose={props.onClose}
      title={meta.title}
      description={meta.description}
      maxWidthClass="max-w-2xl"
    >
      {props.open ? (
        <AiUniversalBreakdownBody
          key={`${props.contextType}:${props.initialPrompt ?? ""}`}
          {...props}
        />
      ) : null}
    </Modal>
  );
}

function AiUniversalBreakdownBody({
  onClose,
  contextType,
  initialPrompt = "",
  targetMinutes,
  onCreateTasks,
  onApplyToHabit,
  onApplyFocusPlan,
}: AiUniversalBreakdownModalProps) {
  const meta = CONTEXT_META[contextType];
  const [prompt, setPrompt] = useState(initialPrompt);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<AiUniversalBreakdownResponse | null>(
    null,
  );
  const [selectedIndexes, setSelectedIndexes] = useState<number[]>([]);

  const handleGenerate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (prompt.trim().length < 4) {
      setError("Please enter at least 4 characters to generate a breakdown.");
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const data = await taskService.aiBreakdown({
        contextType,
        prompt: prompt.trim(),
        ...(targetMinutes ? { targetMinutes } : {}),
      });
      setResult(data);
      setSelectedIndexes(data.steps.map((_, idx) => idx));
    } catch (err) {
      setError(
        extractApiErrorMessage(err, "Could not generate an AI breakdown right now."),
      );
    } finally {
      setLoading(false);
    }
  };

  const toggleStep = (idx: number) => {
    setSelectedIndexes((prev) =>
      prev.includes(idx) ? prev.filter((item) => item !== idx) : [...prev, idx],
    );
  };

  const handleAddSelectedAsTasks = async () => {
    if (!result || selectedIndexes.length === 0) return;
    setSaving(true);
    setError(null);
    try {
      const tasksToCreate = selectedIndexes
        .map((idx) => result.steps[idx])
        .filter((step): step is NonNullable<typeof step> => Boolean(step))
        .map((step) => ({
          title: step.title,
          description: step.description || null,
          priority: mapPriority(step.priority),
          status: "TODO" as const,
          estimatedMinutes: step.estimatedMinutes,
          pitfallsToAvoid: result.suggestedPitfallsToAvoid,
          isImportant: step.priority === "high",
        }));
      await taskService.createBulk(tasksToCreate);
      await onCreateTasks?.(tasksToCreate.length);
      onClose();
    } catch (err) {
      setError(extractApiErrorMessage(err, "Could not save tasks from breakdown."));
    } finally {
      setSaving(false);
    }
  };

  const handleApplyHabit = () => {
    if (!result || !onApplyToHabit) return;
    const summarySteps = result.steps
      .map((s, idx) => `${idx + 1}. ${s.title} (${s.estimatedMinutes}m)`)
      .join("\n");
    onApplyToHabit({
      name: prompt.trim().slice(0, 96),
      description: `${result.strategySummary}\n${summarySteps}`.slice(0, 490),
      pitfallsToAvoid: result.suggestedPitfallsToAvoid,
    });
    onClose();
  };

  const handleApplyFocus = () => {
    if (!result || !onApplyFocusPlan) return;
    onApplyFocusPlan(result);
    onClose();
  };

  return (
    <div className="space-y-5">
        {error && <ErrorBanner message={error} />}

        <form onSubmit={handleGenerate} className="space-y-3">
          <label
            htmlFor="ai-universal-prompt"
            className="block text-sm font-medium text-slate-700 dark:text-slate-200"
          >
            {meta.inputLabel}
          </label>
          <textarea
            id="ai-universal-prompt"
            rows={contextType === "note" ? 5 : 3}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder={meta.placeholder}
            className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
          />

          <div className="flex items-center justify-end gap-2">
            <Button type="button" variant="secondary" size="sm" onClick={onClose}>
              Close
            </Button>
            <Button type="submit" size="sm" loading={loading}>
              <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
              {result ? "Regenerate" : meta.ctaLabel}
            </Button>
          </div>
        </form>

        <AnimatePresence mode="wait">
          {result && (
            <motion.div
              key={result.strategySummary}
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              transition={{ duration: 0.2, ease: FOCUS_EASE }}
              className="space-y-4 border-t border-slate-200 pt-4 dark:border-slate-800"
            >
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3.5 text-sm text-slate-700 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-200">
                <p className="text-xs font-medium uppercase tracking-wide text-slate-500 dark:text-slate-400">
                  Strategy
                </p>
                <p className="mt-1">{result.strategySummary}</p>
              </div>

              <div className="space-y-2">
                <p className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                  Recommended steps ({result.steps.length})
                </p>
                <div className="divide-y divide-slate-200 overflow-hidden rounded-lg border border-slate-200 bg-white dark:divide-slate-800 dark:border-slate-800 dark:bg-slate-900">
                  {result.steps.map((step, idx) => {
                    const checked = selectedIndexes.includes(idx);
                    return (
                      <div
                        key={`${step.title}-${idx}`}
                        className="flex items-start gap-3 px-3.5 py-3"
                      >
                        <motion.button
                          type="button"
                          whileTap={TACTILE_TAP}
                          onClick={() => toggleStep(idx)}
                          aria-label={`Select step "${step.title}"`}
                          aria-pressed={checked}
                          className={`mt-0.5 flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded border transition-colors ${
                            checked
                              ? "border-blue-600 bg-blue-600 text-white"
                              : "border-slate-300 bg-white dark:border-slate-600 dark:bg-slate-900"
                          }`}
                        >
                          {checked && (
                            <Check className="h-3.5 w-3.5" aria-hidden="true" />
                          )}
                        </motion.button>
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                              {step.title}
                            </p>
                            <span className="inline-flex items-center gap-1 font-mono text-xs tabular-nums text-slate-500 dark:text-slate-400">
                              <Clock className="h-3 w-3" aria-hidden="true" />
                              {step.estimatedMinutes}m · {step.priority}
                            </span>
                          </div>
                          {step.description && (
                            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                              {step.description}
                            </p>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {result.suggestedPitfallsToAvoid.length > 0 && (
                <div className="space-y-1.5 rounded-lg border border-amber-200 bg-amber-50/70 p-3.5 dark:border-amber-900/60 dark:bg-amber-950/30">
                  <p className="flex items-center gap-1.5 text-xs font-semibold text-amber-900 dark:text-amber-200">
                    <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                    Mistakes to avoid
                  </p>
                  <ul className="list-disc space-y-1 pl-4 text-xs text-amber-900/90 dark:text-amber-100/90">
                    {result.suggestedPitfallsToAvoid.map((pitfall, idx) => (
                      <li key={idx}>{pitfall}</li>
                    ))}
                  </ul>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-200 pt-3 dark:border-slate-800">
                {contextType === "habit" && onApplyToHabit && (
                  <Button size="sm" variant="secondary" onClick={handleApplyHabit}>
                    <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                    Pre-fill habit &amp; guardrails
                  </Button>
                )}
                {contextType === "focus" && onApplyFocusPlan && (
                  <Button size="sm" onClick={handleApplyFocus}>
                    <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                    Use sprint checklist in Focus
                  </Button>
                )}
                {(contextType === "note" ||
                  contextType === "habit" ||
                  contextType === "task") && (
                  <Button
                    size="sm"
                    loading={saving}
                    disabled={selectedIndexes.length === 0}
                    onClick={handleAddSelectedAsTasks}
                  >
                    Add {selectedIndexes.length} selected as tasks
                  </Button>
                )}
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
  );
}
