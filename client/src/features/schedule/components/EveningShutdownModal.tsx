import { useCallback, useEffect, useMemo, useState } from "react";
import { Check, Copy, MoonStar } from "lucide-react";
import {
  scheduleService,
  type EveningRitualDataDTO,
} from "../services/scheduleService";
import { extractApiErrorMessage } from "../../../lib/api";
import { useToast } from "../../../context/toastContextValue";
import { Modal } from "../../../components/ui/Modal";
import { Button } from "../../../components/ui/Button";
import { ErrorBanner } from "../../../components/ui/States";

interface EveningShutdownModalProps {
  open: boolean;
  onClose: () => void;
}

const INTERRUPTION_LABELS: Record<string, string> = {
  MEETING: "Meetings",
  SLACK_OR_CHAT: "Slack / Chat",
  BLOCKER: "Blockers",
  CONTEXT_SWITCH: "Context Switches",
  FATIGUE: "Fatigue",
  OTHER: "Other",
};

async function copyTextSafely(value: string): Promise<boolean> {
  try {
    if (
      navigator.clipboard &&
      typeof navigator.clipboard.writeText === "function"
    ) {
      await navigator.clipboard.writeText(value);
      return true;
    }
  } catch {
    // Fallback below for iframe / restricted Clipboard API contexts
  }
  try {
    const textarea = document.createElement("textarea");
    textarea.value = value;
    textarea.setAttribute("readonly", "");
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    textarea.style.pointerEvents = "none";
    document.body.appendChild(textarea);
    textarea.focus();
    textarea.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

export function EveningShutdownModal({
  open,
  onClose,
}: EveningShutdownModalProps) {
  const toast = useToast();
  const [data, setData] = useState<EveningRitualDataDTO | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const loadEvening = useCallback(async () => {
    setError(null);
    try {
      const result = await scheduleService.getEveningRitual();
      setData(result);
    } catch (err) {
      setError(extractApiErrorMessage(err, "Failed to load evening summary."));
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    let active = true;
    scheduleService
      .getEveningRitual()
      .then((result) => {
        if (!active) return;
        setData(result);
        setError(null);
        setCopied(false);
      })
      .catch((err) => {
        if (!active) return;
        setError(extractApiErrorMessage(err, "Failed to load evening summary."));
      });
    return () => {
      active = false;
    };
  }, [open]);

  const sortedInterruptions = useMemo(() => {
    if (!data) return [];
    return Object.entries(data.interruptionBreakdown)
      .filter(([, count]) => count > 0)
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }, [data]);

  const maxInterruption = sortedInterruptions[0]?.[1] ?? 1;

  const handleCopyMarkdown = async () => {
    if (!data?.markdownSummary) return;
    const ok = await copyTextSafely(data.markdownSummary);
    if (ok) {
      setCopied(true);
      toast.success("Daily standup copied", {
        description: "Markdown summary is ready to paste.",
      });
      window.setTimeout(() => setCopied(false), 2400);
    } else {
      toast.error("Could not copy to clipboard");
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Evening Shutdown"
      description="Wrap up today's work log, inspect interruption patterns, and copy your standup update."
      maxWidthClass="max-w-2xl"
    >
      <div className="space-y-5" data-testid="evening-shutdown-modal">
        {error && <ErrorBanner message={error} onRetry={loadEvening} />}

        {!data && !error ? (
          <div className="space-y-3 py-4" aria-label="Loading evening summary">
            <div className="grid grid-cols-3 gap-3">
              <div className="h-20 animate-pulse rounded-lg bg-zinc-100 dark:bg-zinc-800" />
              <div className="h-20 animate-pulse rounded-lg bg-zinc-100 dark:bg-zinc-800" />
              <div className="h-20 animate-pulse rounded-lg bg-zinc-100 dark:bg-zinc-800" />
            </div>
            <div className="h-32 animate-pulse rounded-lg bg-zinc-100 dark:bg-zinc-800" />
          </div>
        ) : data ? (
          <>
            {/* Key Metrics Strip */}
            <div className="grid grid-cols-1 gap-px overflow-hidden rounded-lg border border-zinc-200 bg-zinc-200 sm:grid-cols-3 dark:border-zinc-800 dark:bg-zinc-800">
              <div className="bg-white p-3.5 dark:bg-zinc-900">
                <p className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
                  Pomodoros (Actual / Planned)
                </p>
                <p className="mt-1 font-mono text-xl font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
                  {data.completedPomodoros} / {data.plannedPomodoros}
                </p>
                <p className="mt-0.5 font-mono text-xs tabular-nums text-zinc-500 dark:text-zinc-400">
                  {data.focusMinutes} min focused
                </p>
              </div>

              <div className="bg-white p-3.5 dark:bg-zinc-900">
                <p className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
                  Completed Tasks
                </p>
                <p className="mt-1 font-mono text-xl font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
                  {data.completedTasksCount}
                </p>
                <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
                  {data.openTodayTasksCount} open remaining
                </p>
              </div>

              <div className="bg-white p-3.5 dark:bg-zinc-900">
                <p className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
                  Habit Streak Progress
                </p>
                <p className="mt-1 font-mono text-xl font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
                  {data.habitsCompletedCount} / {data.habitsTotalCount}
                </p>
                <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
                  {data.habitsTotalCount > 0
                    ? `${Math.round((data.habitsCompletedCount / data.habitsTotalCount) * 100)}% daily habits done`
                    : "No daily habits yet"}
                </p>
              </div>
            </div>

            {/* Top Interruption Culprits */}
            <div>
              <h3 className="mb-2 text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                Top Interruption Culprits
              </h3>
              {sortedInterruptions.length === 0 ? (
                <div className="flex items-center gap-2 rounded-lg border border-zinc-200 bg-zinc-50/70 px-3.5 py-3 text-xs text-zinc-600 dark:border-zinc-800 dark:bg-zinc-950/40 dark:text-zinc-400">
                  <MoonStar
                    className="h-4 w-4 text-emerald-600 dark:text-emerald-400"
                    aria-hidden="true"
                  />
                  <span>Zero interruptions logged today — strong deep-work protection.</span>
                </div>
              ) : (
                <ul className="space-y-2 rounded-lg border border-zinc-200 bg-white p-3.5 dark:border-zinc-800 dark:bg-zinc-950/40">
                  {sortedInterruptions.map(([source, count]) => {
                    const widthPct = Math.max(
                      12,
                      Math.round((count / maxInterruption) * 100),
                    );
                    return (
                      <li key={source} className="space-y-1">
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-medium text-zinc-800 dark:text-zinc-200">
                            {INTERRUPTION_LABELS[source] ?? source}
                          </span>
                          <span className="font-mono font-semibold tabular-nums text-zinc-600 dark:text-zinc-400">
                            {count}
                          </span>
                        </div>
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-100 dark:bg-zinc-800">
                          <div
                            className="h-full rounded-full bg-amber-500 dark:bg-amber-400"
                            style={{ width: `${widthPct}%` }}
                          />
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>

            {/* Markdown Daily Standup Preview */}
            <div>
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                  Daily Work Log (Markdown)
                </h3>
                <Button
                  size="sm"
                  variant={copied ? "secondary" : "primary"}
                  onClick={handleCopyMarkdown}
                  data-testid="copy-standup-markdown-btn"
                >
                  {copied ? (
                    <>
                      <Check className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                      Copied to clipboard
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                      Copy Daily Standup (Markdown)
                    </>
                  )}
                </Button>
              </div>
              <pre
                data-testid="evening-markdown-preview"
                className="max-h-48 overflow-auto rounded-lg border border-zinc-200 bg-zinc-50 p-3.5 font-mono text-xs leading-relaxed whitespace-pre-wrap text-zinc-800 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-200"
              >
                {data.markdownSummary}
              </pre>
            </div>

            <div className="flex justify-end pt-1">
              <Button variant="secondary" onClick={onClose}>
                Done for today
              </Button>
            </div>
          </>
        ) : null}
      </div>
    </Modal>
  );
}
