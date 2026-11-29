import crypto from "node:crypto";
import dns from "node:dns/promises";
import net from "node:net";
import { and, desc, eq, gte, inArray, isNotNull, lt, ne } from "drizzle-orm";
import {
  deepWorkWebhookActionConfigSchema,
  fatigueCircuitBreakerActionConfigSchema,
  fatigueCircuitBreakerConditionsSchema,
  focusToHabitActionConfigSchema,
  focusToHabitConditionsSchema,
  procrastinationBreakerActionConfigSchema,
  procrastinationBreakerConditionsSchema,
  type AutomationRunStatus,
  type AutomationTriggerType,
  type DomainEventEnvelope,
  type WebhookFormat,
} from "../../../../shared/types/automations.js";
import { db } from "../../../../src/db/index.js";
import {
  automationRules,
  automationRuns,
  focusSessions,
  tags,
  tasks,
  taskTags,
  users,
} from "../../../../src/db/schema.js";
import { broadcastToUser } from "../../events/sseHub.js";
import { emitDomainEvent } from "../../events/domainBus.js";
import {
  addHabitCompletion,
  findCompletion,
  findHabitByIdAndUser,
  listCompletionsForHabits,
  persistHabitStreakSnapshot,
} from "../../repositories/habit.repository.js";
import { calculateHabitStreaks, formatLocalDate } from "../../utils/streak.js";

export type AutomationRuleRow = typeof automationRules.$inferSelect;
export type AutomationRunRow = typeof automationRuns.$inferSelect;

export interface WebhookValidationResult {
  valid: boolean;
  reason?: string;
  normalizedUrl?: string;
}

export interface WebhookValidationOptions {
  allowLocalhostHttp?: boolean;
}

export interface ActionExecutionOutcome {
  status: AutomationRunStatus;
  summary: string;
  metadata?: Record<string, unknown>;
}

export interface AutomationExecutionSummary {
  ruleId: string;
  status: AutomationRunStatus;
  summary: string;
  skippedDuplicate?: boolean;
}

export interface RecentFinishedSessionSample {
  id: string;
  state: "RUNNING" | "PAUSED" | "COMPLETED" | "ABANDONED";
  elapsedSec: number;
  plannedDurationSec: number | null;
  plannedMinutes: number;
}

export interface AutomationEngineDeps {
  fetchRules: (
    userId: string,
    triggerType: AutomationTriggerType,
  ) => Promise<AutomationRuleRow[]>;
  hasExistingRun: (ruleId: string, eventId: string) => Promise<boolean>;
  recordRun: (run: {
    ruleId: string;
    userId: string;
    eventId: string;
    triggerType: AutomationTriggerType;
    status: AutomationRunStatus;
    summary: string;
    metadataJson?: Record<string, unknown> | null;
  }) => Promise<void>;
  getUserTimezone: (userId: string) => Promise<string>;
  getTaskMatchInfo: (
    taskId: string,
    userId: string,
  ) => Promise<{
    id: string;
    title: string;
    categoryId: string | null;
    tagIds: string[];
  } | null>;
  getTodayFocusMinutesForFilter: (params: {
    userId: string;
    timezone: string;
    todayKey: string;
    categoryId?: string;
    tagId?: string;
  }) => Promise<number>;
  autoCheckInHabitForToday: (params: {
    habitId: string;
    userId: string;
    todayKey: string;
  }) => Promise<
    | { status: "NOT_FOUND" }
    | { status: "ALREADY_CHECKED_IN"; habitName: string }
    | { status: "CHECKED_IN"; habitName: string; currentStreak: number }
  >;
  ensureAndAttachTagToTask: (params: {
    userId: string;
    taskId: string;
    tagName: string;
  }) => Promise<
    | { status: "TASK_NOT_FOUND" }
    | { status: "ALREADY_TAGGED"; tagName: string; taskTitle: string }
    | { status: "TAGGED"; tagId: string; tagName: string; taskTitle: string }
  >;
  getRecentFinishedFocusSessions: (
    userId: string,
    limit: number,
  ) => Promise<RecentFinishedSessionSample[]>;
  broadcastSse: (userId: string, eventName: string, payload: unknown) => number;
  httpFetch: typeof fetch;
  resolveHostname?: (hostname: string) => Promise<string[]>;
  now: () => Date;
  isProduction: () => boolean;
}

// --- SSRF Protection & Webhook Formatting Helpers ---

function parseIpv4Octets(ip: string): number[] | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^\d+$/.test(part)) return null;
    // Reject leading-zero octal ambiguity like 0177.0.0.1
    if (part.length > 1 && part.startsWith("0")) return null;
    const value = Number(part);
    if (!Number.isInteger(value) || value < 0 || value > 255) return null;
    octets.push(value);
  }
  return octets;
}

