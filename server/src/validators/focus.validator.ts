import { z } from "zod";

export const uuidParamSchema = z.string().uuid("Invalid identifier format");

export const focusModeSchema = z.enum(["focus", "short_break", "long_break"]);

export const interruptionSourceSchema = z.enum([
  "MEETING",
  "SLACK_OR_CHAT",
  "BLOCKER",
  "CONTEXT_SWITCH",
  "FATIGUE",
  "OTHER",
]);

export const focusInterruptionInputSchema = z.object({
  source: interruptionSourceSchema,
  note: z.string().trim().max(500).optional().nullable(),
});

export const taskContextSnapshotInputSchema = z.object({
  stoppedAt: z.string().trim().min(1, "stoppedAt is required").max(500),
  nextMicroStep: z
    .string()
    .trim()
    .min(1, "nextMicroStep is required")
    .max(500),
  referenceUrl: z
    .union([
      z
        .string()
        .trim()
        .max(2048)
        .refine(
          (value) => value === "" || /^https?:\/\//i.test(value),
          "Reference URL must start with http:// or https://",
        )
        .transform((value) => (value === "" ? null : value)),
      z.null(),
    ])
    .optional(),
});

// Phase 1B server-authoritative focus state machine schemas
export const startServerFocusSessionSchema = z.object({
  taskId: z.string().uuid().optional().nullable(),
  mode: focusModeSchema.optional().default("focus"),
  plannedDurationSec: z.number().int().min(1).max(86400),
  notes: z.string().trim().max(500).optional().nullable(),
  clientId: z.string().trim().max(64).optional().nullable(),
});

export const pauseServerFocusSessionSchema = z
  .object({
    interruption: focusInterruptionInputSchema.optional(),
    contextSnapshot: taskContextSnapshotInputSchema.optional(),
    clientId: z.string().trim().max(64).optional().nullable(),
  })
  .optional()
  .default({});

export const resumeServerFocusSessionSchema = z
  .object({
    clientId: z.string().trim().max(64).optional().nullable(),
  })
  .optional()
  .default({});

export const completeServerFocusSessionSchema = z
  .object({
    contextSnapshot: taskContextSnapshotInputSchema.optional(),
    notes: z.string().trim().max(500).optional().nullable(),
    clientId: z.string().trim().max(64).optional().nullable(),
  })
  .optional()
  .default({});

export const abandonServerFocusSessionSchema = z
  .object({
    interruption: focusInterruptionInputSchema.optional(),
    contextSnapshot: taskContextSnapshotInputSchema.optional(),
    notes: z.string().trim().max(500).optional().nullable(),
    clientId: z.string().trim().max(64).optional().nullable(),
  })
  .optional()
  .default({});

// Legacy backward-compatible schemas
export const startFocusSessionSchema = z.object({
  taskId: z.string().uuid().optional().nullable(),
  sessionType: z
    .enum(["FOCUS", "SHORT_BREAK", "LONG_BREAK"])
    .optional()
    .default("FOCUS"),
  plannedMinutes: z.number().int().min(1).max(180).optional().default(25),
  notes: z.string().trim().max(500).optional().nullable(),
  clientId: z.string().trim().max(64).optional().nullable(),
});

export const pauseFocusSessionSchema = z.object({
  remainingSeconds: z.number().int().min(0).max(86400),
  actualSeconds: z.number().int().min(0).max(86400).optional(),
  clientId: z.string().trim().max(64).optional().nullable(),
});

export const resumeFocusSessionSchema = z.object({
  remainingSeconds: z.number().int().min(1).max(86400),
  clientId: z.string().trim().max(64).optional().nullable(),
});

export const completeFocusSessionSchema = z.object({
  actualSeconds: z.number().int().min(0).max(86400),
  status: z.enum(["COMPLETED", "CANCELLED"]).optional().default("COMPLETED"),
  notes: z.string().trim().max(500).optional().nullable(),
  clientId: z.string().trim().max(64).optional().nullable(),
});

export type FocusMode = z.infer<typeof focusModeSchema>;
export type FocusInterruptionInput = z.infer<typeof focusInterruptionInputSchema>;
export type TaskContextSnapshotInput = z.infer<
  typeof taskContextSnapshotInputSchema
>;
export type StartServerFocusSessionInput = z.infer<
  typeof startServerFocusSessionSchema
>;
export type PauseServerFocusSessionInput = z.infer<
  typeof pauseServerFocusSessionSchema
>;
export type ResumeServerFocusSessionInput = z.infer<
  typeof resumeServerFocusSessionSchema
>;
export type CompleteServerFocusSessionInput = z.infer<
  typeof completeServerFocusSessionSchema
>;
export type AbandonServerFocusSessionInput = z.infer<
  typeof abandonServerFocusSessionSchema
>;

export type StartFocusSessionInput = z.infer<typeof startFocusSessionSchema>;
export type PauseFocusSessionInput = z.infer<typeof pauseFocusSessionSchema>;
export type ResumeFocusSessionInput = z.infer<typeof resumeFocusSessionSchema>;
export type CompleteFocusSessionInput = z.infer<typeof completeFocusSessionSchema>;
