import { z } from "zod";
import type {
  AssistantActionRecord,
  AssistantEntityType,
  AssistantHistoryMessage,
} from "../../../shared/types/assistant.js";

export const MAX_ASSISTANT_HISTORY_ITEMS = 12;

export const assistantHistoryItemSchema = z.object({
  role: z.enum(["user", "assistant"]),
  text: z.string().trim().min(1).max(2000),
});

export const assistantRequestSchema = z.object({
  message: z
    .string({ error: "Please enter or speak a command." })
    .trim()
    .min(1, "Please enter or speak a command.")
    .max(1500, "Command must be 1500 characters or fewer."),
  history: z
    .array(assistantHistoryItemSchema)
    .max(MAX_ASSISTANT_HISTORY_ITEMS)
    .optional()
    .default([]),
  timezone: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .optional()
    .default("UTC"),
  currentRoute: z.string().trim().max(120).optional(),
});

export type AssistantRequestInput = z.infer<typeof assistantRequestSchema>;

export function normalizeAssistantHistory(
  history: AssistantHistoryMessage[] | undefined,
): AssistantHistoryMessage[] {
  if (!Array.isArray(history) || history.length === 0) {
    return [];
  }
  return history
    .slice(-MAX_ASSISTANT_HISTORY_ITEMS)
    .map((item) => ({
      role: item.role,
      text: item.text.trim().slice(0, 2000),
    }))
    .filter((item) => item.text.length > 0);
}

export function extractMutatedEntities(
  actions: AssistantActionRecord[],
): AssistantEntityType[] {
  const seen = new Set<AssistantEntityType>();
  for (const action of actions) {
    if (action.mutated && action.status === "ok") {
      seen.add(action.entity);
    }
  }
  return Array.from(seen);
}

export function buildFallbackAssistantReply(
  actions: AssistantActionRecord[],
): string {
  const succeeded = actions.filter((a) => a.status === "ok");
  if (succeeded.length > 0) {
    return succeeded.map((a) => a.summary).join(" ");
  }

  const failed = actions.filter((a) => a.status === "error");
  if (failed.length > 0) {
    return `I couldn't complete that action: ${failed[0]!.summary}`;
  }

  return "Done.";
}

export function buildAssistantSystemInstruction(context: {
  todayIsoDate: string;
  nowIso: string;
  timezone: string;
  currentRoute?: string;
}): string {
  return [
    "You are the FocusFlow workspace assistant. Help the user manage their real tasks, habits, notes, categories, tags, and focus sessions using the provided function tools.",
    `Current date (UTC): ${context.todayIsoDate}. Current timestamp (UTC): ${context.nowIso}. User timezone: ${context.timezone}.`,
    ...(context.currentRoute
      ? [`User is currently viewing route: ${context.currentRoute}.`]
      : []),
    "Operating rules:",
    "- Always use the provided tools to read or modify real workspace data. Never claim you created, updated, checked in, started, or deleted an item unless the corresponding tool returned success.",
    "- When the user refers to an existing task, habit, note, or category by name (e.g. 'complete the budget task', 'check in morning run', 'delete my scratchpad note'), call the matching list tool first to look up its exact UUID before calling update, toggle, check-in, or delete tools.",
    "- If multiple items ambiguously match a destructive action (like deleting), ask the user to clarify which one instead of guessing.",
    "- Convert relative dates like 'today', 'tomorrow', or 'next Friday' into YYYY-MM-DD strings based on the current date.",
    "- Keep final responses concise, direct, and natural (1-3 short sentences). Do not expose internal UUIDs, raw JSON, or technical field names unless the user specifically asks.",
  ].join("\n");
}
