import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import {
  AlertTriangle,
  CheckCircle2,
  Info,
  X,
  XCircle,
} from "lucide-react";
import {
  computeRemainingDuration,
  type ToastItem,
  type ToastVariant,
} from "../../utils/toastStore";
import { FOCUS_EASE, TACTILE_TAP } from "../motion/motionTokens";

interface ToastViewportProps {
  toasts: ToastItem[];
  onDismiss: (id: string) => void;
}

const VARIANT_META: Record<
  ToastVariant,
  {
    icon: typeof CheckCircle2;
    iconClass: string;
    barClass: string;
    role: "status" | "alert";
  }
> = {
  success: {
    icon: CheckCircle2,
    iconClass: "text-emerald-600 dark:text-emerald-400",
    barClass: "bg-emerald-500/75 dark:bg-emerald-400/75",
    role: "status",
  },
  info: {
    icon: Info,
    iconClass: "text-teal-700 dark:text-teal-400",
    barClass: "bg-teal-600/75 dark:bg-teal-400/75",
    role: "status",
  },
  warning: {
    icon: AlertTriangle,
    iconClass: "text-amber-600 dark:text-amber-400",
    barClass: "bg-amber-500/75 dark:bg-amber-400/75",
    role: "alert",
  },
  error: {
    icon: XCircle,
    iconClass: "text-red-600 dark:text-red-400",
    barClass: "bg-red-500/75 dark:bg-red-400/75",
    role: "alert",
  },
};

function ToastCard({
  toast,
  onDismiss,
}: {
  toast: ToastItem;
  onDismiss: (id: string) => void;
}) {
  const prefersReduced = useReducedMotion();
  const [paused, setPaused] = useState(false);
  const remainingRef = useRef<number>(toast.durationMs);
  const startedAtRef = useRef<number>(0);

  useEffect(() => {
    remainingRef.current = toast.durationMs;
  }, [toast.durationMs, toast.createdAt]);

  useEffect(() => {
    if (toast.durationMs <= 0 || paused) return;

    const remaining = remainingRef.current;
    if (remaining <= 0) {
      onDismiss(toast.id);
      return;
    }

    startedAtRef.current = Date.now();
    const timerId = window.setTimeout(() => {
      onDismiss(toast.id);
    }, remaining);

    return () => {
      window.clearTimeout(timerId);
      remainingRef.current = computeRemainingDuration(
        remainingRef.current,
        startedAtRef.current,
        Date.now(),
      );
    };
  }, [toast.id, toast.durationMs, toast.createdAt, paused, onDismiss]);

  const meta = VARIANT_META[toast.variant];
  const Icon = meta.icon;

  return (
    <motion.div
      layout="position"
      initial={prefersReduced ? { opacity: 0 } : { opacity: 0, y: -10, scale: 0.98 }}
      animate={prefersReduced ? { opacity: 1 } : { opacity: 1, y: 0, scale: 1 }}
      exit={prefersReduced ? { opacity: 0 } : { opacity: 0, y: -8, scale: 0.98 }}
      transition={{ duration: 0.18, ease: FOCUS_EASE }}
      role={meta.role}
      aria-live={meta.role === "alert" ? "assertive" : "polite"}
      data-testid="toast-item"
      data-toast-variant={toast.variant}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocusCapture={() => setPaused(true)}
      onBlurCapture={() => setPaused(false)}
      className="surface-elevated pointer-events-auto relative overflow-hidden rounded-xl backdrop-blur-sm"
    >
      <div className="flex items-start gap-3 px-4 py-3.5">
        <Icon
          className={`mt-0.5 h-4 w-4 shrink-0 ${meta.iconClass}`}
          aria-hidden="true"
        />

        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium leading-5 text-ink">
            {toast.title}
          </p>
          {toast.description && (
            <p className="mt-0.5 text-xs leading-4 text-ink-muted">
              {toast.description}
            </p>
          )}
          {toast.action && (
            <button
              type="button"
              onClick={() => {
                toast.action?.onClick();
                onDismiss(toast.id);
              }}
              className="mt-2 inline-flex cursor-pointer items-center text-xs font-medium text-brand transition-colors hover:text-brand-hover hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60 focus-visible:ring-offset-1"
            >
              {toast.action.label}
            </button>
          )}
        </div>

        <motion.button
          type="button"
          whileTap={TACTILE_TAP}
          onClick={() => onDismiss(toast.id)}
          aria-label={`Dismiss notification: ${toast.title}`}
          className="-mr-1 -mt-1 flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-ink-muted transition-colors hover:bg-subtle hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60"
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </motion.button>
      </div>

      {toast.durationMs > 0 && !prefersReduced && (
        <div aria-hidden="true" className="h-[2px] w-full bg-subtle">
          <motion.div
            key={`${toast.id}-${toast.createdAt}-${paused ? "paused" : "run"}`}
            initial={{ scaleX: paused ? undefined : 1 }}
            animate={paused ? undefined : { scaleX: 0 }}
            transition={{
              duration: toast.durationMs / 1000,
              ease: "linear",
            }}
            style={{ transformOrigin: "left" }}
            className={`h-full w-full ${meta.barClass}`}
          />
        </div>
      )}
    </motion.div>
  );
}

export function ToastViewport({ toasts, onDismiss }: ToastViewportProps) {
  return (
    <div
      aria-label="Notifications"
      data-testid="toast-viewport"
      className="pointer-events-none fixed inset-x-4 top-16 z-50 flex flex-col gap-2.5 sm:inset-x-auto sm:top-[68px] sm:right-6 sm:w-[360px]"
    >
      <AnimatePresence initial={false} mode="popLayout">
        {toasts.map((toast) => (
          <ToastCard key={toast.id} toast={toast} onDismiss={onDismiss} />
        ))}
      </AnimatePresence>
    </div>
  );
}
