import { useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { AlertTriangle, Plus, X } from "lucide-react";
import { FOCUS_EASE, TACTILE_TAP } from "./motion/motionTokens";

interface PitfallsEditorProps {
  items: string[];
  onChange: (next: string[]) => void;
  label?: string;
  helperText?: string;
  placeholder?: string;
  maxItems?: number;
}

const SUGGESTION_CHIPS = [
  "Checking phone or Slack mid-session",
  "Switching tabs before finishing one milestone",
  "Perfectionism on the first draft",
  "Skipping a short warm-up outline",
];

export function PitfallsEditor({
  items,
  onChange,
  label = "Previous mistakes to avoid (optional)",
  helperText = "List past distractions or slip-ups so Focus Mode reminds you before they interrupt you.",
  placeholder = "e.g. Opening email before finishing the outline…",
  maxItems = 10,
}: PitfallsEditorProps) {
  const [draft, setDraft] = useState("");
  const [inputError, setInputError] = useState<string | null>(null);

  const addItem = (rawValue: string) => {
    const trimmed = rawValue.trim();
    if (!trimmed) return;
    if (items.length >= maxItems) {
      setInputError(`You can list up to ${maxItems} reminders.`);
      return;
    }
    if (trimmed.length > 160) {
      setInputError("Keep each reminder under 160 characters.");
      return;
    }
    if (items.some((existing) => existing.toLowerCase() === trimmed.toLowerCase())) {
      setInputError("Already listed.");
      return;
    }
    setInputError(null);
    onChange([...items, trimmed]);
    setDraft("");
  };

  const removeItem = (index: number) => {
    setInputError(null);
    onChange(items.filter((_, idx) => idx !== index));
  };

  const unusedSuggestions = SUGGESTION_CHIPS.filter(
    (chip) => !items.some((item) => item.toLowerCase() === chip.toLowerCase()),
  ).slice(0, 3);

  return (
    <div className="space-y-2.5 rounded-lg border border-zinc-200 bg-zinc-50/70 p-3.5 dark:border-zinc-800 dark:bg-zinc-950/50">
      <div className="flex items-start justify-between gap-2">
        <div>
          <label className="flex items-center gap-1.5 text-sm font-medium text-zinc-800 dark:text-zinc-200">
            <AlertTriangle
              className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400"
              aria-hidden="true"
            />
            {label}
          </label>
          <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
            {helperText}
          </p>
        </div>
        <span className="shrink-0 font-mono text-xs tabular-nums text-zinc-400">
          {items.length}/{maxItems}
        </span>
      </div>

      <div className="flex gap-2">
        <input
          type="text"
          value={draft}
          onChange={(e) => {
            setDraft(e.target.value);
            if (inputError) setInputError(null);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              addItem(draft);
            }
          }}
          placeholder={placeholder}
          aria-label="Add a previous mistake to avoid"
          maxLength={160}
          className="min-h-[38px] flex-1 rounded-lg border border-zinc-200 bg-white px-3 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-teal-700 focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
        />
        <motion.button
          type="button"
          whileTap={TACTILE_TAP}
          disabled={!draft.trim() || items.length >= maxItems}
          onClick={() => addItem(draft)}
          className="inline-flex min-h-[38px] shrink-0 cursor-pointer items-center gap-1 rounded-lg border border-zinc-200 bg-white px-3 text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-100 disabled:cursor-not-allowed disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
        >
          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
          Add
        </motion.button>
      </div>

      {inputError && (
        <p role="alert" className="text-xs text-red-600 dark:text-red-400">
          {inputError}
        </p>
      )}

      {items.length > 0 && (
        <ul className="space-y-1.5 pt-0.5">
          <AnimatePresence initial={false}>
            {items.map((item, idx) => (
              <motion.li
                key={`${item}-${idx}`}
                initial={{ opacity: 0, y: 4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, height: 0 }}
                transition={{ duration: 0.16, ease: FOCUS_EASE }}
                className="flex items-center justify-between gap-2 rounded-md border border-zinc-200 bg-white px-2.5 py-1.5 text-xs text-zinc-700 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200"
              >
                <span className="min-w-0 flex-1 break-words">{item}</span>
                <button
                  type="button"
                  onClick={() => removeItem(idx)}
                  aria-label={`Remove "${item}"`}
                  className="flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded text-zinc-400 hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950/40 dark:hover:text-red-400"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </motion.li>
            ))}
          </AnimatePresence>
        </ul>
      )}

      {items.length < maxItems && unusedSuggestions.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
          <span className="text-[11px] text-zinc-400">Quick add:</span>
          {unusedSuggestions.map((chip) => (
            <button
              key={chip}
              type="button"
              onClick={() => addItem(chip)}
              className="cursor-pointer rounded border border-zinc-200 bg-white px-2 py-0.5 text-[11px] text-zinc-600 transition-colors hover:border-teal-300 hover:text-teal-800 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300"
            >
              + {chip}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
