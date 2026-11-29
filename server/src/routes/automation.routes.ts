import crypto from "node:crypto";
import dns from "node:dns/promises";
import net from "node:net";
import { and, desc, eq } from "drizzle-orm";
import {
  Router,
  type NextFunction,
  type Request,
  type Response,
  type Router as ExpressRouter,
} from "express";
import { z } from "zod";
import {
  automationActionTypeSchema,
  automationRecipeKeySchema,
  automationTriggerTypeSchema,
  deepWorkWebhookActionConfigSchema,
  fatigueCircuitBreakerActionConfigSchema,
  fatigueCircuitBreakerConditionsSchema,
  focusToHabitActionConfigSchema,
  focusToHabitConditionsSchema,
  procrastinationBreakerActionConfigSchema,
  procrastinationBreakerConditionsSchema,
  type AutomationActionType,
  type AutomationRecipeKey,
  type AutomationRuleDTO,
  type AutomationRunDTO,
  type AutomationTriggerType,
} from "../../../shared/types/automations.js";
import { db } from "../../../src/db/index.js";
import { automationRules, automationRuns } from "../../../src/db/schema.js";
import { Errors } from "../lib/errors.js";
import { authMiddleware } from "../middlewares/auth.middleware.js";
import {
  buildWebhookBody,
  computeWebhookSignature,
  isPrivateOrReservedIp,
  validateWebhookUrl,
} from "../services/automations/automationEngine.js";

// --- Built-In Recipe Catalog ---

export interface AutomationRecipeDefinition {
  recipeKey: AutomationRecipeKey;
  name: string;
  description: string;
  triggerType: AutomationTriggerType;
  actionType: AutomationActionType;
  defaultConditions: Record<string, unknown>;
  defaultActionConfig: Record<string, unknown>;
}

export const AUTOMATION_RECIPES: AutomationRecipeDefinition[] = [
  {
    recipeKey: "focus_to_habit",
    name: "Focus to Habit Auto Check-In",
    description:
      "Automatically check in a daily habit once your focused minutes for a category or tag reach your daily target.",
    triggerType: "focus.completed",
    actionType: "habit.auto_checkin",
    defaultConditions: { minFocusMinutes: 25 },
    defaultActionConfig: { habitId: "" },
  },
  {
    recipeKey: "deep_work_webhook",
    name: "Deep Work Status Webhook",
    description:
      "Notify Slack, Discord, or a custom HTTPS endpoint when a focus block starts, pauses, or finishes.",
    triggerType: "focus.started",
    actionType: "webhook.dispatch",
    defaultConditions: {},
    defaultActionConfig: {
      url: "",
      format: "generic",
      activeMessage: "In Deep Work — replies may be delayed",
      clearMessage: "Deep Work complete — back online",
    },
  },
  {
    recipeKey: "procrastination_breaker",
    name: "Procrastination Breaker",
    description:
      "Flag tasks overdue for 3+ days with a needs-breakdown tag so you can split them into smaller steps.",
    triggerType: "task.overdue_streak",
    actionType: "task.tag_needs_breakdown",
    defaultConditions: { overdueDaysThreshold: 3 },
    defaultActionConfig: { tagName: "needs-breakdown" },
  },
  {
    recipeKey: "fatigue_circuit_breaker",
    name: "Fatigue Circuit Breaker",
    description:
      "Detect consecutive short abandoned focus blocks and suggest a recovery break or quick-win task.",
    triggerType: "focus.abandoned",
    actionType: "ui.fatigue_nudge",
    defaultConditions: { consecutiveAbandons: 2, maxCompletionRatio: 0.5 },
    defaultActionConfig: { breakMinutes: 15 },
  },
];

// --- Validators ---

const uuidParamSchema = z.string().uuid("Invalid rule ID");

const createAutomationRuleSchema = z.object({
  name: z.string().trim().min(1, "Rule name is required").max(120),
  recipeKey: automationRecipeKeySchema.nullable().optional(),
  enabled: z.boolean().optional().default(true),
  triggerType: automationTriggerTypeSchema,
  conditionsJson: z.record(z.string(), z.unknown()).optional().default({}),
  actionType: automationActionTypeSchema,
  actionConfigJson: z.record(z.string(), z.unknown()).optional().default({}),
});

const updateAutomationRuleSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    enabled: z.boolean().optional(),
    conditionsJson: z.record(z.string(), z.unknown()).optional(),
    actionConfigJson: z.record(z.string(), z.unknown()).optional(),
  })
  .refine(
    (v) =>
      v.name !== undefined ||
      v.enabled !== undefined ||
      v.conditionsJson !== undefined ||
      v.actionConfigJson !== undefined,
    { message: "Provide at least one field to update" },
  );