export function isPrivateOrReservedIp(rawIp: string): boolean {
  const normalized = rawIp.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!normalized) return true;

  // IPv4-mapped IPv6 addresses (e.g., ::ffff:127.0.0.1 or ::ffff:a9fe:a9fe)
  if (normalized.startsWith("::ffff:")) {
    const mapped = normalized.slice("::ffff:".length);
    if (mapped.includes(".")) {
      return isPrivateOrReservedIp(mapped);
    }
    const hexParts = mapped.split(":");
    if (hexParts.length === 2) {
      const hi = Number.parseInt(hexParts[0] ?? "", 16);
      const lo = Number.parseInt(hexParts[1] ?? "", 16);
      if (!Number.isNaN(hi) && !Number.isNaN(lo)) {
        const ipv4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
        return isPrivateOrReservedIp(ipv4);
      }
    }
    return true;
  }

  const ipv4 = parseIpv4Octets(normalized);
  if (ipv4) {
    const [a, b] = ipv4;
    if (a === undefined || b === undefined) return true;
    // 0.0.0.0/8 (current network)
    if (a === 0) return true;
    // 10.0.0.0/8 (RFC1918)
    if (a === 10) return true;
    // 100.64.0.0/10 (CGNAT)
    if (a === 100 && b >= 64 && b <= 127) return true;
    // 127.0.0.0/8 (loopback)
    if (a === 127) return true;
    // 169.254.0.0/16 (link-local / cloud metadata)
    if (a === 169 && b === 254) return true;
    // 172.16.0.0/12 (RFC1918)
    if (a === 172 && b >= 16 && b <= 31) return true;
    // 192.168.0.0/16 (RFC1918)
    if (a === 192 && b === 168) return true;
    // 224.0.0.0/4 (multicast) & 240.0.0.0/4 (reserved/broadcast)
    if (a >= 224) return true;
    return false;
  }

  if (net.isIPv6(normalized)) {
    // Loopback ::1, unspecified ::
    if (
      normalized === "::1" ||
      normalized === "::" ||
      /^0*:0*:0*:0*:0*:0*:0*:0*1?$/.test(normalized)
    ) {
      return true;
    }
    // Unique local fc00::/7 (fc.. / fd..)
    if (normalized.startsWith("fc") || normalized.startsWith("fd")) {
      return true;
    }
    // Link-local fe80::/10 (fe80..febf)
    if (/^fe[89ab]/i.test(normalized)) {
      return true;
    }
    // Multicast ff00::/8
    if (normalized.startsWith("ff")) {
      return true;
    }
    return false;
  }

  return false;
}

function looksLikeNonCanonicalNumericIp(hostname: string): boolean {
  // Reject integer IP (e.g. 2130706433), hex IP (0x7f000001), or octal IP segments (0177.0.0.1)
  if (/^(0x[0-9a-f]+|\d+)$/i.test(hostname)) {
    return true;
  }
  const parts = hostname.split(".");
  if (
    parts.length > 1 &&
    parts.length <= 4 &&
    parts.every((part) => /^(0x[0-9a-f]+|\d+)$/i.test(part))
  ) {
    if (parts.length !== 4) return true;
    if (parts.some((p) => /^0x/i.test(p) || (p.length > 1 && p.startsWith("0")))) {
      return true;
    }
  }
  return false;
}

export function validateWebhookUrl(
  rawUrl: string,
  options: WebhookValidationOptions = {},
): WebhookValidationResult {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { valid: false, reason: "Webhook URL is required" };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, reason: "Webhook URL is malformed" };
  }

  if (parsed.username || parsed.password) {
    return {
      valid: false,
      reason: "Webhook URL must not contain embedded credentials",
    };
  }

  const allowLocalhostHttp =
    options.allowLocalhostHttp ?? process.env.NODE_ENV !== "production";
  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");

  if (!hostname) {
    return { valid: false, reason: "Webhook URL is missing a hostname" };
  }

  if (parsed.protocol === "http:") {
    if (!allowLocalhostHttp || hostname !== "localhost") {
      return {
        valid: false,
        reason:
          "Webhook URL must use https:// (http://localhost is only permitted in non-production)",
      };
    }
    return { valid: true, normalizedUrl: parsed.toString() };
  }

  if (parsed.protocol !== "https:") {
    return {
      valid: false,
      reason: "Webhook URL protocol must be https://",
    };
  }

  if (
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local") ||
    hostname.endsWith(".internal")
  ) {
    return {
      valid: false,
      reason: "Local or internal hostnames are not permitted",
    };
  }

  if (looksLikeNonCanonicalNumericIp(hostname)) {
    return {
      valid: false,
      reason: "Non-canonical numeric IP hostnames are not permitted",
    };
  }

  if (isPrivateOrReservedIp(hostname)) {
    return {
      valid: false,
      reason: "Private, loopback, or link-local IP addresses are blocked",
    };
  }

  return { valid: true, normalizedUrl: parsed.toString() };
}

