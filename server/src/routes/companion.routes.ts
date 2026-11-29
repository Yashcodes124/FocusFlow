import crypto from "node:crypto";
import { and, asc, eq, lte, ne } from "drizzle-orm";
import {
  Router,
  type NextFunction,
  type Request,
  type Response,
  type Router as ExpressRouter,
} from "express";
import QRCode from "qrcode";
import { z } from "zod";
import { db } from "../../../src/db/index.js";
import { tasks } from "../../../src/db/schema.js";
import { subscribeUser } from "../events/sseHub.js";
import { getJwtSecret } from "../lib/env.js";
import { Errors } from "../lib/errors.js";
import { authMiddleware } from "../middlewares/auth.middleware.js";
import { findActiveFocusSessionByUser } from "../repositories/focus.repository.js";
import { findUserById } from "../repositories/user.repository.js";
import { getTodayCapacity } from "../services/capacity/capacityService.js";
import {
  completeServerFocusSessionService,
  getActiveFocusSessionService,
  pauseServerFocusSessionService,
  resumeServerFocusSessionService,
} from "../services/focus.service.js";
import { createTaskService } from "../services/task.service.js";
import { formatLocalDate } from "../utils/streak.js";
import {
  focusInterruptionInputSchema,
  interruptionSourceSchema,
  taskContextSnapshotInputSchema,
} from "../validators/focus.validator.js";

export const COMPANION_TOKEN_TTL_SECONDS = 2 * 60 * 60; // 2 hours

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface CompanionTokenPayload {
  typ: "focus_companion";
  userId: string;
  exp: number;
}

interface CompanionAuthContext {
  userId: string;
  timezone: string;
  exp: number;
}

const companionContextStore = new WeakMap<Request, CompanionAuthContext>();

/**
 * Domain-separated HMAC-SHA256 signing key derived from server secret.
 * Guarantees companion tokens are cryptographically distinct from standard JWTs.
 */
function getCompanionSigningKey(): Buffer {
  return crypto
    .createHash("sha256")
    .update(`focusflow:companion:v1:${getJwtSecret()}`, "utf8")
    .digest();
}

export function signCompanionToken(
  userId: string,
  ttlSeconds: number = COMPANION_TOKEN_TTL_SECONDS,
  nowMs: number = Date.now(),
): { token: string; expiresAt: string } {
  const exp = Math.floor(nowMs / 1000) + ttlSeconds;
  const payload: CompanionTokenPayload = {
    typ: "focus_companion",
    userId,
    exp,
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), "utf8").toString(
    "base64url",
  );
  const sigB64 = crypto
    .createHmac("sha256", getCompanionSigningKey())
    .update(payloadB64, "utf8")
    .digest("base64url");

  return {
    token: `${payloadB64}.${sigB64}`,
    expiresAt: new Date(exp * 1000).toISOString(),
  };
}

export function verifyCompanionToken(
  rawToken: string,
  nowMs: number = Date.now(),
): CompanionTokenPayload | null {
  if (typeof rawToken !== "string") return null;
  const trimmed = rawToken.trim();
  const dotIdx = trimmed.indexOf(".");
  if (dotIdx <= 0 || trimmed.indexOf(".", dotIdx + 1) !== -1) {
    return null;
  }

  const payloadB64 = trimmed.slice(0, dotIdx);
  const providedSigB64 = trimmed.slice(dotIdx + 1);
  if (!payloadB64 || !providedSigB64) {
    return null;
  }

  const expectedSigB64 = crypto
    .createHmac("sha256", getCompanionSigningKey())
    .update(payloadB64, "utf8")
    .digest("base64url");

  const providedBuf = Buffer.from(providedSigB64, "utf8");
  const expectedBuf = Buffer.from(expectedSigB64, "utf8");
  if (
    providedBuf.length !== expectedBuf.length ||
    !crypto.timingSafeEqual(providedBuf, expectedBuf)
  ) {
    return null;
  }

  try {
    const decoded = JSON.parse(
      Buffer.from(payloadB64, "base64url").toString("utf8"),
    ) as Partial<CompanionTokenPayload>;

    if (
      decoded.typ !== "focus_companion" ||
      typeof decoded.userId !== "string" ||
      !UUID_RE.test(decoded.userId) ||
      typeof decoded.exp !== "number" ||
      !Number.isFinite(decoded.exp)
    ) {
      return null;
    }

    if (decoded.exp <= Math.floor(nowMs / 1000)) {
      return null;
    }

    return {
      typ: "focus_companion",
      userId: decoded.userId,
      exp: decoded.exp,
    };
  } catch {
    return null;
  }
}

