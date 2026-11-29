import { z } from "zod";

export const AUTOMATION_TRIGGER_TYPES = [
  "focus.started",
  "focus.paused",
  "focus.completed",
  "focus.abandoned",
  "task.completed",
  "task.overdue_streak",
] as const;

export const AUTOMATION_ACTION_TYPES = [
  "habit.auto_checkin",
  "webhook.dispatch",
  "task.tag_needs_breakdown",
  "ui.fatigue_nudge",
] as const;

export const AUTOMATION_RUN_STATUSES = [
  "SUCCESS",
  "SKIPPED",
  "FAILED",
] as const;

export const AUTOMATION_RECIPE_KEYS = [
  "focus_to_habit",
  "deep_work_webhook",
  "procrastination_breaker",
  "fatigue_circuit_breaker",
] as const;

export const automationTriggerTypeSchema = z.enum(AUTOMATION_TRIGGER_TYPES);
export const automationActionTypeSchema = z.enum(AUTOMATION_ACTION_TYPES);
export const automationRunStatusSchema = z.enum(AUTOMATION_RUN_STATUSES);
export const automationRecipeKeySchema = z.enum(AUTOMATION_RECIPE_KEYS);

export type AutomationTriggerType = z.infer<typeof automationTriggerTypeSchema>;
export type AutomationActionType = z.infer<typeof automationActionTypeSchema>;
export type AutomationRunStatus = z.infer<typeof automationRunStatusSchema>;
export type AutomationRecipeKey = z.infer<typeof automationRecipeKeySchema>;

// --- Per-Recipe Typed Condition & Action Config Schemas ---

// 1. Focus -> Habit Auto Check-In
export const focusToHabitConditionsSchema = z.object({
  categoryId: z.string().uuid().optional(),
  tagId: z.string().uuid().optional(),
  minFocusMinutes: z.number().int().min(1).max(720).default(25),
});

export const focusToHabitActionConfigSchema = z.object({
  habitId: z.string().uuid(),
});

export type FocusToHabitConditions = z.infer<
  typeof focusToHabitConditionsSchema
>;
export type FocusToHabitActionConfig = z.infer<
  typeof focusToHabitActionConfigSchema
>;

// 2. Deep Work Webhook Dispatch
export const webhookFormatSchema = z.enum(["generic", "slack", "discord"]);
export type WebhookFormat = z.infer<typeof webhookFormatSchema>;

export const deepWorkWebhookConditionsSchema = z.object({});

export const deepWorkWebhookActionConfigSchema = z.object({
  url: z.string().trim().min(1).max(2048),
  secret: z.string().max(256).optional(),
  format: webhookFormatSchema.default("generic"),
  activeMessage: z.string().trim().max(500).optional(),
  clearMessage: z.string().trim().max(500).optional(),
});

export type DeepWorkWebhookConditions = z.infer<
  typeof deepWorkWebhookConditionsSchema
>;
export type DeepWorkWebhookActionConfig = z.infer<
  typeof deepWorkWebhookActionConfigSchema
>;

// 3. Procrastination Breaker (Overdue Streak -> Tag Needs Breakdown)
export const procrastinationBreakerConditionsSchema = z.object({
  overdueDaysThreshold: z.number().int().min(1).max(90).default(3),
});

export const procrastinationBreakerActionConfigSchema = z.object({
  tagName: z.string().trim().min(1).max(50).default("needs-breakdown"),
});

export type ProcrastinationBreakerConditions = z.infer<
  typeof procrastinationBreakerConditionsSchema
>;
export type ProcrastinationBreakerActionConfig = z.infer<
  typeof procrastinationBreakerActionConfigSchema
>;

// 4. Fatigue Circuit Breaker (Consecutive Short Abandons -> Fatigue Nudge)
export const fatigueCircuitBreakerConditionsSchema = z.object({
  consecutiveAbandons: z.number().int().min(1).max(10).default(2),
  maxCompletionRatio: z.number().min(0.05).max(1).default(0.5),
});

export const fatigueCircuitBreakerActionConfigSchema = z.object({
  breakMinutes: z.number().int().min(5).max(60).default(15),
});

export type FatigueCircuitBreakerConditions = z.infer<
  typeof fatigueCircuitBreakerConditionsSchema
>;
export type FatigueCircuitBreakerActionConfig = z.infer<
  typeof fatigueCircuitBreakerActionConfigSchema
>;

// --- DTOs & Domain Event Envelope ---

export const automationRuleDTOSchema = z.object({
  id: z.string().uuid(),
  userId: z.string().uuid(),
  name: z.string().min(1).max(120),
  recipeKey: automationRecipeKeySchema.nullable(),
  enabled: z.boolean(),
  triggerType: automationTriggerTypeSchema,
  conditionsJson: z.record(z.string(), z.unknown()),
  actionType: automationActionTypeSchema,
  actionConfigJson: z.record(z.string(), z.unknown()),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export type AutomationRuleDTO = z.infer<typeof automationRuleDTOSchema>;

export const automationRunDTOSchema = z.object({
  id: z.string().uuid(),
  ruleId: z.string().uuid(),
  userId: z.string().uuid(),
  eventId: z.string().min(1),
  triggerType: automationTriggerTypeSchema,
  status: automationRunStatusSchema,
  summary: z.string(),
  metadataJson: z.record(z.string(), z.unknown()).nullable(),
  executedAt: z.string(),
});

export type AutomationRunDTO = z.infer<typeof automationRunDTOSchema>;

export const domainEventEnvelopeSchema = z.object({
  eventId: z.string().min(1),
  userId: z.string().uuid(),
  type: automationTriggerTypeSchema,
  occurredAt: z.string(),
  depth: z.number().int().min(0),
  payload: z.record(z.string(), z.unknown()),
});

export type DomainEventEnvelope = z.infer<typeof domainEventEnvelopeSchema>;