export function computeWebhookSignature(
  secret: string,
  timestamp: string,
  rawBody: string,
): string {
  const digest = crypto
    .createHmac("sha256", secret)
    .update(`${timestamp}.${rawBody}`)
    .digest("hex");
  return `sha256=${digest}`;
}

export function buildWebhookBody(params: {
  format: WebhookFormat;
  envelope: DomainEventEnvelope;
  ruleName: string;
  activeMessage?: string;
  clearMessage?: string;
}): Record<string, unknown> {
  const isActiveTrigger = params.envelope.type === "focus.started";
  const taskTitle =
    typeof params.envelope.payload.taskTitle === "string" &&
    params.envelope.payload.taskTitle.trim().length > 0
      ? params.envelope.payload.taskTitle.trim()
      : null;

  const defaultText = isActiveTrigger
    ? taskTitle
      ? `In Deep Work on "${taskTitle}"`
      : "In Deep Work session"
    : params.envelope.type === "focus.completed"
      ? "Deep Work session completed — available again"
      : params.envelope.type === "focus.paused"
        ? "Deep Work session paused"
        : params.envelope.type === "focus.abandoned"
          ? "Deep Work session ended early"
          : `FocusFlow event: ${params.envelope.type}`;

  const message = isActiveTrigger
    ? params.activeMessage?.trim() || defaultText
    : params.clearMessage?.trim() || defaultText;

  if (params.format === "slack") {
    return {
      text: message,
      blocks: [
        {
          type: "section",
          text: {
            type: "mrkdwn",
            text: `*FocusFlow* · ${message}`,
          },
        },
      ],
    };
  }

  if (params.format === "discord") {
    return {
      content: `**FocusFlow** · ${message}`,
    };
  }

  return {
    event: params.envelope.type,
    eventId: params.envelope.eventId,
    occurredAt: params.envelope.occurredAt,
    ruleName: params.ruleName,
    message,
    payload: params.envelope.payload,
  };
}

// --- Default Drizzle-Backed Dependencies ---

async function defaultResolveHostname(hostname: string): Promise<string[]> {
  if (net.isIP(hostname) !== 0) {
    return [hostname];
  }
  const records = await dns.lookup(hostname, { all: true });
  return records.map((r) => r.address);
}

