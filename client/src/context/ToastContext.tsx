import React, { useCallback, useMemo, useState } from "react";
import {
  clearToasts,
  dismissToast,
  enqueueToast,
  type ToastInput,
  type ToastItem,
} from "../utils/toastStore";
import {
  ToastContext,
  type ToastApi,
  type ToastShorthandOptions,
} from "./toastContextValue";
import { ToastViewport } from "../components/ui/ToastViewport";

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const notify = useCallback((input: ToastInput): string => {
    let createdId = input.id ?? "";
    setToasts((prev) => {
      const { next, toast } = enqueueToast(prev, input);
      createdId = toast.id;
      return next;
    });
    return createdId;
  }, []);

  const dismiss = useCallback((id: string) => {
    setToasts((prev) => dismissToast(prev, id));
  }, []);

  const clear = useCallback(() => {
    setToasts(clearToasts());
  }, []);

  const value = useMemo<ToastApi>(
    () => ({
      notify,
      success: (title: string, options?: ToastShorthandOptions) =>
        notify({ ...options, title, variant: "success" }),
      info: (title: string, options?: ToastShorthandOptions) =>
        notify({ ...options, title, variant: "info" }),
      warning: (title: string, options?: ToastShorthandOptions) =>
        notify({ ...options, title, variant: "warning" }),
      error: (title: string, options?: ToastShorthandOptions) =>
        notify({ ...options, title, variant: "error" }),
      dismiss,
      clear,
    }),
    [notify, dismiss, clear],
  );

  return (
    <ToastContext.Provider value={value}>
      {children}
      <ToastViewport toasts={toasts} onDismiss={dismiss} />
    </ToastContext.Provider>
  );
}
