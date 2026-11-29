import { Modal } from "./ui/Modal";
import { SHORTCUT_GROUPS } from "../utils/shortcuts";

interface ShortcutsHelpModalProps {
  open: boolean;
  onClose: () => void;
}

function KeyCombo({ keys }: { keys: string[] }) {
  return (
    <span className="inline-flex items-center gap-1">
      {keys.map((key, idx) => (
        <span key={`${key}-${idx}`} className="inline-flex items-center gap-1">
          {idx > 0 && (
            <span className="text-[11px] text-zinc-400 dark:text-zinc-500">
              {keys[0] === "G" ? "then" : "+"}
            </span>
          )}
          <kbd className="inline-flex min-w-[24px] items-center justify-center rounded-md border border-zinc-300 bg-zinc-100 px-1.5 py-0.5 font-mono text-[11px] font-medium text-zinc-700 shadow-2xs dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200">
            {key}
          </kbd>
        </span>
      ))}
    </span>
  );
}

export function ShortcutsHelpModal({ open, onClose }: ShortcutsHelpModalProps) {
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Keyboard shortcuts"
      description="Navigate FocusFlow and capture work without leaving the keyboard."
    >
      <div className="space-y-5">
        {SHORTCUT_GROUPS.map((group) => (
          <section key={group.title} className="space-y-2.5">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
              {group.title}
            </h3>
            <div className="divide-y divide-zinc-100 rounded-xl border border-zinc-200 bg-zinc-50/50 dark:divide-zinc-800 dark:border-zinc-800 dark:bg-zinc-950/50">
              {group.items.map((item) => (
                <div
                  key={item.description}
                  className="flex items-center justify-between gap-4 px-3.5 py-2.5"
                >
                  <span className="text-sm text-zinc-700 dark:text-zinc-200">
                    {item.description}
                  </span>
                  <div className="flex shrink-0 items-center gap-2">
                    <KeyCombo keys={item.keys} />
                    {item.altKeys && (
                      <>
                        <span className="text-xs text-zinc-400 dark:text-zinc-500">
                          or
                        </span>
                        <KeyCombo keys={item.altKeys} />
                      </>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </section>
        ))}

        <p className="text-xs text-zinc-500 dark:text-zinc-400">
          Tip: Single-key shortcuts (<kbd className="font-mono">N</kbd>,{" "}
          <kbd className="font-mono">G</kbd>, <kbd className="font-mono">?</kbd>)
          automatically pause while you are typing inside a form field. Press{" "}
          <kbd className="font-mono">Esc</kbd> to close any modal.
        </p>
      </div>
    </Modal>
  );
}
