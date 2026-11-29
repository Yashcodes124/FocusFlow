import crypto from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import {
  Router,
  type NextFunction,
  type Request,
  type Response,
  type Router as ExpressRouter,
} from "express";
import { z } from "zod";
import { db } from "../../../src/db/index.js";
import { apiKeys, tasks } from "../../../src/db/schema.js";
import { Errors } from "../lib/errors.js";
import {
  authenticateApiKey,
  extractRawApiKey,
  hashApiKey,
} from "../middlewares/apiKeyAuth.middleware.js";
import {
  createTaskService,
  updateTaskService,
} from "../services/task.service.js";
import type { TaskPriority } from "../repositories/task.repository.js";

const router: ExpressRouter = Router();

const inboundEmailSchema = z.object({
  from: z.string().trim().min(1, "Sender is required").max(320),
  subject: z.string().trim().min(1, "Subject is required").max(300),
  textBody: z.string().max(20000).optional().nullable(),
  htmlBody: z.string().max(50000).optional().nullable(),
  messageId: z.string().trim().min(1).max(300).optional().nullable(),
  priority: z
    .enum(["LOW", "MEDIUM", "HIGH", "low", "medium", "high"])
    .optional(),
});

const HIGH_TOKEN_RE = /(?:\[(?:high|p1)\]|!urgent\b)/gi;
const LOW_TOKEN_RE = /(?:\[(?:low|p3)\])/gi;

function sanitizeExternalUrl(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return parsed.toString().slice(0, 500);
    }
    return null;
  } catch {
    return null;
  }
}

function timingSafeHexEqual(aHex: string, bHex: string): boolean {
  const aBuf = Buffer.from(aHex, "utf8");
  const bBuf = Buffer.from(bHex, "utf8");
  if (aBuf.length !== bBuf.length) return false;
  return crypto.timingSafeEqual(aBuf, bBuf);
}

export function verifyGithubHmacSignature(
  rawBody: Buffer,
  webhookSecret: string,
  signatureHeader: string,
): boolean {
  if (!signatureHeader.startsWith("sha256=")) return false;
  const expected = `sha256=${crypto
    .createHmac("sha256", webhookSecret)
    .update(rawBody)
    .digest("hex")}`;
  return timingSafeHexEqual(expected, signatureHeader.trim());
}

export function parseSubjectPriorityAndTitle(
  rawSubject: string,
  explicitPriority?: string,
): { title: string; priority: TaskPriority } {
  let parsedPriority: TaskPriority = "MEDIUM";
  if (explicitPriority) {
    const upper = explicitPriority.toUpperCase();
    if (upper === "HIGH" || upper === "MEDIUM" || upper === "LOW") {
      parsedPriority = upper;
    }
  } else if (HIGH_TOKEN_RE.test(rawSubject)) {
    parsedPriority = "HIGH";
  } else if (LOW_TOKEN_RE.test(rawSubject)) {
    parsedPriority = "LOW";
  }

  HIGH_TOKEN_RE.lastIndex = 0;
  LOW_TOKEN_RE.lastIndex = 0;

  const cleaned = rawSubject
    .replace(HIGH_TOKEN_RE, "")
    .replace(LOW_TOKEN_RE, "")
    .replace(/\s+/g, " ")
    .trim();

  const title = (cleaned.length > 0 ? cleaned : rawSubject.trim()).slice(0, 140);
  return { title, priority: parsedPriority };
}

