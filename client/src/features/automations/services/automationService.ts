import { apiClient } from "../../../lib/api";

export type AutomationTriggerType =
  | "focus.started"
  | "focus.paused"
  | "focus.completed"
  | "focus.abandoned"
  | "task.completed"
  | "task.overdue_streak";

export type AutomationActionType =
  | "habit.auto_checkin"
  | "webhook.dispatch"
  | "task.tag_needs_breakdown"
  | "ui.fatigue_nudge";

export type AutomationRunStatus = "SUCCESS" | "SKIPPED" | "FAILED";

export type AutomationRecipeKey =
  | "focus_to_habit"
  | "deep_work_webhook"
  | "procrastination_breaker"
  | "fatigue_circuit_breaker";

export type WebhookFormat = "generic" | "slack" | "discord";

export interface AutomationRecipe {
  recipeKey: AutomationRecipeKey;
  name: string;
  description: string;
  triggerType: AutomationTriggerType;
  actionType: AutomationActionType;
  defaultConditions: Record<string, unknown>;
  defaultActionConfig: Record<string, unknown>;
}

export interface AutomationRule {
  id: string;
  userId: string;
  name: string;
  recipeKey: AutomationRecipeKey | null;
  enabled: boolean;
  triggerType: AutomationTriggerType;
  conditionsJson: Record<string, unknown>;
  actionType: AutomationActionType;
  actionConfigJson: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface AutomationRun {
  id: string;
  ruleId: string;
  ruleName: string;
  userId: string;
  eventId: string;
  triggerType: AutomationTriggerType;
  status: AutomationRunStatus;
  summary: string;
  metadataJson: Record<string, unknown> | null;
  executedAt: string;
}

export interface CreateAutomationRulePayload {
  name: string;
  recipeKey?: AutomationRecipeKey | null;
  enabled?: boolean;
  triggerType: AutomationTriggerType;
  conditionsJson?: Record<string, unknown>;
  actionType: AutomationActionType;
  actionConfigJson?: Record<string, unknown>;
}

export interface UpdateAutomationRulePayload {
  name?: string;
  enabled?: boolean;
  conditionsJson?: Record<string, unknown>;
  actionConfigJson?: Record<string, unknown>;
}

export interface TestAutomationRuleResult {
  ok: boolean;
  statusCode?: number | null;
  latencyMs?: number;
  summary?: string;
  error?: string;
}

export interface AutomationTriggeredSseEvent {
  ruleId: string;
  ruleName: string;
  actionType: AutomationActionType;
  triggerType: AutomationTriggerType;
  summary: string;
  suggestion?: string;
  emittedAt?: string;
}

export const automationService = {
  async getRecipes(): Promise<AutomationRecipe[]> {
    const res = await apiClient.get<{
      success: true;
      data: AutomationRecipe[];
    }>("/automations/recipes");
    return res.data.data;
  },

  async getRules(): Promise<AutomationRule[]> {
    const res = await apiClient.get<{
      success: true;
      data: AutomationRule[];
    }>("/automations/rules");
    return res.data.data;
  },

  async createRule(
    payload: CreateAutomationRulePayload,
  ): Promise<AutomationRule> {
    const res = await apiClient.post<{
      success: true;
      data: AutomationRule;
    }>("/automations/rules", payload);
    return res.data.data;
  },

  async updateRule(
    id: string,
    payload: UpdateAutomationRulePayload,
  ): Promise<AutomationRule> {
    const res = await apiClient.patch<{
      success: true;
      data: AutomationRule;
    }>(`/automations/rules/${id}`, payload);
    return res.data.data;
  },

  async deleteRule(id: string): Promise<void> {
    await apiClient.delete(`/automations/rules/${id}`);
  },

  async testRule(id: string): Promise<TestAutomationRuleResult> {
    const res = await apiClient.post<{
      success: true;
      data: TestAutomationRuleResult;
    }>(`/automations/rules/${id}/test`);
    return res.data.data;
  },

  async getRuns(): Promise<AutomationRun[]> {
    const res = await apiClient.get<{
      success: true;
      data: AutomationRun[];
    }>("/automations/runs");
    return res.data.data;
  },
};

export interface RuleSummaryLookup {
  categories: Array<{ id: string; name: string }>;
  tags: Array<{ id: string; name: string }>;
  habits: Array<{ id: string; name: string }>;
}

const TRIGGER_LABELS: Record<AutomationTriggerType, string> = {
  "focus.started": "a focus session starts",
  "focus.paused": "a focus session is paused",
  "focus.completed": "a focus session completes",
  "focus.abandoned": "a focus session is abandoned early",
  "task.completed": "a task is completed",
  "task.overdue_streak": "a task stays overdue",
};

export function formatRuleIfThenSummary(
  rule: AutomationRule,
  lookup: RuleSummaryLookup,
): { ifText: string; thenText: string } {
  const cond = rule.conditionsJson ?? {};
  const action = rule.actionConfigJson ?? {};

  switch (rule.actionType) {
    case "habit.auto_checkin": {
      const minMinutes = Number(cond.minFocusMinutes ?? 25);
      const categoryName =
        typeof cond.categoryId === "string"
          ? lookup.categories.find((c) => c.id === cond.categoryId)?.name
          : undefined;
      const tagName =
        typeof cond.tagId === "string"
          ? lookup.tags.find((t) => t.id === cond.tagId)?.name
          : undefined;
      const habitName =
        typeof action.habitId === "string"
          ? lookup.habits.find((h) => h.id === action.habitId)?.name
          : undefined;

      const scopeParts: string[] = [];
      if (categoryName) scopeParts.push(`category "${categoryName}"`);
      if (tagName) scopeParts.push(`tag #${tagName}`);
      const scopeSuffix =
        scopeParts.length > 0 ? ` on ${scopeParts.join(" + ")}` : "";

      return {
        ifText: `Focused time${scopeSuffix} reaches ${minMinutes}m today`,
        thenText: habitName
          ? `Auto check in habit "${habitName}"`
          : "Auto check in selected daily habit",
      };
    }

    case "webhook.dispatch": {
      const format =
        typeof action.format === "string" ? action.format : "generic";
      const formatLabel =
        format === "slack"
          ? "Slack"
          : format === "discord"
            ? "Discord"
            : "custom HTTPS";
      let hostLabel = "webhook endpoint";
      if (typeof action.url === "string" && action.url) {
        try {
          hostLabel = new URL(action.url).host;
        } catch {
          hostLabel = action.url;
        }
      }
      return {
        ifText: `${TRIGGER_LABELS[rule.triggerType] ?? rule.triggerType}`,
        thenText: `Send ${formatLabel} webhook to ${hostLabel}`,
      };
    }

    case "task.tag_needs_breakdown": {
      const days = Number(cond.overdueDaysThreshold ?? 3);
      const tagName =
        typeof action.tagName === "string" && action.tagName.trim()
          ? action.tagName.trim()
          : "needs-breakdown";
      return {
        ifText: `A task is overdue for ${days}+ day${days === 1 ? "" : "s"}`,
        thenText: `Add tag "${tagName}" so it can be split into steps`,
      };
    }

    case "ui.fatigue_nudge": {
      const count = Number(cond.consecutiveAbandons ?? 2);
      const ratioPct = Math.round(Number(cond.maxCompletionRatio ?? 0.5) * 100);
      const breakMin = Number(action.breakMinutes ?? 15);
      return {
        ifText: `${count} consecutive sessions end early (< ${ratioPct}% done)`,
        thenText: `Suggest a ${breakMin}m recovery break or quick win`,
      };
    }
  }
}

export function formatRelativeTimestamp(iso: string, nowMs = Date.now()): string {
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return iso;
  const diffSec = Math.max(0, Math.floor((nowMs - parsed) / 1000));
  if (diffSec < 10) return "Just now";
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDays = Math.floor(diffHr / 24);
  if (diffDays < 7) return `${diffDays}d ago`;
  return new Date(parsed).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  });
}
