import React from "react";
import { motion, type HTMLMotionProps } from "framer-motion";
import { FOCUS_EASE, TACTILE_TAP } from "../motion/motionTokens";

export type ButtonVariant = "primary" | "accent" | "secondary" | "ghost" | "danger";
export type ButtonSize = "sm" | "md" | "lg";

export interface ButtonProps
  extends Omit<HTMLMotionProps<"button">, "children"> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  children?: React.ReactNode;
}

const variantClasses: Record<ButtonVariant, string> = {
  primary:
    "bg-zinc-900 text-white shadow-2xs hover:bg-zinc-800 active:bg-zinc-950 dark:bg-zinc-100 dark:text-zinc-950 dark:hover:bg-white border border-transparent",
  accent:
    "bg-teal-700 text-white shadow-2xs hover:bg-teal-800 active:bg-teal-900 dark:bg-teal-500 dark:text-zinc-950 dark:hover:bg-teal-400 border border-transparent",
  secondary:
    "bg-surface text-ink border border-line-strong shadow-2xs hover:bg-subtle hover:border-zinc-400/70 dark:hover:border-zinc-600",
  ghost:
    "bg-transparent text-ink-secondary hover:bg-subtle hover:text-ink border border-transparent",
  danger:
    "bg-red-600 text-white shadow-2xs hover:bg-red-700 dark:bg-red-600 dark:hover:bg-red-500 border border-transparent",
};

const sizeClasses: Record<ButtonSize, string> = {
  sm: "min-h-[34px] px-3 py-1.5 text-xs",
  md: "min-h-[38px] px-4 py-2 text-sm",
  lg: "min-h-[44px] px-5 py-2.5 text-sm",
};

export function Button({
  variant = "primary",
  size = "md",
  loading = false,
  disabled,
  className = "",
  children,
  type = "button",
  ...props
}: ButtonProps) {
  const isDisabled = Boolean(disabled || loading);

  return (
    <motion.button
      type={type}
      disabled={isDisabled}
      whileTap={isDisabled ? undefined : TACTILE_TAP}
      transition={{ duration: 0.14, ease: FOCUS_EASE }}
      className={`inline-flex cursor-pointer items-center justify-center gap-2 rounded-lg font-medium whitespace-nowrap shrink-0 transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/70 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas disabled:cursor-not-allowed disabled:opacity-50 ${variantClasses[variant]} ${sizeClasses[size]} ${className}`}
      {...props}
    >
      {loading && (
        <span
          className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-current border-t-transparent"
          aria-hidden="true"
        />
      )}
      {children}
    </motion.button>
  );
}
