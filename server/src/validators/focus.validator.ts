import { z } from "zod";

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

export type StartFocusSessionInput = z.infer<typeof startFocusSessionSchema>;
export type PauseFocusSessionInput = z.infer<typeof pauseFocusSessionSchema>;
export type ResumeFocusSessionInput = z.infer<typeof resumeFocusSessionSchema>;
export type CompleteFocusSessionInput = z.infer<typeof completeFocusSessionSchema>;