function resolveFrontendOrigin(req: Request): string {
  const envUrl = process.env.FRONTEND_URL?.trim();
  if (envUrl) {
    try {
      const parsed = new URL(envUrl);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        return parsed.origin;
      }
    } catch {
      // Fall through to Origin/Host
    }
  }

  const originHeader = req.headers.origin;
  if (typeof originHeader === "string" && originHeader.trim()) {
    try {
      const parsed = new URL(originHeader.trim());
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        return parsed.origin;
      }
    } catch {
      // Fall through to Host
    }
  }

  const host = req.get("host")?.trim();
  if (host && /^[a-zA-Z0-9.:-]+$/.test(host)) {
    const protocol = req.protocol === "https" ? "https" : "http";
    return `${protocol}://${host}`;
  }

  return "http://localhost:3000";
}

/**
 * Dedicated middleware authenticating ONLY scoped mobile companion tokens via
 * `X-Companion-Token`. Never accepts normal user JWTs or query-string tokens.
 */
export async function authenticateCompanionToken(
  req: Request,
  res: Response,
  next: NextFunction,
) {
  const tokenHeader = req.headers["x-companion-token"];
  if (typeof tokenHeader !== "string" || !tokenHeader.trim()) {
    return res.status(401).json({
      success: false,
      code: "UNAUTHORIZED",
      message: "Valid X-Companion-Token header is required",
    });
  }

  const verified = verifyCompanionToken(tokenHeader);
  if (!verified) {
    return res.status(401).json({
      success: false,
      code: "UNAUTHORIZED",
      message: "Companion token is invalid or expired",
    });
  }

  try {
    const user = await findUserById(verified.userId);
    if (!user) {
      return res.status(401).json({
        success: false,
        code: "UNAUTHORIZED",
        message: "Companion token user no longer exists",
      });
    }

    companionContextStore.set(req, {
      userId: user.id,
      timezone: user.timezone || "UTC",
      exp: verified.exp,
    });
    return next();
  } catch (error) {
    return next(error);
  }
}

const companionPauseSchema = z
  .object({
    interruption: focusInterruptionInputSchema.optional(),
    source: interruptionSourceSchema.optional(),
    note: z.string().trim().max(500).optional().nullable(),
    contextSnapshot: taskContextSnapshotInputSchema.optional(),
    stoppedAt: z.string().trim().max(500).optional(),
    nextMicroStep: z.string().trim().max(500).optional(),
    referenceUrl: z.string().trim().max(2048).optional().nullable(),
  })
  .optional()
  .default({});

const companionCompleteSchema = z
  .object({
    notes: z.string().trim().max(500).optional().nullable(),
    contextSnapshot: taskContextSnapshotInputSchema.optional(),
  })
  .optional()
  .default({});

const companionQuickCaptureSchema = z.object({
  title: z
    .string({ error: "Task title is required" })
    .trim()
    .min(1, "Task title is required")
    .max(140, "Task title must be 140 characters or fewer"),
  priority: z
    .enum(["LOW", "MEDIUM", "HIGH", "low", "medium", "high"])
    .optional(),
});

const router: ExpressRouter = Router();

/**
 * POST /api/companion/session-qr (requires normal user JWT)
 * Generates a short-lived (2h) HMAC-signed companion token and QR PNG data URL.
 */
router.post(
  "/session-qr",
  authMiddleware,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const userId = req.user?.userId;
      if (!userId) throw Errors.unauthorized();

      const { token, expiresAt } = signCompanionToken(userId);
      const frontendOrigin = resolveFrontendOrigin(req);
      const companionUrl = `${frontendOrigin.replace(/\/+$/, "")}/companion/${token}`;
      const qrDataUrl = await QRCode.toDataURL(companionUrl, {
        width: 280,
        margin: 2,
      });

      return res.status(200).json({
        success: true,
        data: {
          companionUrl,
          qrDataUrl,
          expiresAt,
        },
      });
    } catch (error) {
      return next(error);
    }
  },
);

/**
 * GET /api/companion/state (X-Companion-Token only)
 * Minimal distraction-free state for the phone companion view.
 */
router.get(
  "/state",
  authenticateCompanionToken,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const ctx = companionContextStore.get(req);
      if (!ctx) throw Errors.unauthorized();

      const endOfTodayUtc = new Date();
      endOfTodayUtc.setUTCHours(23, 59, 59, 999);

      const [activeSession, capacity, candidateTasks] = await Promise.all([
        getActiveFocusSessionService(ctx.userId),
        getTodayCapacity(ctx.userId),
        db
          .select({
            id: tasks.id,
            title: tasks.title,
            dueDate: tasks.dueDate,
          })
          .from(tasks)
          .where(
            and(
              eq(tasks.userId, ctx.userId),
              ne(tasks.status, "COMPLETED"),
              lte(tasks.dueDate, endOfTodayUtc),
            ),
          )
          .orderBy(asc(tasks.dueDate), asc(tasks.createdAt))
          .limit(8),
      ]);

      const openTodayTasks = candidateTasks.map((t) => ({
        id: t.id,
        title: t.title,
      }));

      return res.status(200).json({
        success: true,
        data: {
          activeSession,
          todayCapacity: {
            utilizationPct: capacity.utilizationPct,
            completedTodayMinutes: capacity.completedTodayMinutes,
            dailyBudgetMinutes: capacity.dailyBudgetMinutes,
          },
          openTodayTasks,
        },
      });
    } catch (error) {
      return next(error);
    }
  },
);