function validateRuleConfigOrThrow(
  actionType: AutomationActionType,
  conditionsJson: Record<string, unknown>,
  actionConfigJson: Record<string, unknown>,
): {
  normalizedConditions: Record<string, unknown>;
  normalizedActionConfig: Record<string, unknown>;
} {
  switch (actionType) {
    case "habit.auto_checkin": {
      const cond = focusToHabitConditionsSchema.safeParse(conditionsJson);
      if (!cond.success) {
        throw Errors.badRequest(
          cond.error.issues[0]?.message ||
            "Invalid conditions for habit.auto_checkin",
        );
      }
      const action = focusToHabitActionConfigSchema.safeParse(actionConfigJson);
      if (!action.success) {
        throw Errors.badRequest(
          action.error.issues[0]?.message ||
            "Valid habitId is required for habit.auto_checkin",
        );
      }
      return {
        normalizedConditions: cond.data as Record<string, unknown>,
        normalizedActionConfig: action.data as Record<string, unknown>,
      };
    }
    case "webhook.dispatch": {
      const action = deepWorkWebhookActionConfigSchema.safeParse(actionConfigJson);
      if (!action.success) {
        throw Errors.badRequest(
          action.error.issues[0]?.message ||
            "Valid webhook configuration is required",
        );
      }
      const urlCheck = validateWebhookUrl(action.data.url, {
        allowLocalhostHttp: process.env.NODE_ENV !== "production",
      });
      if (!urlCheck.valid || !urlCheck.normalizedUrl) {
        throw Errors.badRequest(
          urlCheck.reason || "Webhook URL is not permitted",
        );
      }
      return {
        normalizedConditions: conditionsJson,
        normalizedActionConfig: {
          ...action.data,
          url: urlCheck.normalizedUrl,
        },
      };
    }
    case "task.tag_needs_breakdown": {
      const cond =
        procrastinationBreakerConditionsSchema.safeParse(conditionsJson);
      if (!cond.success) {
        throw Errors.badRequest(
          cond.error.issues[0]?.message ||
            "Invalid overdueDaysThreshold condition",
        );
      }
      const action =
        procrastinationBreakerActionConfigSchema.safeParse(actionConfigJson);
      if (!action.success) {
        throw Errors.badRequest(
          action.error.issues[0]?.message || "Invalid tagName configuration",
        );
      }
      return {
        normalizedConditions: cond.data as Record<string, unknown>,
        normalizedActionConfig: action.data as Record<string, unknown>,
      };
    }
    case "ui.fatigue_nudge": {
      const cond =
        fatigueCircuitBreakerConditionsSchema.safeParse(conditionsJson);
      if (!cond.success) {
        throw Errors.badRequest(
          cond.error.issues[0]?.message ||
            "Invalid fatigue circuit breaker conditions",
        );
      }
      const action =
        fatigueCircuitBreakerActionConfigSchema.safeParse(actionConfigJson);
      if (!action.success) {
        throw Errors.badRequest(
          action.error.issues[0]?.message || "Invalid breakMinutes setting",
        );
      }
      return {
        normalizedConditions: cond.data as Record<string, unknown>,
        normalizedActionConfig: action.data as Record<string, unknown>,
      };
    }
  }
}

function toRuleDTO(row: typeof automationRules.$inferSelect): AutomationRuleDTO {
  return {
    id: row.id,
    userId: row.userId,
    name: row.name,
    recipeKey: (row.recipeKey as AutomationRecipeKey | null) ?? null,
    enabled: row.enabled,
    triggerType: row.triggerType,
    conditionsJson: row.conditionsJson ?? {},
    actionType: row.actionType,
    actionConfigJson: row.actionConfigJson ?? {},
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

// --- Routes ---

const router: ExpressRouter = Router();
router.use(authMiddleware);

router.get("/recipes", (_req: Request, res: Response) => {
  return res.status(200).json({
    success: true,
    data: AUTOMATION_RECIPES,
  });
});

router.get(
  "/rules",
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const userId = req.user?.userId;
      if (!userId) throw Errors.unauthorized();

      const rows = await db
        .select()
        .from(automationRules)
        .where(eq(automationRules.userId, userId))
        .orderBy(desc(automationRules.createdAt));

      return res.status(200).json({
        success: true,
        data: rows.map(toRuleDTO),
      });
    } catch (error) {
      return next(error);
    }
  },
);

