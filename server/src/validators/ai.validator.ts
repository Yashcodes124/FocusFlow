import { z } from "zod";
import { Errors } from "../lib/errors.js";

export const POMODORO_MINUTES = 25;

const optionalTargetDateSchema = z.preprocess(
  (value) => {
    if (typeof value === "string" && value.trim() === "") {
      return undefined;
    }
    return value;
  },
  z
    .union([
      z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "targetDate must be YYYY-MM-DD or an ISO date string"),
      z.string().datetime({ offset: true }),
      z.null(),
    ])
    .refine(
      (val) => {
        if (!val) return true;
        const parsed = /^\d{4}-\d{2}-\d{2}$/.test(val)
          ? new Date(`${val}T12:00:00.000Z`)
          : new Date(val);
        return !Number.isNaN(parsed.getTime());
      },
      { message: "targetDate must be a valid calendar date" },
    )
    .optional(),
);

export const decomposeTaskRequestSchema = z.object({
  goal: z
    .string({ error: "Goal is required" })
    .trim()
    .min(5, "Goal must be at least 5 characters")
    .max(300, "Goal must be 300 characters or fewer"),
  targetDate: optionalTargetDateSchema,
  autoCreate: z.boolean().optional().default(false),
});

export const aiSubtaskPrioritySchema = z.enum(["low", "medium", "high"]);

export const aiDecomposeSubtaskSchema = z.object({
  title: z
    .string()
    .trim()
    .min(1, "Subtask title is required")
    .max(140, "Subtask title must be 140 characters or fewer"),
  description: z
    .string()
    .trim()
    .max(2000, "Subtask description must be 2000 characters or fewer"),
  estimatedPomodoros: z.coerce.number().int().min(1).max(4),
  priority: z.preprocess(
    (val) => (typeof val === "string" ? val.trim().toLowerCase() : val),
    aiSubtaskPrioritySchema,
  ),
  suggestedCategoryId: z.string().trim().min(1).nullable().optional().default(null),
  suggestedDueDate: z
    .string()
    .trim()
    .min(10, "suggestedDueDate must be an ISO date string"),
});

export const aiDecomposeOutputSchema = z.object({
  strategySummary: z
    .string()
    .trim()
    .min(1, "strategySummary is required")
    .max(400, "strategySummary must be 400 characters or fewer"),
  subtasks: z
    .array(aiDecomposeSubtaskSchema)
    .min(3, "AI breakdown must contain at least 3 subtasks")
    .max(6, "AI breakdown must contain at most 6 subtasks"),
});

export type DecomposeTaskRequest = z.infer<typeof decomposeTaskRequestSchema>;
export type AiSubtaskPriority = z.infer<typeof aiSubtaskPrioritySchema>;
export type AiDecomposeSubtask = z.infer<typeof aiDecomposeSubtaskSchema>;
export type AiDecomposeOutput = z.infer<typeof aiDecomposeOutputSchema>;

export interface WorkspaceContextForAi {
  categories: Array<{ id: string; name: string }>;
  tags: Array<{ id: string; name: string }>;
  pendingTaskCount: number;
  todayIsoDate: string;
}

export function pomodorosToMinutes(pomodoros: number): number {
  const clamped = Math.max(1, Math.min(4, Math.round(pomodoros)));
  return clamped * POMODORO_MINUTES;
}

export function normalizeIsoDateOnly(
  rawDate: string | null | undefined,
  fallbackIsoDate: string,
): string {
  if (!rawDate) return fallbackIsoDate;
  const trimmed = rawDate.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const d = new Date(`${trimmed}T12:00:00.000Z`);
    if (!Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === trimmed) {
      return trimmed;
    }
    return fallbackIsoDate;
  }
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) {
    return fallbackIsoDate;
  }
  return parsed.toISOString().slice(0, 10);
}

export function buildDecomposeSystemInstruction(): string {
  return [
    "You are FocusFlow's senior productivity architect and execution planner.",
    "Break a user's broad goal into 3 to 6 concrete, ordered, actionable subtasks that can each be completed in 1 to 4 Pomodoro blocks (25 minutes per Pomodoro).",
    "Requirements:",
    "- strategySummary: exactly one concise, practical sentence explaining the sequencing approach.",
    "- subtasks: 3 to 6 distinct items, ordered from foundational work to final verification.",
    "- title: clear imperative verb phrase under 100 characters.",
    "- description: concrete acceptance criteria or implementation notes (1-2 sentences).",
    "- estimatedPomodoros: integer 1, 2, 3, or 4.",
    "- priority: strictly lowercase 'low', 'medium', or 'high'.",
    "- suggestedCategoryId: MUST be an exact ID from the user's provided categories list if relevant, or null if no category fits or the user has no categories. Never invent an ID.",
    "- suggestedDueDate: ISO date string (YYYY-MM-DD) paced realistically from today up to the targetDate (if provided), accounting for the user's current pending task workload.",
    "Return valid JSON strictly conforming to the schema.",
  ].join("\n");
}

export function buildDecomposeUserPrompt(
  input: Pick<DecomposeTaskRequest, "goal" | "targetDate">,
  context: WorkspaceContextForAi,
): string {
  const categoryLines =
    context.categories.length > 0
      ? context.categories.map((c) => `  - id="${c.id}" name="${c.name}"`).join("\n")
      : "  - (none configured; always set suggestedCategoryId to null)";

  const tagLines =
    context.tags.length > 0
      ? context.tags.map((t) => `#${t.name}`).join(", ")
      : "(none)";

  const normalizedTarget = input.targetDate
    ? normalizeIsoDateOnly(input.targetDate, context.todayIsoDate)
    : "not specified (pace over the next 3-7 days)";

  return [
    `Goal: ${input.goal}`,
    `Today's date (UTC): ${context.todayIsoDate}`,
    `Target completion date: ${normalizedTarget}`,
    `User's current pending tasks: ${context.pendingTaskCount}`,
    "User's existing categories:",
    categoryLines,
    `User's existing tags: ${tagLines}`,
    "Generate the structured JSON breakdown now.",
  ].join("\n");
}

