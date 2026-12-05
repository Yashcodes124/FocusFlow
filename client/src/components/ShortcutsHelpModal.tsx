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
            <span className="text-[11px] text-ink-muted">
              {keys[0] === "G" ? "then" : "+"}
            </span>
          )}
          <kbd className="inline-flex min-w-[24px] items-center justify-center rounded-md border border-line-strong bg-surface px-1.5 py-0.5 font-mono text-[11px] font-medium text-ink shadow-2xs">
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
          <section key={group.title} className="space-y-2">
            <h3 className="text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-muted">
              {group.title}
            </h3>
            <div className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-subtle/40">
              {group.items.map((item) => (
                <div
                  key={item.description}
                  className="flex items-center justify-between gap-4 px-3.5 py-2.5"
                >
                  <span className="text-sm text-ink-secondary">
                    {item.description}
                  </span>
                  <div className="flex shrink-0 items-center gap-2">
                    <KeyCombo keys={item.keys} />
                    {item.altKeys && (
                      <>
                        <span className="text-xs text-ink-muted">or</span>
                        <KeyCombo keys={item.altKeys} />
                      </>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </section>
        ))}

        <p className="text-xs leading-relaxed text-ink-muted">
          Tip: Single-key shortcuts (<kbd className="font-mono text-ink">N</kbd>,{" "}
          <kbd className="font-mono text-ink">G</kbd>,{" "}
          <kbd className="font-mono text-ink">?</kbd>) automatically pause while
          you are typing inside a form field. Press{" "}
          <kbd className="font-mono text-ink">Esc</kbd> to close any modal.
        </p>
      </div>
    </Modal>
  );
}