export function stripHtmlToPlainText(html: string): string {
  const withoutScripts = html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ");

  const withBreaks = withoutScripts
    .replace(/<\s*br\s*\/?>/gi, "\n")
    .replace(/<\/\s*(?:p|div|li|tr|h[1-6])\s*>/gi, "\n");

  const stripped = withBreaks.replace(/<[^>]+>/g, " ");

  return stripped
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

async function findExternalTask(
  userId: string,
  externalSource: string,
  externalId: string,
) {
  const rows = await db
    .select()
    .from(tasks)
    .where(
      and(
        eq(tasks.userId, userId),
        eq(tasks.externalSource, externalSource),
        eq(tasks.externalId, externalId),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

/**
 * POST /api/ingest/github/:keyPrefix
 * Verifies GitHub `X-Hub-Signature-256` against the raw request body using the
 * user's active key `webhookSecret` (or falls back to `X-API-Key` / Bearer key
 * matching the prefix for manual curl testing when no signature header is sent).
 */
router.post(
  "/github/:keyPrefix",
  async (
    req: Request<{ keyPrefix: string }>,
    res: Response,
    next: NextFunction,
  ) => {
    try {
      const keyPrefix = req.params.keyPrefix?.trim();
      if (!keyPrefix || keyPrefix.length > 32) {
        return res.status(401).json({
          success: false,
          code: "UNAUTHORIZED",
          message: "Invalid webhook key prefix",
        });
      }

      const candidateKeys = await db
        .select({
          id: apiKeys.id,
          userId: apiKeys.userId,
          keyHash: apiKeys.keyHash,
          scopes: apiKeys.scopes,
          webhookSecret: apiKeys.webhookSecret,
        })
        .from(apiKeys)
        .where(and(eq(apiKeys.keyPrefix, keyPrefix), isNull(apiKeys.revokedAt)));

      if (candidateKeys.length === 0) {
        return res.status(401).json({
          success: false,
          code: "UNAUTHORIZED",
          message: "Unknown or revoked webhook key",
        });
      }

      const signatureHeader = req.headers["x-hub-signature-256"];
      let matchedKey: (typeof candidateKeys)[number] | undefined;

      if (typeof signatureHeader === "string" && signatureHeader.trim()) {
        const rawBody =
          req.rawBody ?? Buffer.from(JSON.stringify(req.body ?? {}), "utf8");
        matchedKey = candidateKeys.find(
          (k) =>
            Boolean(k.webhookSecret) &&
            Array.isArray(k.scopes) &&
            k.scopes.includes("ingest:write") &&
            verifyGithubHmacSignature(rawBody, k.webhookSecret!, signatureHeader),
        );
      } else {
        const rawApiKey = extractRawApiKey(req);
        if (rawApiKey) {
          const digest = hashApiKey(rawApiKey);
          matchedKey = candidateKeys.find(
            (k) =>
              timingSafeHexEqual(k.keyHash, digest) &&
              Array.isArray(k.scopes) &&
              k.scopes.includes("ingest:write"),
          );
        }
      }

      if (!matchedKey) {
        return res.status(401).json({
          success: false,
          code: "UNAUTHORIZED",
          message: "Invalid GitHub webhook signature or API key",
        });
      }

      const userId = matchedKey.userId;
      void db
        .update(apiKeys)
        .set({ lastUsedAt: new Date() })
        .where(eq(apiKeys.id, matchedKey.id))
        .catch(() => undefined);

      const eventHeader = req.headers["x-github-event"];
      const eventName =
        typeof eventHeader === "string"
          ? eventHeader.trim().toLowerCase()
          : "";

      if (eventName === "ping") {
        return res.status(200).json({
          success: true,
          ok: true,
          message: "GitHub webhook connected",
        });
      }

      const body = (req.body ?? {}) as Record<string, unknown>;
      const action =
        typeof body.action === "string" ? body.action.trim().toLowerCase() : "";
      const repoObj = (body.repository ?? {}) as Record<string, unknown>;
      const repoFullName =
        typeof repoObj.full_name === "string" && repoObj.full_name.trim()
          ? repoObj.full_name.trim()
          : "unknown/repo";

      if (eventName === "issues") {
        const issue = (body.issue ?? {}) as Record<string, unknown>;
        const issueNumber =
          typeof issue.number === "number" ? issue.number : null;
        const issueTitle =
          typeof issue.title === "string" ? issue.title.trim() : "";

        if (!issueNumber || !issueTitle) {
          throw Errors.badRequest("Invalid GitHub issues payload");
        }

        const externalId = `github:${repoFullName}#${issueNumber}`;
        const externalUrl = sanitizeExternalUrl(issue.html_url);
        const taskTitle = `#${issueNumber}: ${issueTitle}`.slice(0, 140);
        const issueBody =
          typeof issue.body === "string" && issue.body.trim()
            ? issue.body.trim().slice(0, 1800)
            : null;
        const description = [
          `GitHub Issue in ${repoFullName}`,
          externalUrl ? `URL: ${externalUrl}` : null,
          issueBody,
        ]
          .filter(Boolean)
          .join("\n\n")
          .slice(0, 2000);

        if (action === "opened" || action === "assigned" || action === "reopened") {
          const existing = await findExternalTask(userId, "github", externalId);
          if (existing) {
            const updated = await updateTaskService(existing.id, userId, {
              title: taskTitle,
              ...(action === "reopened" && existing.status === "COMPLETED"
                ? { status: "TODO" }
                : {}),
            });
            return res.status(200).json({
              success: true,
              data: { task: updated, deduplicated: true },
            });
          }

          const created = await createTaskService(
            {
              title: taskTitle,
              description,
              priority: "MEDIUM",
              status: "TODO",
              color: "#0F766E",
              emailReminderOptIn: false,
              calendarReminderOptIn: false,
              pitfallsToAvoid: [],
              isImportant: false,
              tagIds: [],
              externalSource: "github",
              externalId,
              externalUrl,
            },
            userId,
          );
          return res.status(201).json({
            success: true,
            data: { task: created, deduplicated: false },
          });
        }

        if (action === "closed") {
          const existing = await findExternalTask(userId, "github", externalId);
          if (!existing) {
            return res.status(200).json({
              success: true,
              data: { updated: false, message: "No linked task found" },
            });
          }
          const updated = await updateTaskService(existing.id, userId, {
            status: "COMPLETED",
          });
          return res.status(200).json({
            success: true,
            data: { task: updated, completed: true },
          });
        }

        return res.status(200).json({
          success: true,
          ignored: true,
          event: eventName,
          action,
        });
      }

      if (eventName === "pull_request") {
        const pr = (body.pull_request ?? {}) as Record<string, unknown>;
        const prNumber = typeof pr.number === "number" ? pr.number : null;
        const prTitle = typeof pr.title === "string" ? pr.title.trim() : "";

        if (!prNumber || !prTitle) {
          throw Errors.badRequest("Invalid GitHub pull_request payload");
        }

        const externalId = `github:${repoFullName}#${prNumber}`;
        const externalUrl = sanitizeExternalUrl(pr.html_url);
        const taskTitle = `Review PR #${prNumber}: ${prTitle}`.slice(0, 140);
        const prBody =
          typeof pr.body === "string" && pr.body.trim()
            ? pr.body.trim().slice(0, 1800)
            : null;
        const description = [
          `GitHub Pull Request in ${repoFullName}`,
          externalUrl ? `URL: ${externalUrl}` : null,
          prBody,
        ]
          .filter(Boolean)
          .join("\n\n")
          .slice(0, 2000);

        if (
          action === "review_requested" ||
          action === "opened" ||
          action === "reopened"
        ) {
          const existing = await findExternalTask(userId, "github", externalId);
          if (existing) {
            const updated = await updateTaskService(existing.id, userId, {
              title: taskTitle,
              ...(action === "reopened" && existing.status === "COMPLETED"
                ? { status: "TODO" }
                : {}),
            });
            return res.status(200).json({
              success: true,
              data: { task: updated, deduplicated: true },
            });
          }

          const created = await createTaskService(
            {
              title: taskTitle,
              description,
              priority: "HIGH",
              status: "TODO",
              color: "#0F766E",
              emailReminderOptIn: false,
              calendarReminderOptIn: false,
              pitfallsToAvoid: [],
              isImportant: true,
              tagIds: [],
              externalSource: "github",
              externalId,
              externalUrl,
            },
            userId,
          );
          return res.status(201).json({
            success: true,
            data: { task: created, deduplicated: false },
          });
        }

        if (action === "closed") {
          const existing = await findExternalTask(userId, "github", externalId);
          if (!existing) {
            return res.status(200).json({
              success: true,
              data: { updated: false, message: "No linked task found" },
            });
          }
          const updated = await updateTaskService(existing.id, userId, {
            status: "COMPLETED",
          });
          return res.status(200).json({
            success: true,
            data: {
              task: updated,
              completed: true,
              merged: Boolean(pr.merged),
            },
          });
        }

        return res.status(200).json({
          success: true,
          ignored: true,
          event: eventName,
          action,
        });
      }

      return res.status(200).json({
        success: true,
        ignored: true,
        event: eventName || "unknown",
      });
    } catch (error) {
      return next(error);
    }
  },
);

/**
 * POST /api/ingest/email
 * Protected by `authenticateApiKey("ingest:write")`.
 * Compatible with Resend / Postmark / Cloudflare Email Workers inbound webhooks.
 */
router.post(
  "/email",
  authenticateApiKey("ingest:write"),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const userId = req.user?.userId;
      if (!userId) throw Errors.unauthorized();

      const payload = inboundEmailSchema.parse(req.body ?? {});
      const messageId = payload.messageId?.trim() || null;

      if (messageId) {
        const existing = await findExternalTask(userId, "email", messageId);
        if (existing) {
          return res.status(200).json({
            success: true,
            data: { task: existing, deduplicated: true },
          });
        }
      }

      const { title, priority } = parseSubjectPriorityAndTitle(
        payload.subject,
        payload.priority,
      );

      const bodyText = payload.textBody?.trim()
        ? payload.textBody.trim()
        : payload.htmlBody?.trim()
          ? stripHtmlToPlainText(payload.htmlBody)
          : "";

      const description = [
        `From: ${payload.from}`,
        bodyText ? bodyText : null,
      ]
        .filter(Boolean)
        .join("\n\n")
        .slice(0, 2000);

      const created = await createTaskService(
        {
          title,
          description: description || null,
          priority,
          status: "TODO",
          color: "#0F766E",
          emailReminderOptIn: false,
          calendarReminderOptIn: false,
          pitfallsToAvoid: [],
          isImportant: priority === "HIGH",
          tagIds: [],
          externalSource: "email",
          externalId: messageId,
          externalUrl: null,
        },
        userId,
      );

      return res.status(201).json({
        success: true,
        data: { task: created, deduplicated: false },
      });
    } catch (error) {
      return next(error);
    }
  },
);

export default router;