export function createDefaultAutomationDeps(): AutomationEngineDeps {
  return {
    async fetchRules(userId, triggerType) {
      return db
        .select()
        .from(automationRules)
        .where(
          and(
            eq(automationRules.userId, userId),
            eq(automationRules.triggerType, triggerType),
            eq(automationRules.enabled, true),
          ),
        );
    },

    async hasExistingRun(ruleId, eventId) {
      const rows = await db
        .select({ id: automationRuns.id })
        .from(automationRuns)
        .where(
          and(
            eq(automationRuns.ruleId, ruleId),
            eq(automationRuns.eventId, eventId),
          ),
        )
        .limit(1);
      return rows.length > 0;
    },

    async recordRun(run) {
      await db
        .insert(automationRuns)
        .values({
          ruleId: run.ruleId,
          userId: run.userId,
          eventId: run.eventId,
          triggerType: run.triggerType,
          status: run.status,
          summary: run.summary,
          metadataJson: run.metadataJson ?? null,
        })
        .onConflictDoNothing({
          target: [automationRuns.ruleId, automationRuns.eventId],
        });
    },

    async getUserTimezone(userId) {
      const rows = await db
        .select({ timezone: users.timezone })
        .from(users)
        .where(eq(users.id, userId))
        .limit(1);
      return rows[0]?.timezone || "UTC";
    },

    async getTaskMatchInfo(taskId, userId) {
      const taskRows = await db
        .select({
          id: tasks.id,
          title: tasks.title,
          categoryId: tasks.categoryId,
        })
        .from(tasks)
        .where(and(eq(tasks.id, taskId), eq(tasks.userId, userId)))
        .limit(1);
      const task = taskRows[0];
      if (!task) return null;

      const tagLinks = await db
        .select({ tagId: taskTags.tagId })
        .from(taskTags)
        .where(eq(taskTags.taskId, task.id));

      return {
        id: task.id,
        title: task.title,
        categoryId: task.categoryId,
        tagIds: tagLinks.map((t) => t.tagId),
      };
    },

    async getTodayFocusMinutesForFilter({
      userId,
      timezone,
      todayKey,
      categoryId,
      tagId,
    }) {
      // Look back 48 hours to safely encompass any timezone offset for "today"
      const since = new Date(Date.now() - 48 * 60 * 60 * 1000);
      const sessionRows = await db
        .select({
          id: focusSessions.id,
          taskId: focusSessions.taskId,
          elapsedSec: focusSessions.elapsedSec,
          actualSeconds: focusSessions.actualSeconds,
          startedAt: focusSessions.startedAt,
          endedAt: focusSessions.endedAt,
          state: focusSessions.state,
          status: focusSessions.status,
        })
        .from(focusSessions)
        .where(
          and(
            eq(focusSessions.userId, userId),
            eq(focusSessions.sessionType, "FOCUS"),
            gte(focusSessions.startedAt, since),
          ),
        );

      const completedToday = sessionRows.filter((row) => {
        const isCompleted =
          row.state === "COMPLETED" || row.status === "COMPLETED";
        if (!isCompleted) return false;
        const anchor = row.endedAt ?? row.startedAt;
        return formatLocalDate(anchor, timezone) === todayKey;
      });

      if (completedToday.length === 0) return 0;

      if (!categoryId && !tagId) {
        const totalSec = completedToday.reduce(
          (sum, row) => sum + Math.max(row.elapsedSec, row.actualSeconds),
          0,
        );
        return Math.floor(totalSec / 60);
      }

      const taskIds = Array.from(
        new Set(
          completedToday
            .map((r) => r.taskId)
            .filter((id): id is string => Boolean(id)),
        ),
      );
      if (taskIds.length === 0) return 0;

      const taskRows = await db
        .select({ id: tasks.id, categoryId: tasks.categoryId })
        .from(tasks)
        .where(and(eq(tasks.userId, userId), inArray(tasks.id, taskIds)));
      const categoryByTask = new Map(taskRows.map((t) => [t.id, t.categoryId]));

      let tagSetByTask: Map<string, Set<string>> | null = null;
      if (tagId) {
        const links = await db
          .select({ taskId: taskTags.taskId, tagId: taskTags.tagId })
          .from(taskTags)
          .where(inArray(taskTags.taskId, taskIds));
        tagSetByTask = new Map();
        for (const link of links) {
          let set = tagSetByTask.get(link.taskId);
          if (!set) {
            set = new Set();
            tagSetByTask.set(link.taskId, set);
          }
          set.add(link.tagId);
        }
      }

      let matchedSeconds = 0;
      for (const row of completedToday) {
        if (!row.taskId) continue;
        if (categoryId && categoryByTask.get(row.taskId) !== categoryId) {
          continue;
        }
        if (tagId && !tagSetByTask?.get(row.taskId)?.has(tagId)) {
          continue;
        }
        matchedSeconds += Math.max(row.elapsedSec, row.actualSeconds);
      }

      return Math.floor(matchedSeconds / 60);
    },

    async autoCheckInHabitForToday({ habitId, userId, todayKey }) {
      const habit = await findHabitByIdAndUser(habitId, userId);
      if (!habit) {
        return { status: "NOT_FOUND" };
      }

      const existing = await findCompletion(habitId, userId, todayKey);
      if (existing) {
        return { status: "ALREADY_CHECKED_IN", habitName: habit.name };
      }

      await addHabitCompletion(habitId, userId, todayKey);

      const completions = await listCompletionsForHabits([habitId], userId);
      const stats = calculateHabitStreaks(
        completions.map((c) => c.completedDate),
        todayKey,
      );
      await persistHabitStreakSnapshot(habitId, userId, {
        currentStreak: stats.currentStreak,
        bestStreak: stats.bestStreak,
        lastCompletedDate: stats.lastCompletedDate,
      });

      return {
        status: "CHECKED_IN",
        habitName: habit.name,
        currentStreak: stats.currentStreak,
      };
    },

    async ensureAndAttachTagToTask({ userId, taskId, tagName }) {
      const taskRows = await db
        .select({ id: tasks.id, title: tasks.title })
        .from(tasks)
        .where(and(eq(tasks.id, taskId), eq(tasks.userId, userId)))
        .limit(1);
      const task = taskRows[0];
      if (!task) {
        return { status: "TASK_NOT_FOUND" };
      }

      const existingTags = await db
        .select()
        .from(tags)
        .where(and(eq(tags.userId, userId), eq(tags.name, tagName)))
        .limit(1);

      let tagRow = existingTags[0];
      if (!tagRow) {
        await db
          .insert(tags)
          .values({
            userId,
            name: tagName,
            color: "#D97706",
          })
          .onConflictDoNothing({
            target: [tags.userId, tags.name],
          });
        const refetched = await db
          .select()
          .from(tags)
          .where(and(eq(tags.userId, userId), eq(tags.name, tagName)))
          .limit(1);
        tagRow = refetched[0]!;
      }

      const existingLink = await db
        .select({ taskId: taskTags.taskId })
        .from(taskTags)
        .where(
          and(eq(taskTags.taskId, task.id), eq(taskTags.tagId, tagRow.id)),
        )
        .limit(1);

      if (existingLink.length > 0) {
        return {
          status: "ALREADY_TAGGED",
          tagName: tagRow.name,
          taskTitle: task.title,
        };
      }

      await db
        .insert(taskTags)
        .values({ taskId: task.id, tagId: tagRow.id })
        .onConflictDoNothing();

      return {
        status: "TAGGED",
        tagId: tagRow.id,
        tagName: tagRow.name,
        taskTitle: task.title,
      };
    },

    async getRecentFinishedFocusSessions(userId, limit) {
      const rows = await db
        .select({
          id: focusSessions.id,
          state: focusSessions.state,
          elapsedSec: focusSessions.elapsedSec,
          plannedDurationSec: focusSessions.plannedDurationSec,
          plannedMinutes: focusSessions.plannedMinutes,
        })
        .from(focusSessions)
        .where(
          and(
            eq(focusSessions.userId, userId),
            eq(focusSessions.sessionType, "FOCUS"),
            inArray(focusSessions.state, ["COMPLETED", "ABANDONED"]),
          ),
        )
        .orderBy(desc(focusSessions.endedAt), desc(focusSessions.startedAt))
        .limit(limit);
      return rows;
    },

    broadcastSse: broadcastToUser,
    httpFetch: fetch,
    resolveHostname: defaultResolveHostname,
    now: () => new Date(),
    isProduction: () => process.env.NODE_ENV === "production",
  };
}

