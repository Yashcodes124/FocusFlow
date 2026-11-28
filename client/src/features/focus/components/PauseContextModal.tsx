import React, { useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { X } from "lucide-react";
import type {
  ContextSnapshotPayload,
  InterruptionPayload,
  InterruptionSource,
} from "../services/focusService";
import { Button } from "../../../components/ui/Button";
import { FOCUS_EASE, TACTILE_TAP } from "../../../components/motion/motionTokens";

export type PauseContextIntent = "pause" | "abandon";

export interface PauseContextSubmission {
  interruption?: InterruptionPayload;
  contextSnapshot?: ContextSnapshotPayload;
}

interface PauseContextModalProps {
  open: boolean;
  intent: PauseContextIntent;
  taskTitle: string | null;
  submitting?: boolean;
  onCancel: () => void;
  onSubmit: (payload: PauseContextSubmission) => Promise<void> | void;
}

const INTERRUPTION_CHIPS: Array<{
  source: InterruptionSource;
  label: string;
}> = [
  { source: "MEETING", label: "Meeting" },
  { source: "SLACK_OR_CHAT", label: "Chat Ping" },
  { source: "BLOCKER", label: "Blocker" },
  { source: "CONTEXT_SWITCH", label: "Context Switch" },
  { source: "FATIGUE", label: "Fatigue" },
  { source: "OTHER", label: "Other" },
];

export function PauseContextModal(props: PauseContextModalProps) {
  return (
    <AnimatePresence>
      {props.open && (
        <PauseContextModalDialog
          key="pause-context-backdrop"
          intent={props.intent}
          taskTitle={props.taskTitle}
          submitting={props.submitting}
          onCancel={props.onCancel}
          onSubmit={props.onSubmit}
        />
      )}
    </AnimatePresence>
  );
}

function PauseContextModalDialog({
  intent,
  taskTitle,
  submitting = false,
  onCancel,
  onSubmit,
}: Omit<PauseContextModalProps, "open">) {
  const [source, setSource] = useState<InterruptionSource | null>(null);
  const [note, setNote] = useState("");
  const [stoppedAt, setStoppedAt] = useState("");
  const [nextMicroStep, setNextMicroStep] = useState("");
  const [referenceUrl, setReferenceUrl] = useState("");
  const [validationError, setValidationError] = useState<string | null>(null);

  const stoppedAtInputRef = useRef<HTMLInputElement | null>(null);
  const noteInputRef = useRef<HTMLInputElement | null>(null);

  // Focus first relevant field on open
  useEffect(() => {
    const focusTimer = window.setTimeout(() => {
      if (taskTitle && stoppedAtInputRef.current) {
        stoppedAtInputRef.current.focus();
      } else {
        noteInputRef.current?.focus();
      }
    }, 40);

    return () => window.clearTimeout(focusTimer);
  }, [taskTitle]);

  const handleSkipSubmit = useCallback(() => {
    if (submitting) return;
    setValidationError(null);
    void onSubmit({});
  }, [onSubmit, submitting]);

  const handleFormSubmit = useCallback(
    (e?: React.FormEvent) => {
      e?.preventDefault();
      if (submitting) return;

      const trimmedNote = note.trim();
      const trimmedStopped = stoppedAt.trim();
      const trimmedNext = nextMicroStep.trim();
      const trimmedUrl = referenceUrl.trim();

      const hasAnyBreadcrumb =
        Boolean(trimmedStopped) || Boolean(trimmedNext) || Boolean(trimmedUrl);

      if (taskTitle && hasAnyBreadcrumb) {
        if (!trimmedStopped || !trimmedNext) {
          setValidationError(
            'Fill both "Where I stopped" and "Exact next micro-step" to save a breadcrumb, or clear both to skip.',
          );
          return;
        }
        if (trimmedUrl && !/^https?:\/\//i.test(trimmedUrl)) {
          setValidationError(
            "Reference URL must start with http:// or https://",
          );
          return;
        }
      }

      setValidationError(null);

      const payload: PauseContextSubmission = {};

      if (source) {
        payload.interruption = {
          source,
          ...(trimmedNote ? { note: trimmedNote } : {}),
        };
      } else if (trimmedNote) {
        payload.interruption = {
          source: "OTHER",
          note: trimmedNote,
        };
      }

      if (taskTitle && trimmedStopped && trimmedNext) {
        payload.contextSnapshot = {
          stoppedAt: trimmedStopped,
          nextMicroStep: trimmedNext,
          ...(trimmedUrl ? { referenceUrl: trimmedUrl } : {}),
        };
      }

      void onSubmit(payload);
    },
    [
      nextMicroStep,
      note,
      onSubmit,
      referenceUrl,
      source,
      stoppedAt,
      submitting,
      taskTitle,
    ],
  );

  // Keyboard-first shortcuts: Esc -> skip & pause/abandon immediately, Cmd/Ctrl+Enter -> save & submit
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        handleSkipSubmit();
      } else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        handleFormSubmit();
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleFormSubmit, handleSkipSubmit]);

  const isAbandon = intent === "abandon";
  const modalTitle = isAbandon
    ? "End focus session early?"
    : "Pause focus session";
  const modalDescription = isAbandon
    ? "Optionally log what interrupted you and leave a breadcrumb so resuming later takes seconds."
    : "Optionally tag why you stepped away and save where you stopped. Press Esc to skip.";

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.16, ease: FOCUS_EASE }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/45 p-4 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="pause-context-title"
      data-testid="pause-context-modal"
      onClick={(e: React.MouseEvent<HTMLDivElement>) => {
        if (e.target === e.currentTarget && !submitting) {
          onCancel();
        }
      }}
    >
      <motion.div
        key="pause-context-panel"
        initial={{ opacity: 0, y: 10, scale: 0.985 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: 6, scale: 0.99 }}
        transition={{ duration: 0.2, ease: FOCUS_EASE }}
        className="w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-xl border border-slate-200 bg-white p-6 shadow-xl dark:border-slate-800 dark:bg-slate-900"
      >
        <div className="mb-5 flex items-start justify-between gap-4">
          <div>
            <h2
              id="pause-context-title"
              className="text-lg font-semibold text-slate-900 dark:text-slate-100"
            >
              {modalTitle}
            </h2>
            <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
              {modalDescription}
            </p>
          </div>
              <motion.button
                type="button"
                whileTap={TACTILE_TAP}
                onClick={onCancel}
                disabled={submitting}
                aria-label="Keep focusing"
                className="flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-lg text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 disabled:opacity-50 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </motion.button>
            </div>

            <form onSubmit={handleFormSubmit} className="space-y-5">
              {/* Section 1: Interruption Quick Chips */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                    What interrupted this block?
                  </span>
                  <span className="text-xs text-slate-400 dark:text-slate-500">
                    Optional
                  </span>
                </div>

                <div
                  role="group"
                  aria-label="Interruption source"
                  className="flex flex-wrap gap-2"
                >
                  {INTERRUPTION_CHIPS.map((chip) => {
                    const selected = source === chip.source;
                    return (
                      <button
                        key={chip.source}
                        type="button"
                        aria-pressed={selected}
                        onClick={() =>
                          setSource((prev) =>
                            prev === chip.source ? null : chip.source,
                          )
                        }
                        className={`min-h-[34px] cursor-pointer rounded-lg border px-3 py-1.5 text-xs font-medium whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 ${
                          selected
                            ? "border-blue-600 bg-blue-50 text-blue-700 dark:border-blue-500 dark:bg-blue-950/50 dark:text-blue-300"
                            : "border-slate-200 bg-white text-slate-700 hover:border-slate-300 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-300 dark:hover:border-slate-600 dark:hover:bg-slate-800"
                        }`}
                      >
                        {chip.label}
                      </button>
                    );
                  })}
                </div>

                <div>
                  <label htmlFor="pause-interruption-note" className="sr-only">
                    Interruption note
                  </label>
                  <input
                    ref={noteInputRef}
                    id="pause-interruption-note"
                    type="text"
                    maxLength={500}
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                    placeholder="Short note (optional) — e.g. quick deploy question"
                    className="min-h-[38px] w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:placeholder:text-slate-500"
                  />
                </div>
              </div>

              {/* Section 2: Task Context Breadcrumb (only when a task is linked) */}
              {taskTitle && (
                <div className="space-y-3 border-t border-slate-200 pt-4 dark:border-slate-800">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                      Context breadcrumb
                    </span>
                    <span className="truncate text-xs text-slate-500 dark:text-slate-400">
                      {taskTitle}
                    </span>
                  </div>

                  <div className="space-y-1">
                    <label
                      htmlFor="context-stopped-at"
                      className="block text-xs font-medium text-slate-600 dark:text-slate-400"
                    >
                      Where I stopped
                    </label>
                    <input
                      ref={stoppedAtInputRef}
                      id="context-stopped-at"
                      type="text"
                      maxLength={500}
                      value={stoppedAt}
                      onChange={(e) => {
                        setStoppedAt(e.target.value);
                        if (validationError) setValidationError(null);
                      }}
                      placeholder="e.g. Finished validation schema in focus.validator.ts"
                      className="min-h-[38px] w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:placeholder:text-slate-500"
                    />
                  </div>

                  <div className="space-y-1">
                    <label
                      htmlFor="context-next-step"
                      className="block text-xs font-medium text-slate-600 dark:text-slate-400"
                    >
                      Exact next micro-step
                    </label>
                    <input
                      id="context-next-step"
                      type="text"
                      maxLength={500}
                      value={nextMicroStep}
                      onChange={(e) => {
                        setNextMicroStep(e.target.value);
                        if (validationError) setValidationError(null);
                      }}
                      placeholder="e.g. Add 409 conflict unit test and run vitest"
                      className="min-h-[38px] w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:placeholder:text-slate-500"
                    />
                  </div>

                  <div className="space-y-1">
                    <label
                      htmlFor="context-reference-url"
                      className="block text-xs font-medium text-slate-600 dark:text-slate-400"
                    >
                      Reference URL{" "}
                      <span className="font-normal text-slate-400 dark:text-slate-500">
                        (optional)
                      </span>
                    </label>
                    <input
                      id="context-reference-url"
                      type="url"
                      maxLength={2048}
                      value={referenceUrl}
                      onChange={(e) => {
                        setReferenceUrl(e.target.value);
                        if (validationError) setValidationError(null);
                      }}
                      placeholder="https://github.com/org/repo/pull/42"
                      className="min-h-[38px] w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:placeholder:text-slate-500"
                    />
                  </div>
                </div>
              )}

              {validationError && (
                <p
                  role="alert"
                  className="text-xs font-medium text-red-600 dark:text-red-400"
                >
                  {validationError}
                </p>
              )}

              {/* Actions */}
              <div className="flex flex-col-reverse gap-3 border-t border-slate-200 pt-4 sm:flex-row sm:items-center sm:justify-between dark:border-slate-800">
                <span className="text-xs text-slate-400 dark:text-slate-500">
                  Enter to save · Esc to skip
                </span>

                <div className="flex items-center justify-end gap-2">
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    disabled={submitting}
                    onClick={handleSkipSubmit}
                    data-testid="pause-context-skip-btn"
                  >
                    {isAbandon ? "Skip & End Early" : "Skip & Pause"}
                  </Button>
                  <Button
                    type="submit"
                    variant={isAbandon ? "danger" : "primary"}
                    size="sm"
                    loading={submitting}
                    data-testid="pause-context-submit-btn"
                  >
                    {isAbandon ? "End early" : "Save & Pause"}
                  </Button>
                </div>
              </div>
            </form>
      </motion.div>
    </motion.div>
  );
}