/**
 * GET /api/companion/stream (X-Companion-Token only)
 * Real-time SSE stream for live phone timer synchronization.
 */
router.get(
  "/stream",
  authenticateCompanionToken,
  (req: Request, res: Response) => {
    const ctx = companionContextStore.get(req);
    if (!ctx) {
      return res.status(401).json({
        success: false,
        code: "UNAUTHORIZED",
        message: "Companion authentication required",
      });
    }

    subscribeUser(ctx.userId, res, req);
    return undefined;
  },
);

/**
 * POST /api/companion/focus/pause (X-Companion-Token only)
 */
router.post(
  "/focus/pause",
  authenticateCompanionToken,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const ctx = companionContextStore.get(req);
      if (!ctx) throw Errors.unauthorized();

      const active = await findActiveFocusSessionByUser(ctx.userId);
      if (!active) {
        throw Errors.notFound("No active focus session found");
      }

      const input = companionPauseSchema.parse(req.body ?? {});
      const interruption =
        input.interruption ??
        (input.source
          ? { source: input.source, note: input.note ?? null }
          : undefined);
      const contextSnapshot =
        input.contextSnapshot ??
        (input.stoppedAt && input.nextMicroStep
          ? taskContextSnapshotInputSchema.parse({
              stoppedAt: input.stoppedAt,
              nextMicroStep: input.nextMicroStep,
              referenceUrl: input.referenceUrl ?? null,
            })
          : undefined);

      const result = await pauseServerFocusSessionService(
        active.id,
        ctx.userId,
        {
          interruption,
          contextSnapshot,
          clientId: "companion",
        },
      );

      return res.status(200).json({
        success: true,
        data: result,
      });
    } catch (error) {
      return next(error);
    }
  },
);

/**
 * POST /api/companion/focus/resume (X-Companion-Token only)
 */
router.post(
  "/focus/resume",
  authenticateCompanionToken,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const ctx = companionContextStore.get(req);
      if (!ctx) throw Errors.unauthorized();

      const active = await findActiveFocusSessionByUser(ctx.userId);
      if (!active) {
        throw Errors.notFound("No active focus session found");
      }

      const session = await resumeServerFocusSessionService(
        active.id,
        ctx.userId,
        { clientId: "companion" },
      );

      return res.status(200).json({
        success: true,
        data: { session },
      });
    } catch (error) {
      return next(error);
    }
  },
);

/**
 * POST /api/companion/focus/complete (X-Companion-Token only)
 */
router.post(
  "/focus/complete",
  authenticateCompanionToken,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const ctx = companionContextStore.get(req);
      if (!ctx) throw Errors.unauthorized();

      const active = await findActiveFocusSessionByUser(ctx.userId);
      if (!active) {
        throw Errors.notFound("No active focus session found");
      }

      const input = companionCompleteSchema.parse(req.body ?? {});
      const result = await completeServerFocusSessionService(
        active.id,
        ctx.userId,
        {
          notes: input.notes ?? null,
          contextSnapshot: input.contextSnapshot,
          clientId: "companion",
        },
      );

      return res.status(200).json({
        success: true,
        data: result,
      });
    } catch (error) {
      return next(error);
    }
  },
);

/**
 * POST /api/companion/quick-capture (X-Companion-Token only)
 * Captures a stray thought as a task due Today without leaving deep work.
 */
router.post(
  "/quick-capture",
  authenticateCompanionToken,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const ctx = companionContextStore.get(req);
      if (!ctx) throw Errors.unauthorized();

      const input = companionQuickCaptureSchema.parse(req.body ?? {});
      const priority = (input.priority?.toUpperCase() ?? "MEDIUM") as
        | "LOW"
        | "MEDIUM"
        | "HIGH";
      const todayDateKey = formatLocalDate(new Date(), ctx.timezone);

      const created = await createTaskService(
        {
          title: input.title,
          description: "Captured via Mobile Focus Companion",
          priority,
          status: "TODO",
          color: "#0F766E",
          dueDate: todayDateKey,
          emailReminderOptIn: false,
          calendarReminderOptIn: false,
          pitfallsToAvoid: [],
          isImportant: priority === "HIGH",
          tagIds: [],
          externalSource: "companion",
        },
        ctx.userId,
      );

      return res.status(201).json({
        success: true,
        data: {
          id: created.id,
          title: created.title,
          priority: created.priority,
          status: created.status,
          dueDate: created.dueDate ? created.dueDate.toISOString() : null,
        },
      });
    } catch (error) {
      return next(error);
    }
  },
);

export default router;
