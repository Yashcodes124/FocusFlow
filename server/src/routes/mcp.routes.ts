import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { and, eq, isNull } from "drizzle-orm";
import {
  Router,
  type NextFunction,
  type Request,
  type Response,
  type Router as ExpressRouter,
} from "express";
import { db } from "../../../src/db/index.js";
import { apiKeys, users } from "../../../src/db/schema.js";
import { adminAuth } from "../lib/firebase-admin.js";
import { createFocusFlowMcpServer } from "../mcp/focusflowMcp.js";
import {
  extractRawApiKey,
  hashApiKey,
} from "../middlewares/apiKeyAuth.middleware.js";
import {
  findUserById,
  upsertFirebaseUser,
} from "../repositories/user.repository.js";
import { verifyJwtToken } from "../utils/jwt.js";

const router: ExpressRouter = Router();

function sendJsonRpcError(
  res: Response,
  httpStatus: number,
  code: number,
  message: string,
) {
  return res.status(httpStatus).json({
    jsonrpc: "2.0",
    error: { code, message },
    id: null,
  });
}

/**
 * Authenticates MCP requests via EITHER:
 * 1. Phase 5A scoped API key (`Authorization: Bearer ff_live_...` or `X-API-Key: ff_live_...`)
 *    requiring at least `mcp:read` or `mcp:write` scope, OR
 * 2. Standard FocusFlow JWT (`Authorization: Bearer <jwt>`) / Firebase ID token.
 *
 * Returns a JSON-RPC 401/403 error if unauthorized.
 */
async function authenticateMcpRequest(
  req: Request,
  res: Response,
  next: NextFunction,
) {
  try {
    // 1. Check for Phase 5A scoped API key first
    const rawApiKey = extractRawApiKey(req);
    if (rawApiKey) {
      const digest = hashApiKey(rawApiKey);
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
        return sendJsonRpcError(
          res,
          401,
          -32001,
          "Unauthorized: API key is invalid or revoked",
        );
      }

      const scopes = Array.isArray(matched.scopes) ? matched.scopes : [];
      if (!scopes.includes("mcp:read") && !scopes.includes("mcp:write")) {
        return sendJsonRpcError(
          res,
          403,
          -32003,
          "Forbidden: API key requires 'mcp:read' or 'mcp:write' scope",
        );
      }

      req.user = {
        userId: matched.userId,
        email: matched.email,
        authProvider: "api_key",
        apiKeyId: matched.keyId,
        scopes,
      };

      void db
        .update(apiKeys)
        .set({ lastUsedAt: new Date() })
        .where(eq(apiKeys.id, matched.keyId))
        .catch(() => undefined);

      return next();
    }

    // 2. Fall back to standard Bearer JWT / Firebase ID token
    const authHeader = req.headers.authorization;
    const token = authHeader?.match(/^Bearer\s+(\S+)$/i)?.[1];
    if (!token) {
      return sendJsonRpcError(
        res,
        401,
        -32001,
        "Unauthorized: valid JWT or scoped API key required",
      );
    }

    const jwtPayload = verifyJwtToken(token);
    if (jwtPayload) {
      const user = await findUserById(jwtPayload.userId);
      if (!user || user.tokenVersion !== jwtPayload.tokenVersion) {
        return sendJsonRpcError(
          res,
          401,
          -32001,
          "Unauthorized: session has expired",
        );
      }
      req.user = {
        userId: user.id,
        email: user.email,
        authProvider: "jwt",
      };
      return next();
    }

    if (adminAuth) {
      try {
        const decoded = await adminAuth.verifyIdToken(token);
        if (decoded.email) {
          const user = await upsertFirebaseUser({
            firebaseUid: decoded.uid,
            email: decoded.email,
            name:
              decoded.name || decoded.email.split("@")[0] || "FocusFlow User",
            isEmailVerified: Boolean(decoded.email_verified),
          });
          req.user = {
            userId: user.id,
            email: user.email,
            authProvider: "firebase",
          };
          return next();
        }
      } catch {
        // Fall through to 401
      }
    }

    return sendJsonRpcError(
      res,
      401,
      -32001,
      "Unauthorized: invalid or expired credentials",
    );
  } catch (error) {
    return next(error);
  }
}

router.use(authenticateMcpRequest);

/**
 * POST /api/mcp — Stateless Streamable HTTP MCP endpoint.
 * Instantiates a fresh user-scoped server and transport per request and closes
 * both cleanly when the response ends so zero memory leaks across calls.
 */
router.post("/", async (req: Request, res: Response) => {
  const userId = req.user?.userId;
  if (!userId) {
    return sendJsonRpcError(res, 401, -32001, "Unauthorized");
  }

  const scopes =
    req.user?.authProvider === "api_key" ? (req.user.scopes ?? []) : null;
  const mcpServer = createFocusFlowMcpServer(userId, { scopes });
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });

  let closed = false;
  const cleanup = () => {
    if (closed) return;
    closed = true;
    void transport.close().catch(() => undefined);
    void mcpServer.close().catch(() => undefined);
  };

  res.on("close", cleanup);

  try {
    await mcpServer.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (error) {
    console.error(
      "[FocusFlow MCP] Request handling error:",
      error instanceof Error ? error.message : error,
    );
    if (!res.headersSent) {
      sendJsonRpcError(
        res,
        500,
        -32603,
        "Internal MCP server error",
      );
    }
  } finally {
    if (res.writableEnded) {
      cleanup();
    }
  }
});

/**
 * Stateless Streamable HTTP does not maintain persistent GET SSE or DELETE sessions.
 */
router.get("/", (_req: Request, res: Response) => {
  res.setHeader("Allow", "POST");
  return sendJsonRpcError(
    res,
    405,
    -32000,
    "Method Not Allowed: stateless /api/mcp only supports POST requests",
  );
});

router.delete("/", (_req: Request, res: Response) => {
  res.setHeader("Allow", "POST");
  return sendJsonRpcError(
    res,
    405,
    -32000,
    "Method Not Allowed: stateless /api/mcp does not use DELETE sessions",
  );
});

export default router;