export function stripMarkdownJsonFence(rawText: string): string {
  const trimmed = rawText.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return fenced ? fenced[1]!.trim() : trimmed;
}

export function parseAndNormalizeDecomposeResponse(
  rawText: string | undefined,
  validCategoryIds: Set<string>,
  fallbackIsoDate: string,
): AiDecomposeOutput {
  if (!rawText || rawText.trim().length === 0) {
    throw Errors.badGateway(
      "AI service returned an empty response. Please try again.",
      "AI_INVALID_RESPONSE",
    );
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(stripMarkdownJsonFence(rawText));
  } catch {
    throw Errors.badGateway(
      "AI service returned malformed JSON. Please try again.",
      "AI_INVALID_RESPONSE",
    );
  }

  const result = aiDecomposeOutputSchema.safeParse(parsedJson);
  if (!result.success) {
    throw Errors.badGateway(
      "AI service returned a breakdown that did not match the expected structure. Please try again.",
      "AI_INVALID_RESPONSE",
    );
  }

  return {
    strategySummary: result.data.strategySummary,
    subtasks: result.data.subtasks.map((item) => ({
      ...item,
      suggestedCategoryId:
        item.suggestedCategoryId && validCategoryIds.has(item.suggestedCategoryId)
          ? item.suggestedCategoryId
          : null,
      suggestedDueDate: normalizeIsoDateOnly(
        item.suggestedDueDate,
        fallbackIsoDate,
      ),
    })),
  };
}

export const aiBreakdownContextTypeSchema = z.enum([
  "task",
  "habit",
  "note",
  "focus",
]);

export const aiUniversalBreakdownRequestSchema = z.object({
  contextType: aiBreakdownContextTypeSchema,
  prompt: z
    .string({ error: "Please enter what you want to break down" })
    .trim()
    .min(4, "Please provide at least 4 characters")
    .max(2500, "Input must be 2500 characters or fewer"),
  targetMinutes: z.coerce.number().int().min(5).max(240).optional(),
});

export const aiUniversalBreakdownStepSchema = z.object({
  title: z.string().trim().min(1).max(140),
  description: z.string().trim().max(500),
  estimatedMinutes: z.coerce.number().int().min(5).max(120),
  priority: z.preprocess(
    (val) => (typeof val === "string" ? val.trim().toLowerCase() : val),
    aiSubtaskPrioritySchema,
  ),
});

export const aiUniversalBreakdownOutputSchema = z.object({
  strategySummary: z.string().trim().min(1).max(400),
  steps: z.array(aiUniversalBreakdownStepSchema).min(2).max(6),
  suggestedPitfallsToAvoid: z
    .array(z.string().trim().min(1).max(160))
    .min(1)
    .max(5),
});

export type AiBreakdownContextType = z.infer<typeof aiBreakdownContextTypeSchema>;
export type AiUniversalBreakdownRequest = z.infer<
  typeof aiUniversalBreakdownRequestSchema
>;
export type AiUniversalBreakdownOutput = z.infer<
  typeof aiUniversalBreakdownOutputSchema
>;

export function buildUniversalBreakdownSystemInstruction(
  contextType: AiBreakdownContextType,
): string {
  const roleByContext: Record<AiBreakdownContextType, string> = {
    task: "Break a task into 3-5 concrete execution steps plus common mistakes/distractions to avoid.",
    habit:
      "Design a realistic micro-routine (3-5 small cues/steps) to build this habit consistently, plus common slip-ups or mistakes to avoid.",
    note: "Extract 3-6 clear, actionable tasks from the user's raw note content, plus potential blind spots or mistakes to avoid.",
    focus:
      "Split the user's upcoming deep-work session into 2-5 timed mini-sprints that fit inside their focus window, plus specific focus traps/mistakes to avoid.",
  };

  return [
    "You are FocusFlow's senior productivity architect.",
    roleByContext[contextType],
    "Requirements:",
    "- strategySummary: one concise, practical sentence.",
    "- steps: 2 to 6 ordered, actionable items with title (<100 chars), brief description, realistic estimatedMinutes (5-120), and lowercase priority ('low' | 'medium' | 'high').",
    "- suggestedPitfallsToAvoid: 2 to 4 concrete past mistakes or distractions to watch out for (short imperative reminders, <120 chars each).",
    "Return valid JSON strictly conforming to the schema.",
  ].join("\n");
}

export function parseAndNormalizeUniversalBreakdownResponse(
  rawText: string | undefined,
): AiUniversalBreakdownOutput {
  if (!rawText || rawText.trim().length === 0) {
    throw Errors.badGateway(
      "AI service returned an empty response. Please try again.",
      "AI_INVALID_RESPONSE",
    );
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(stripMarkdownJsonFence(rawText));
  } catch {
    throw Errors.badGateway(
      "AI service returned malformed JSON. Please try again.",
      "AI_INVALID_RESPONSE",
    );
  }

  const result = aiUniversalBreakdownOutputSchema.safeParse(parsedJson);
  if (!result.success) {
    throw Errors.badGateway(
      "AI service returned a breakdown that did not match the expected structure. Please try again.",
      "AI_INVALID_RESPONSE",
    );
  }

  return result.data;
}