// --- Action Executors ---

async function executeHabitAutoCheckin(
  rule: AutomationRuleRow,
  envelope: DomainEventEnvelope,
  deps: AutomationEngineDeps,
): Promise<ActionExecutionOutcome> {
  const condResult = focusToHabitConditionsSchema.safeParse(
    rule.conditionsJson ?? {},
  );
  const actionResult = focusToHabitActionConfigSchema.safeParse(
    rule.actionConfigJson ?? {},
  );
  if (!condResult.success || !actionResult.success) {
    return {
      status: "FAILED",
      summary: "Invalid rule configuration for habit.auto_checkin",
    };
  }

  const conditions = condResult.data;
  const actionConfig = actionResult.data;
  const taskId =
    typeof envelope.payload.taskId === "string"
      ? envelope.payload.taskId
      : null;

  if (conditions.categoryId || conditions.tagId) {
    if (!taskId) {
      return {
        status: "SKIPPED",
        summary:
          "Completed focus session has no linked task matching category/tag filter",
      };
    }

    const taskInfo = await deps.getTaskMatchInfo(taskId, envelope.userId);
    if (!taskInfo) {
      return {
        status: "SKIPPED",
        summary: "Linked task not found for category/tag check",
      };
    }

    if (conditions.categoryId && taskInfo.categoryId !== conditions.categoryId) {
      return {
        status: "SKIPPED",
        summary: "Task category does not match rule filter",
      };
    }

    if (conditions.tagId && !taskInfo.tagIds.includes(conditions.tagId)) {
      return {
        status: "SKIPPED",
        summary: "Task tags do not match rule filter",
      };
    }
  }

  const timezone = await deps.getUserTimezone(envelope.userId);
  const todayKey = formatLocalDate(deps.now(), timezone);
  const todayMinutes = await deps.getTodayFocusMinutesForFilter({
    userId: envelope.userId,
    timezone,
    todayKey,
    categoryId: conditions.categoryId,
    tagId: conditions.tagId,
  });

  if (todayMinutes < conditions.minFocusMinutes) {
    return {
      status: "SKIPPED",
      summary: `Accumulated ${todayMinutes}m today (threshold: ${conditions.minFocusMinutes}m)`,
      metadata: {
        todayMinutes,
        minFocusMinutes: conditions.minFocusMinutes,
        todayKey,
      },
    };
  }

  const checkIn = await deps.autoCheckInHabitForToday({
    habitId: actionConfig.habitId,
    userId: envelope.userId,
    todayKey,
  });

  if (checkIn.status === "NOT_FOUND") {
    return {
      status: "FAILED",
      summary: "Target habit was not found",
    };
  }

  if (checkIn.status === "ALREADY_CHECKED_IN") {
    return {
      status: "SKIPPED",
      summary: `Habit "${checkIn.habitName}" was already checked in for ${todayKey}`,
      metadata: { habitId: actionConfig.habitId, todayKey },
    };
  }

  const summary = `Auto-checked in habit "${checkIn.habitName}" after ${todayMinutes}m focused today`;
  deps.broadcastSse(envelope.userId, "automation.triggered", {
    ruleId: rule.id,
    ruleName: rule.name,
    actionType: rule.actionType,
    triggerType: envelope.type,
    summary,
    habitId: actionConfig.habitId,
    habitName: checkIn.habitName,
    currentStreak: checkIn.currentStreak,
    todayKey,
    emittedAt: deps.now().toISOString(),
  });

  return {
    status: "SUCCESS",
    summary,
    metadata: {
      habitId: actionConfig.habitId,
      habitName: checkIn.habitName,
      currentStreak: checkIn.currentStreak,
      todayMinutes,
      todayKey,
    },
  };
}

