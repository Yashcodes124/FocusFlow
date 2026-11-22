export type ToastVariant = "success" | "info" | "warning" | "error";

export interface ToastAction {
  label: string;
  onClick: () => void;
}

export interface ToastInput {
  id?: string;
  title: string;
  description?: string;
  variant?: ToastVariant;
  /** Auto-dismiss duration in milliseconds. Set to 0 to persist until dismissed manually. */
  durationMs?: number;
  action?: ToastAction;
}

export interface ToastItem {
  id: string;
  title: string;
  description?: string;
  variant: ToastVariant;
  durationMs: number;
  createdAt: number;
  action?: ToastAction;
}

export const MAX_VISIBLE_TOASTS = 4;

export const DEFAULT_TOAST_DURATION_MS: Record<ToastVariant, number> = {
  success: 3600,
  info: 3600,
  warning: 4800,
  error: 5500,
};

let fallbackCounter = 0;

export function createToastId(now = Date.now()): string {
  fallbackCounter = (fallbackCounter + 1) % 100000;
  return `toast_${now}_${fallbackCounter}`;
}

export function normalizeToast(
  input: ToastInput,
  now = Date.now(),
): ToastItem {
  const variant: ToastVariant = input.variant ?? "info";
  const rawDuration =
    input.durationMs === undefined
      ? DEFAULT_TOAST_DURATION_MS[variant]
      : input.durationMs;
  const durationMs = Number.isFinite(rawDuration)
    ? Math.max(0, Math.round(rawDuration))
    : DEFAULT_TOAST_DURATION_MS[variant];

  const title = input.title.trim() || "Notification";
  const description = input.description?.trim() || undefined;

  return {
    id: input.id?.trim() || createToastId(now),
    title,
    description,
    variant,
    durationMs,
    createdAt: now,
    action: input.action,
  };
}

/**
 * Adds a toast to the queue. If a toast with the same ID already exists, it is
 * updated in place and moved to the newest end. Enforces a maximum stack size
 * by evicting the oldest non-matching entries first.
 */
export function enqueueToast(
  queue: ToastItem[],
  input: ToastInput,
  maxVisible = MAX_VISIBLE_TOASTS,
  now = Date.now(),
): { next: ToastItem[]; toast: ToastItem } {
  const toast = normalizeToast(input, now);
  const filtered = queue.filter((item) => item.id !== toast.id);
  const combined = [...filtered, toast];
  const cap = Math.max(1, maxVisible);
  const next =
    combined.length > cap ? combined.slice(combined.length - cap) : combined;
  return { next, toast };
}

export function dismissToast(queue: ToastItem[], id: string): ToastItem[] {
  return queue.filter((item) => item.id !== id);
}

export function clearToasts(): ToastItem[] {
  return [];
}

/**
 * Computes remaining auto-dismiss time in ms when pausing/resuming a toast timer on hover.
 */
export function computeRemainingDuration(
  remainingMs: number,
  startedAtMs: number,
  nowMs: number,
): number {
  const elapsed = Math.max(0, nowMs - startedAtMs);
  return Math.max(0, remainingMs - elapsed);
}
