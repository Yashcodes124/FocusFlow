import { createContext, useContext } from "react";
import type { ToastInput, ToastVariant } from "../utils/toastStore";

export type ToastShorthandOptions = Omit<ToastInput, "title" | "variant">;

export interface ToastApi {
  notify: (input: ToastInput) => string;
  success: (title: string, options?: ToastShorthandOptions) => string;
  info: (title: string, options?: ToastShorthandOptions) => string;
  warning: (title: string, options?: ToastShorthandOptions) => string;
  error: (title: string, options?: ToastShorthandOptions) => string;
  dismiss: (id: string) => void;
  clear: () => void;
}

export interface ToastShortcutHelper {
  (title: string, variant: ToastVariant, options?: ToastShorthandOptions): string;
}

export const ToastContext = createContext<ToastApi | null>(null);

export function useToast(): ToastApi {
  const ctx = useContext(ToastContext);
  if (!ctx) {
    throw new Error("useToast must be used within a ToastProvider");
  }
  return ctx;
}