async function executeWebhookDispatch(
  rule: AutomationRuleRow,
  envelope: DomainEventEnvelope,
  deps: AutomationEngineDeps,
): Promise<ActionExecutionOutcome> {
  const actionResult = deepWorkWebhookActionConfigSchema.safeParse(
    rule.actionConfigJson ?? {},
  );
  if (!actionResult.success) {
    return {
      status: "FAILED",
      summary: "Invalid webhook action configuration",
    };
  }

  const config = actionResult.data;
  const validation = validateWebhookUrl(config.url, {
    allowLocalhostHttp: !deps.isProduction(),
  });
  if (!validation.valid || !validation.normalizedUrl) {
    return {
      status: "FAILED",
      summary: `Blocked unsafe webhook URL: ${validation.reason ?? "invalid URL"}`,
    };
  }

  const parsedUrl = new URL(validation.normalizedUrl);
  const hostname = parsedUrl.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const isAllowedLocalhost =
    !deps.isProduction() &&
    parsedUrl.protocol === "http:" &&
    hostname === "localhost";

  if (!isAllowedLocalhost && deps.resolveHostname) {
    try {
      const addresses = await deps.resolveHostname(hostname);
      if (addresses.length === 0) {
        return {
          status: "FAILED",
          summary: "Webhook hostname could not be resolved",
        };
      }
      for (const ip of addresses) {
        if (isPrivateOrReservedIp(ip)) {
          return {
            status: "FAILED",
            summary:
              "Blocked webhook destination resolving to a private or reserved IP address",
          };
        }
      }
    } catch {
      return {
        status: "FAILED",
        summary: "Webhook DNS lookup failed",
      };
    }
  }

  const timestamp = String(Math.floor(deps.now().getTime() / 1000));
  const bodyObj = buildWebhookBody({
    format: config.format,
    envelope,
    ruleName: rule.name,
    activeMessage: config.activeMessage,
    clearMessage: config.clearMessage,
  });
  const rawBody = JSON.stringify(bodyObj);

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "X-FocusFlow-Event": envelope.type,
    "X-FocusFlow-Timestamp": timestamp,
  };
  if (config.secret && config.secret.length > 0) {
    headers["X-FocusFlow-Signature"] = computeWebhookSignature(
      config.secret,
      timestamp,
      rawBody,
    );
  }

  try {
    const response = await deps.httpFetch(validation.normalizedUrl, {
      method: "POST",
      headers,
      body: rawBody,
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    });

    if (!response.ok) {
      return {
        status: "FAILED",
        summary: `Webhook responded with HTTP ${response.status}`,
        metadata: { statusCode: response.status, format: config.format },
      };
    }

    return {
      status: "SUCCESS",
      summary: `Dispatched ${config.format} webhook for ${envelope.type} (HTTP ${response.status})`,
      metadata: { statusCode: response.status, format: config.format },
    };
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Webhook request failed";
    return {
      status: "FAILED",
      summary: `Webhook delivery error: ${message}`,
    };
  }
}

