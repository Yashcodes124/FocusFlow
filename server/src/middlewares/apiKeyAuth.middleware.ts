import crypto from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import type { NextFunction, Request, Response } from "express";
import { db } from "../../../src/db/index.js";
import { apiKeys, users } from "../../../src/db/schema.js";

export function hashApiKey(rawKey: string): string {
  return crypto.createHash("sha256").update(rawKey, "utf8").digest("hex");
}

export function extractRawApiKey(req: Request): string | null {
  const xApiKey = req.headers["x-api-key"];
  if (typeof xApiKey === "string" && xApiKey.trim().startsWith("ff_live_")) {
    return xApiKey.trim();
  }

  const authHeader = req.headers.authorization;
  const bearerToken = authHeader?.match(/^Bearer\s+(\S+)$/i)?.[1];
  if (bearerToken && bearerToken.startsWith("ff_live_")) {
    return bearerToken;
  }

  return null;
}

/**
 * Express middleware authenticating scoped user API keys passed via
 * `Authorization: Bearer ff_live_...` or `X-API-Key: ff_live_...`.
 */
export function authenticateApiKey(requiredScope?: string) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const rawKey = extractRawApiKey(req);
    if (!rawKey) {
      return res.status(401).json({
        success: false,
        code: "UNAUTHORIZED",
        message: "Valid API key is required",
      });
    }

    try {
      const digest = hashApiKey(rawKey);
      const rows = await db
        .select({
          keyId: apiKeys.id,
          userId: apiKeys.userId,
          scopes: apiKeys.scopes,
          email: users.email,
        })
        .from(apiKeys)
        .innerJoin(users, eq(apiKeys.userId, users.id))
        .where(and(eq(apiKeys.keyHash, digest), isNull(apiKeys.revokedAt)))
        .limit(1);

      const matched = rows[0];
      if (!matched) {
        return res.status(401).json({
          success: false,
          code: "UNAUTHORIZED",
          message: "API key is invalid or revoked",
        });
      }

      const scopes = Array.isArray(matched.scopes) ? matched.scopes : [];
      if (requiredScope && !scopes.includes(requiredScope)) {
        return res.status(403).json({
          success: false,
          code: "FORBIDDEN",
          message: `API key is missing required scope: ${requiredScope}`,
        });
      }

      req.user = {
        userId: matched.userId,
        email: matched.email,
        authProvider: "api_key",
        apiKeyId: matched.keyId,
        scopes,
      };

      // Update lastUsedAt asynchronously so ingestion latency is unaffected
      void db
        .update(apiKeys)
        .set({ lastUsedAt: new Date() })
        .where(eq(apiKeys.id, matched.keyId))
        .catch(() => undefined);

      return next();
    } catch (error) {
      return next(error);
    }
  };
}
