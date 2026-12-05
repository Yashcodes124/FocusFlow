import React, { useEffect, useRef, useState } from "react";
import {
  animate,
  motion,
  useMotionValue,
  useReducedMotion,
  type HTMLMotionProps,
  type Variants,
} from "framer-motion";
import { FOCUS_EASE } from "./motionTokens";

interface ScrollRevealProps extends HTMLMotionProps<"div"> {
  children: React.ReactNode;
  delay?: number;
  yOffset?: number;
  /** Render immediately on mount without waiting for scroll intersection (ideal for above-the-fold blocks). */
  immediate?: boolean;
  className?: string;
}

/**
 * Smooth vertical + opacity entrance using FocusFlow's signature cubic-bezier [0.22, 1, 0.36, 1].
 * Uses whileInView by default so below-the-fold sections reveal cleanly as the user scrolls.
 */
export function ScrollReveal({
  children,
  delay = 0,
  yOffset = 16,
  immediate = false,
  className,
  ...rest
}: ScrollRevealProps) {
  const prefersReduced = useReducedMotion();

  if (prefersReduced) {
    return <div className={className}>{children}</div>;
  }

  return (
    <motion.div
      initial={{ opacity: 0, y: yOffset }}
      {...(immediate
        ? { animate: { opacity: 1, y: 0 } }
        : {
            whileInView: { opacity: 1, y: 0 },
            viewport: { once: true, amount: 0.08 },
          })}
      transition={{
        duration: 0.38,
        delay,
        ease: FOCUS_EASE,
      }}
      className={className}
      {...rest}
    >
      {children}
    </motion.div>
  );
}

const staggerContainerVariants: Variants = {
  hidden: {},
  visible: (staggerDelay: number) => ({
    transition: {
      staggerChildren: staggerDelay,
      delayChildren: 0.02,
    },
  }),
};

const staggerItemVariants: Variants = {
  hidden: { opacity: 0, y: 12 },
  visible: {
    opacity: 1,
    y: 0,
    transition: {
      duration: 0.32,
      ease: FOCUS_EASE,
    },
  },
};

interface StaggerGroupProps extends HTMLMotionProps<"div"> {
  children: React.ReactNode;
  /** Delay between child items in seconds. Defaults to 0.045 (45ms). */
  staggerDelay?: number;
  /** Use immediate mount stagger rather than scroll intersection (recommended for filterable lists). */
  immediate?: boolean;
  className?: string;
}

export function StaggerGroup({
  children,
  staggerDelay = 0.045,
  immediate = false,
  className,
  ...rest
}: StaggerGroupProps) {
  const prefersReduced = useReducedMotion();

  if (prefersReduced) {
    return <div className={className}>{children}</div>;
  }

  return (
    <motion.div
      variants={staggerContainerVariants}
      custom={staggerDelay}
      initial="hidden"
      {...(immediate
        ? { animate: "visible" }
        : {
            whileInView: "visible",
            viewport: { once: true, amount: 0.08 },
          })}
      className={className}
      {...rest}
    >
      {children}
    </motion.div>
  );
}

interface StaggerItemProps extends HTMLMotionProps<"div"> {
  children: React.ReactNode;
  className?: string;
}

export function StaggerItem({
  children,
  className,
  ...rest
}: StaggerItemProps) {
  const prefersReduced = useReducedMotion();

  if (prefersReduced) {
    return <div className={className}>{children}</div>;
  }

  return (
    <motion.div variants={staggerItemVariants} className={className} {...rest}>
      {children}
    </motion.div>
  );
}

const defaultNumberFormat = (n: number) => `${Math.round(n)}`;

interface AnimatedNumberProps {
  value: number;
  duration?: number;
  format?: (latest: number) => string;
  className?: string;
}

/**
 * Smoothly interpolates KPI counters and the Cognitive Capacity Score
 * using tabular numerals to prevent horizontal layout jitter.
 */
export function AnimatedNumber({
  value,
  duration = 0.55,
  format = defaultNumberFormat,
  className = "",
}: AnimatedNumberProps) {
  const prefersReduced = useReducedMotion();
  const formatRef = useRef(format);
  const motionVal = useMotionValue(0);
  const previousRef = useRef<number>(0);
  const [display, setDisplay] = useState(() => format(0));

  useEffect(() => {
    formatRef.current = format;
  }, [format]);

  useEffect(() => {
    if (prefersReduced) {
      motionVal.set(value);
      previousRef.current = value;
      return;
    }

    const startVal = previousRef.current;
    motionVal.set(startVal);

    const controls = animate(motionVal, value, {
      duration,
      ease: FOCUS_EASE,
      onUpdate: (latest) => {
        previousRef.current = latest;
        setDisplay(formatRef.current(latest));
      },
      onComplete: () => {
        previousRef.current = value;
        setDisplay(formatRef.current(value));
      },
    });

    return () => {
      controls.stop();
    };
  }, [value, duration, motionVal, prefersReduced]);

  const rendered = prefersReduced ? format(value) : display;
  return <span className={`tabular-nums ${className}`}>{rendered}</span>;
}

interface ListRowMotionProps extends HTMLMotionProps<"div"> {
  children: React.ReactNode;
  className?: string;
  delay?: number;
}

/**
 * AnimatePresence-compatible row transition for task additions, completions, and deletions.
 */
export function ListRowMotion({
  children,
  className,
  delay = 0,
  ...rest
}: ListRowMotionProps) {
  const prefersReduced = useReducedMotion();

  if (prefersReduced) {
    return <div className={className}>{children}</div>;
  }

  return (
    <motion.div
      layout="position"
      initial={{ opacity: 0, y: 10 }}
      animate={{
        opacity: 1,
        y: 0,
        transition: { duration: 0.24, delay, ease: FOCUS_EASE },
      }}
      exit={{
        opacity: 0,
        y: -6,
        scale: 0.99,
        transition: { duration: 0.16, ease: FOCUS_EASE },
      }}
      className={className}
      {...rest}
    >
      {children}
    </motion.div>
  );
}

interface PageTransitionProps {
  children: React.ReactNode;
  routeKey: string;
  className?: string;
}

/**
 * Lightweight route transition — crisp 180ms opacity + 4px rise without layout shift.
 */
export function PageTransition({
  children,
  routeKey,
  className = "",
}: PageTransitionProps) {
  const prefersReduced = useReducedMotion();

  if (prefersReduced) {
    return <div className={className}>{children}</div>;
  }

  return (
    <motion.div
      key={routeKey}
      initial={{ opacity: 0, y: 4 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.18, ease: FOCUS_EASE }}
      className={className}
    >
      {children}
    </motion.div>
  );
}