async function executeTagNeedsBreakdown(
  rule: AutomationRuleRow,
  envelope: DomainEventEnvelope,
  deps: AutomationEngineDeps,
): Promise<ActionExecutionOutcome> {
  const condResult = procrastinationBreakerConditionsSchema.safeParse(
    rule.conditionsJson ?? {},
  );
  const actionResult = procrastinationBreakerActionConfigSchema.safeParse(
    rule.actionConfigJson ?? {},
  );
  if (!condResult.success || !actionResult.success) {
    return {
      status: "FAILED",
      summary: "Invalid configuration for task.tag_needs_breakdown",
    };
  }

  const conditions = condResult.data;
  const actionConfig = actionResult.data;

  const taskId =
    typeof envelope.payload.taskId === "string"
      ? envelope.payload.taskId
      : null;
  const overdueDays =
    typeof envelope.payload.overdueDays === "number"
      ? envelope.payload.overdueDays
      : 0;

  if (!taskId) {
    return {
      status: "SKIPPED",
      summary: "Event payload missing taskId",
    };
  }

  if (overdueDays < conditions.overdueDaysThreshold) {
    return {
      status: "SKIPPED",
      summary: `Task overdue ${overdueDays}d is below threshold (${conditions.overdueDaysThreshold}d)`,
      metadata: {
        taskId,
        overdueDays,
        overdueDaysThreshold: conditions.overdueDaysThreshold,
      },
    };
  }

  const result = await deps.ensureAndAttachTagToTask({
    userId: envelope.userId,
    taskId,
    tagName: actionConfig.tagName,
  });

  if (result.status === "TASK_NOT_FOUND") {
    return {
      status: "FAILED",
      summary: "Overdue task was not found",
    };
  }

  if (result.status === "ALREADY_TAGGED") {
    return {
      status: "SKIPPED",
      summary: `Task "${result.taskTitle}" already has tag "${result.tagName}"`,
      metadata: { taskId, tagName: result.tagName },
    };
  }

  const summary = `Tagged overdue task "${result.taskTitle}" with "${result.tagName}"`;
  deps.broadcastSse(envelope.userId, "automation.triggered", {
    ruleId: rule.id,
    ruleName: rule.name,
    actionType: rule.actionType,
    triggerType: envelope.type,
    summary,
    taskId,
    taskTitle: result.taskTitle,
    tagId: result.tagId,
    tagName: result.tagName,
    emittedAt: deps.now().toISOString(),
  });

  return {
    status: "SUCCESS",
    summary,
    metadata: {
      taskId,
      tagId: result.tagId,
      tagName: result.tagName,
      overdueDays,
    },
  };
}

async function executeFatigueNudge(
  rule: AutomationRuleRow,
  envelope: DomainEventEnvelope,
  deps: AutomationEngineDeps,
): Promise<ActionExecutionOutcome> {
  const condResult = fatigueCircuitBreakerConditionsSchema.safeParse(
    rule.conditionsJson ?? {},
  );
  const actionResult = fatigueCircuitBreakerActionConfigSchema.safeParse(
    rule.actionConfigJson ?? {},
  );
  if (!condResult.success || !actionResult.success) {
    return {
      status: "FAILED",
      summary: "Invalid configuration for ui.fatigue_nudge",
    };
  }

  const conditions = condResult.data;
  const actionConfig = actionResult.data;

  const recent = await deps.getRecentFinishedFocusSessions(
    envelope.userId,
    conditions.consecutiveAbandons,
  );

  if (recent.length < conditions.consecutiveAbandons) {
    return {
      status: "SKIPPED",
      summary: `Only ${recent.length} finished session(s); need ${conditions.consecutiveAbandons} consecutive abandons`,
      metadata: {
        recentCount: recent.length,
        required: conditions.consecutiveAbandons,
      },
    };
  }

  const allShortAbandons = recent.every((session) => {
    if (session.state !== "ABANDONED") return false;
    const plannedSec =
      session.plannedDurationSec && session.plannedDurationSec > 0
        ? session.plannedDurationSec
        : Math.max(60, session.plannedMinutes * 60);
    const ratio = session.elapsedSec / plannedSec;
    return ratio <= conditions.maxCompletionRatio;
  });

  if (!allShortAbandons) {
    return {
      status: "SKIPPED",
      summary: `Recent ${conditions.consecutiveAbandons} sessions did not meet consecutive short-abandon criteria`,
    };
  }

  const summary = `Detected ${conditions.consecutiveAbandons} consecutive short abandoned focus blocks — suggesting a ${actionConfig.breakMinutes}m recovery break or quick win`;
  deps.broadcastSse(envelope.userId, "automation.triggered", {
    ruleId: rule.id,
    ruleName: rule.name,
    actionType: rule.actionType,
    triggerType: envelope.type,
    summary,
    breakMinutes: actionConfig.breakMinutes,
    consecutiveAbandons: conditions.consecutiveAbandons,
    suggestion: `Take a ${actionConfig.breakMinutes}-minute reset break or switch to a 10-minute quick win.`,
    emittedAt: deps.now().toISOString(),
  });

  return {
    status: "SUCCESS",
    summary,
    metadata: {
      breakMinutes: actionConfig.breakMinutes,
      consecutiveAbandons: conditions.consecutiveAbandons,
      sessionIds: recent.map((s) => s.id),
    },
  };
}