router.post(
  "/rules",
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const userId = req.user?.userId;
      if (!userId) throw Errors.unauthorized();

      const parsed = createAutomationRuleSchema.parse(req.body);
      const { normalizedConditions, normalizedActionConfig } =
        validateRuleConfigOrThrow(
          parsed.actionType,
          parsed.conditionsJson,
          parsed.actionConfigJson,
        );

      const inserted = await db
        .insert(automationRules)
        .values({
          userId,
          name: parsed.name,
          recipeKey: parsed.recipeKey ?? null,
          enabled: parsed.enabled,
          triggerType: parsed.triggerType,
          conditionsJson: normalizedConditions,
          actionType: parsed.actionType,
          actionConfigJson: normalizedActionConfig,
        })
        .returning();

      return res.status(201).json({
        success: true,
        message: "Automation rule created",
        data: toRuleDTO(inserted[0]!),
      });
    } catch (error) {
      return next(error);
    }
  },
);

router.patch(
  "/rules/:id",
  async (req: Request<{ id: string }>, res: Response, next: NextFunction) => {
    try {
      const userId = req.user?.userId;
      if (!userId) throw Errors.unauthorized();

      const ruleId = uuidParamSchema.parse(req.params.id);
      const existingRows = await db
        .select()
        .from(automationRules)
        .where(
          and(
            eq(automationRules.id, ruleId),
            eq(automationRules.userId, userId),
          ),
        )
        .limit(1);
      const existing = existingRows[0];
      if (!existing) {
        throw Errors.notFound("Automation rule not found");
      }

      const parsed = updateAutomationRuleSchema.parse(req.body);
      const nextConditions = parsed.conditionsJson ?? existing.conditionsJson;
      const nextActionConfig =
        parsed.actionConfigJson ?? existing.actionConfigJson;

      let validatedConditions = existing.conditionsJson;
      let validatedActionConfig = existing.actionConfigJson;
      if (
        parsed.conditionsJson !== undefined ||
        parsed.actionConfigJson !== undefined
      ) {
        const validated = validateRuleConfigOrThrow(
          existing.actionType,
          nextConditions,
          nextActionConfig,
        );
        validatedConditions = validated.normalizedConditions;
        validatedActionConfig = validated.normalizedActionConfig;
      }

      const updated = await db
        .update(automationRules)
        .set({
          ...(parsed.name !== undefined ? { name: parsed.name } : {}),
          ...(parsed.enabled !== undefined ? { enabled: parsed.enabled } : {}),
          conditionsJson: validatedConditions,
          actionConfigJson: validatedActionConfig,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(automationRules.id, ruleId),
            eq(automationRules.userId, userId),
          ),
        )
        .returning();

      return res.status(200).json({
        success: true,
        message: "Automation rule updated",
        data: toRuleDTO(updated[0]!),
      });
    } catch (error) {
      return next(error);
    }
  },
);

router.delete(
  "/rules/:id",
  async (req: Request<{ id: string }>, res: Response, next: NextFunction) => {
    try {
      const userId = req.user?.userId;
      if (!userId) throw Errors.unauthorized();

      const ruleId = uuidParamSchema.parse(req.params.id);
      const deleted = await db
        .delete(automationRules)
        .where(
          and(
            eq(automationRules.id, ruleId),
            eq(automationRules.userId, userId),
          ),
        )
        .returning({ id: automationRules.id });

      if (deleted.length === 0) {
        throw Errors.notFound("Automation rule not found");
      }

      return res.status(200).json({
        success: true,
        message: "Automation rule deleted",
      });
    } catch (error) {
      return next(error);
    }
  },
);

