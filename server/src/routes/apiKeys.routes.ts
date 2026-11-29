import crypto from "node:crypto";
import { and, desc, eq, isNull } from "drizzle-orm";
import {
  Router,
  type NextFunction,
  type Request,
  type Response,
  type Router as ExpressRouter,
} from "express";
import { z } from "zod";
import { db } from "../../../src/db/index.js";
import { apiKeys } from "../../../src/db/schema.js";
import { Errors } from "../lib/errors.js";
import { authMiddleware } from "../middlewares/auth.middleware.js";
import { hashApiKey } from "../middlewares/apiKeyAuth.middleware.js";

const DEFAULT_SCOPES = ["ingest:write", "mcp:read", "mcp:write"] as const;
const ALLOWED_SCOPES = new Set<string>(DEFAULT_SCOPES);

const createApiKeySchema = z.object({
  name: z
    .string({ error: "API key name is required" })
    .trim()
    .min(1, "API key name is required")
    .max(80, "API key name must be 80 characters or fewer"),
  scopes: z
    .array(z.string().trim().min(1))
    .min(1, "At least one scope is required")
    .max(10)
    .refine(
      (list) => list.every((scope) => ALLOWED_SCOPES.has(scope)),
      "Unsupported API key scope",
    )
    .optional(),
  generateWebhookSecret: z.boolean().optional().default(true),
});

const uuidParamSchema = z.string().uuid("Invalid API key ID");

const router: ExpressRouter = Router();

router.use(authMiddleware);

/**
 * GET /api/api-keys — Lists authenticated user's active (non-revoked) keys.
 * Never returns `keyHash` or raw `webhookSecret`.
 */
router.get("/", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.user?.userId;
    if (!userId) throw Errors.unauthorized();

    const rows = await db
      .select({
        id: apiKeys.id,
        name: apiKeys.name,
        keyPrefix: apiKeys.keyPrefix,
        scopes: apiKeys.scopes,
        webhookSecret: apiKeys.webhookSecret,
        lastUsedAt: apiKeys.lastUsedAt,
        createdAt: apiKeys.createdAt,
      })
      .from(apiKeys)
      .where(and(eq(apiKeys.userId, userId), isNull(apiKeys.revokedAt)))
      .orderBy(desc(apiKeys.createdAt));

    const data = rows.map((row) => ({
      id: row.id,
      name: row.name,
      keyPrefix: row.keyPrefix,
      scopes: row.scopes,
      hasWebhookSecret: Boolean(row.webhookSecret),
      lastUsedAt: row.lastUsedAt ? row.lastUsedAt.toISOString() : null,
      createdAt: row.createdAt.toISOString(),
    }));

    return res.status(200).json({ success: true, data });
  } catch (error) {
    return next(error);
  }
});

/**
 * POST /api/api-keys — Generates a new cryptographically random key and optional
 * GitHub HMAC webhook secret. Stores only SHA-256(rawKey) and returns plaintext
 * `rawKey` and `webhookSecret` once in the creation response.
 */
router.post("/", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.user?.userId;
    if (!userId) throw Errors.unauthorized();

    const input = createApiKeySchema.parse(req.body ?? {});
    const scopes = input.scopes
      ? Array.from(new Set(input.scopes))
      : [...DEFAULT_SCOPES];

    const rawKey = `ff_live_${crypto.randomBytes(32).toString("hex")}`;
    const keyPrefix = rawKey.slice(0, 12);
    const keyHash = hashApiKey(rawKey);
    const webhookSecret = input.generateWebhookSecret
      ? `whsec_${crypto.randomBytes(24).toString("hex")}`
      : null;

    const inserted = await db
      .insert(apiKeys)
      .values({
        userId,
        name: input.name,
        keyPrefix,
        keyHash,
        scopes,
        webhookSecret,
      })
      .returning({
        id: apiKeys.id,
        name: apiKeys.name,
        keyPrefix: apiKeys.keyPrefix,
        scopes: apiKeys.scopes,
        lastUsedAt: apiKeys.lastUsedAt,
        createdAt: apiKeys.createdAt,
      });

    const created = inserted[0]!;

    return res.status(201).json({
      success: true,
      message: "API key created. Copy it now — it will not be shown again.",
      data: {
        id: created.id,
        name: created.name,
        keyPrefix: created.keyPrefix,
        scopes: created.scopes,
        hasWebhookSecret: Boolean(webhookSecret),
        rawKey,
        webhookSecret,
        lastUsedAt: created.lastUsedAt
          ? created.lastUsedAt.toISOString()
          : null,
        createdAt: created.createdAt.toISOString(),
      },
    });
  } catch (error) {
    return next(error);
  }
});

/**
 * DELETE /api/api-keys/:id — Soft-revokes an API key owned by the user.
 */
router.delete(
  "/:id",
  async (
    req: Request<{ id: string }>,
    res: Response,
    next: NextFunction,
  ) => {
    try {
      const userId = req.user?.userId;
      if (!userId) throw Errors.unauthorized();

      const keyId = uuidParamSchema.parse(req.params.id);
      const revoked = await db
        .update(apiKeys)
        .set({ revokedAt: new Date() })
        .where(
          and(
            eq(apiKeys.id, keyId),
            eq(apiKeys.userId, userId),
            isNull(apiKeys.revokedAt),
          ),
        )
        .returning({ id: apiKeys.id });

      if (!revoked[0]) {
        throw Errors.notFound("API key not found");
      }

      return res.status(200).json({
        success: true,
        message: "API key revoked",
        data: { id: revoked[0].id, revoked: true },
      });
    } catch (error) {
      return next(error);
    }
  },
);

export default router;