// --- Core Evaluator ---

export async function evaluateDomainEvent(
  envelope: DomainEventEnvelope,
  customDeps?: Partial<AutomationEngineDeps>,
): Promise<AutomationExecutionSummary[]> {
  if (envelope.depth >= 1) {
    return [];
  }

  const deps: AutomationEngineDeps = {
    ...createDefaultAutomationDeps(),
    ...customDeps,
  };

  const rules = await deps.fetchRules(envelope.userId, envelope.type);
  const results: AutomationExecutionSummary[] = [];

  for (const rule of rules) {
    const alreadyRan = await deps.hasExistingRun(rule.id, envelope.eventId);
    if (alreadyRan) {
      results.push({
        ruleId: rule.id,
        status: "SKIPPED",
        summary: "Duplicate event already evaluated for this rule",
        skippedDuplicate: true,
      });
      continue;
    }

    let outcome: ActionExecutionOutcome;
    try {
      switch (rule.actionType) {
        case "habit.auto_checkin":
          outcome = await executeHabitAutoCheckin(rule, envelope, deps);
          break;
        case "webhook.dispatch":
          outcome = await executeWebhookDispatch(rule, envelope, deps);
          break;
        case "task.tag_needs_breakdown":
          outcome = await executeTagNeedsBreakdown(rule, envelope, deps);
          break;
        case "ui.fatigue_nudge":
          outcome = await executeFatigueNudge(rule, envelope, deps);
          break;
        default:
          outcome = {
            status: "FAILED",
            summary: `Unsupported action type: ${String(rule.actionType)}`,
          };
      }
    } catch (error) {
      outcome = {
        status: "FAILED",
        summary:
          error instanceof Error
            ? `Unexpected error: ${error.message}`
            : "Unexpected automation execution error",
      };
    }

    await deps.recordRun({
      ruleId: rule.id,
      userId: envelope.userId,
      eventId: envelope.eventId,
      triggerType: envelope.type,
      status: outcome.status,
      summary: outcome.summary,
      metadataJson: outcome.metadata ?? null,
    });

    results.push({
      ruleId: rule.id,
      status: outcome.status,
      summary: outcome.summary,
    });
  }

  return results;
}

// --- Rollover Overdue Audit Helper for pg-boss Worker ---

export function buildOverdueStreakEventId(
  taskId: string,
  dateKey: string,
): string {
  return `overdue:${taskId}:${dateKey}`;
}

export async function runRolloverOverdueAudit(
  options: { userId?: string; minOverdueDays?: number; now?: Date } = {},
): Promise<{ evaluatedTasks: number; emittedEvents: number }> {
  const now = options.now ?? new Date();
  const minOverdueDays = options.minOverdueDays ?? 3;
  const cutoff = new Date(now.getTime() - minOverdueDays * 24 * 60 * 60 * 1000);
  const dayKey = formatLocalDate(now, "UTC");

  const conditions = [
    ne(tasks.status, "COMPLETED"),
    isNotNull(tasks.dueDate),
    lt(tasks.dueDate, cutoff),
  ];
  if (options.userId) {
    conditions.push(eq(tasks.userId, options.userId));
  }

  const overdueTasks = await db
    .select({
      id: tasks.id,
      userId: tasks.userId,
      title: tasks.title,
      dueDate: tasks.dueDate,
    })
    .from(tasks)
    .where(and(...conditions));

  let emittedEvents = 0;
  for (const task of overdueTasks) {
    if (!task.dueDate) continue;
    const overdueDays = Math.floor(
      (now.getTime() - task.dueDate.getTime()) / (24 * 60 * 60 * 1000),
    );
    if (overdueDays < minOverdueDays) continue;

    const result = await emitDomainEvent({
      userId: task.userId,
      type: "task.overdue_streak",
      eventId: buildOverdueStreakEventId(task.id, dayKey),
      payload: {
        taskId: task.id,
        taskTitle: task.title,
        dueDate: task.dueDate.toISOString(),
        overdueDays,
      },
    });
    if (result.emitted) {
      emittedEvents += 1;
    }
  }

  return {
    evaluatedTasks: overdueTasks.length,
    emittedEvents,
  };
}