router.post(
  "/rules/:id/test",
  async (req: Request<{ id: string }>, res: Response, next: NextFunction) => {
    try {
      const userId = req.user?.userId;
      if (!userId) throw Errors.unauthorized();

      const ruleId = uuidParamSchema.parse(req.params.id);
      const rows = await db
        .select()
        .from(automationRules)
        .where(
          and(
            eq(automationRules.id, ruleId),
            eq(automationRules.userId, userId),
          ),
        )
        .limit(1);
      const rule = rows[0];
      if (!rule) {
        throw Errors.notFound("Automation rule not found");
      }

      const testEventId = `test:${crypto.randomUUID()}`;
      const now = new Date();

      if (rule.actionType === "webhook.dispatch") {
        const config = deepWorkWebhookActionConfigSchema.parse(
          rule.actionConfigJson,
        );
        const urlCheck = validateWebhookUrl(config.url, {
          allowLocalhostHttp: process.env.NODE_ENV !== "production",
        });
        if (!urlCheck.valid || !urlCheck.normalizedUrl) {
          throw Errors.badRequest(
            urlCheck.reason || "Webhook URL is not permitted",
          );
        }

        const parsedUrl = new URL(urlCheck.normalizedUrl);
        const hostname = parsedUrl.hostname.toLowerCase().replace(/^\[|\]$/g, "");
        const isAllowedLocalhost =
          process.env.NODE_ENV !== "production" &&
          parsedUrl.protocol === "http:" &&
          hostname === "localhost";

        if (!isAllowedLocalhost) {
          const addresses =
            net.isIP(hostname) !== 0
              ? [hostname]
              : (await dns.lookup(hostname, { all: true })).map((r) => r.address);
          if (
            addresses.length === 0 ||
            addresses.some((ip) => isPrivateOrReservedIp(ip))
          ) {
            throw Errors.badRequest(
              "Webhook destination resolves to a blocked private or reserved IP address",
            );
          }
        }

        const timestamp = String(Math.floor(now.getTime() / 1000));
        const bodyObj = buildWebhookBody({
          format: config.format,
          ruleName: rule.name,
          activeMessage: config.activeMessage,
          clearMessage: config.clearMessage,
          envelope: {
            eventId: testEventId,
            userId,
            type: rule.triggerType,
            occurredAt: now.toISOString(),
            depth: 0,
            payload: {
              test: true,
              taskTitle: "FocusFlow Test Ping",
            },
          },
        });
        const rawBody = JSON.stringify(bodyObj);
        const headers: Record<string, string> = {
          "Content-Type": "application/json",
          "X-FocusFlow-Event": rule.triggerType,
          "X-FocusFlow-Timestamp": timestamp,
        };
        if (config.secret) {
          headers["X-FocusFlow-Signature"] = computeWebhookSignature(
            config.secret,
            timestamp,
            rawBody,
          );
        }

        const startedAt = Date.now();
        let ok = false;
        let statusCode: number | null = null;
        let errorMsg: string | undefined;

        try {
          const response = await fetch(urlCheck.normalizedUrl, {
            method: "POST",
            headers,
            body: rawBody,
            redirect: "error",
            signal: AbortSignal.timeout(5000),
          });
          statusCode = response.status;
          ok = response.ok;
          if (!ok) {
            errorMsg = `Webhook responded with HTTP ${response.status}`;
          }
        } catch (err) {
          errorMsg =
            err instanceof Error ? err.message : "Webhook test request failed";
        }

        const latencyMs = Date.now() - startedAt;
        await db.insert(automationRuns).values({
          ruleId: rule.id,
          userId,
          eventId: testEventId,
          triggerType: rule.triggerType,
          status: ok ? "SUCCESS" : "FAILED",
          summary: ok
            ? `Test webhook ping succeeded (HTTP ${statusCode} in ${latencyMs}ms)`
            : `Test webhook ping failed: ${errorMsg ?? "Unknown error"}`,
          metadataJson: { test: true, statusCode, latencyMs },
        });

        return res.status(200).json({
          success: true,
          data: {
            ok,
            statusCode,
            latencyMs,
            ...(errorMsg ? { error: errorMsg } : {}),
          },
        });
      }

      // Non-webhook synthetic test: validate configuration & log test run
      validateRuleConfigOrThrow(
        rule.actionType,
        rule.conditionsJson,
        rule.actionConfigJson,
      );

      const summary = `Synthetic configuration check passed for "${rule.name}" (${rule.actionType})`;
      await db.insert(automationRuns).values({
        ruleId: rule.id,
        userId,
        eventId: testEventId,
        triggerType: rule.triggerType,
        status: "SUCCESS",
        summary,
        metadataJson: { test: true, actionType: rule.actionType },
      });

      return res.status(200).json({
        success: true,
        data: {
          ok: true,
          summary,
        },
      });
    } catch (error) {
      return next(error);
    }
  },
);

router.get("/runs", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.user?.userId;
    if (!userId) throw Errors.unauthorized();

    const rows = await db
      .select({
        id: automationRuns.id,
        ruleId: automationRuns.ruleId,
        ruleName: automationRules.name,
        userId: automationRuns.userId,
        eventId: automationRuns.eventId,
        triggerType: automationRuns.triggerType,
        status: automationRuns.status,
        summary: automationRuns.summary,
        metadataJson: automationRuns.metadataJson,
        executedAt: automationRuns.executedAt,
      })
      .from(automationRuns)
      .innerJoin(automationRules, eq(automationRuns.ruleId, automationRules.id))
      .where(eq(automationRuns.userId, userId))
      .orderBy(desc(automationRuns.executedAt))
      .limit(30);

    const data: Array<AutomationRunDTO & { ruleName: string }> = rows.map(
      (r) => ({
        id: r.id,
        ruleId: r.ruleId,
        ruleName: r.ruleName,
        userId: r.userId,
        eventId: r.eventId,
        triggerType: r.triggerType,
        status: r.status,
        summary: r.summary,
        metadataJson: r.metadataJson ?? null,
        executedAt: r.executedAt.toISOString(),
      }),
    );

    return res.status(200).json({
      success: true,
      data,
    });
  } catch (error) {
    return next(error);
  }
});

export default router;
