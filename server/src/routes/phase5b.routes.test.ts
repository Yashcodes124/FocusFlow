import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "../../../src/db/index.js";
import { users } from "../../../src/db/schema.js";
import app from "../app.js";
import {
  signCompanionToken,
  verifyCompanionToken,
} from "./companion.routes.js";

describe("Phase 5B — Native MCP Streamable HTTP Server & Zero-App Mobile QR Companion", () => {
  let server: Server;
  let baseUrl: string;
  const createdUserIds: string[] = [];

  async function registerUser(
    emailPrefix: string,
    name: string,
  ): Promise<{ token: string; userId: string }> {
    const email = `${emailPrefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`;
    const res = await fetch(`${baseUrl}/api/users/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name,
        email,
        password: "Password123!",
        timezone: "UTC",
      }),
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as {
      token: string;
      user: { id: string };
    };
    createdUserIds.push(body.user.id);
    return { token: body.token, userId: body.user.id };
  }

  async function postMcp(
    body: Record<string, unknown>,
    authHeaders: Record<string, string> = {},
  ) {
    return fetch(`${baseUrl}/api/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        ...authHeaders,
      },
      body: JSON.stringify(body),
    });
  }

  beforeAll(async () => {
    server = await new Promise<Server>((resolve) => {
      const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    for (const userId of createdUserIds) {
      await db.delete(users).where(eq(users.id, userId));
    }
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  });

  it("handles MCP initialize, tools/list, and tools/call (get_today_capacity, create_task, focus lifecycle & context snapshot) with Phase 5A API key and enforces 401/405/scopes", async () => {
    const { token } = await registerUser("p5b-mcp", "MCP Developer");

    // 1. Reject missing or invalid auth with 401 JSON-RPC error
    const unauthRes = await postMcp({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "test-client", version: "1.0.0" },
      },
    });
    expect(unauthRes.status).toBe(401);
    const unauthBody = (await unauthRes.json()) as {
      jsonrpc: string;
      error: { code: number; message: string };
    };
    expect(unauthBody.jsonrpc).toBe("2.0");
    expect(unauthBody.error.code).toBe(-32001);

    // 2. Provision a Phase 5A API key with full MCP scopes
    const keyRes = await fetch(`${baseUrl}/api/api-keys`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        name: "IDE MCP Agent",
        scopes: ["mcp:read", "mcp:write"],
      }),
    });
    expect(keyRes.status).toBe(201);
    const rawApiKey = (
      (await keyRes.json()) as { data: { rawKey: string } }
    ).data.rawKey;

    const apiKeyHeaders = { "X-API-Key": rawApiKey };

    // 3. Stateless GET and DELETE return 405 Method Not Allowed
    const getRes = await fetch(`${baseUrl}/api/mcp`, {
      method: "GET",
      headers: apiKeyHeaders,
    });
    expect(getRes.status).toBe(405);

    const delRes = await fetch(`${baseUrl}/api/mcp`, {
      method: "DELETE",
      headers: apiKeyHeaders,
    });
    expect(delRes.status).toBe(405);

    // 4. MCP initialize
    const initRes = await postMcp(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-03-26",
          capabilities: {},
          clientInfo: { name: "vitest-agent", version: "1.0.0" },
        },
      },
      apiKeyHeaders,
    );
    expect(initRes.status).toBe(200);
    const initBody = (await initRes.json()) as {
      jsonrpc: string;
      id: number;
      result: { serverInfo: { name: string }; capabilities: { tools?: unknown } };
    };
    expect(initBody.result.serverInfo.name).toBe("focusflow-mcp");

    // 5. MCP tools/list exposes all 6 FocusFlow tools
    const listToolsRes = await postMcp(
      {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/list",
        params: {},
      },
      apiKeyHeaders,
    );
    expect(listToolsRes.status).toBe(200);
    const listToolsBody = (await listToolsRes.json()) as {
      result: { tools: Array<{ name: string }> };
    };
    const toolNames = listToolsBody.result.tools.map((t) => t.name).sort();
    expect(toolNames).toEqual([
      "create_task",
      "get_today_capacity",
      "list_tasks",
      "log_interruption_or_pause",
      "mcp:health",
      "save_context_snapshot",
      "start_focus_session",
    ]);

    // 6. tools/call -> get_today_capacity
    const capRes = await postMcp(
      {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          name: "get_today_capacity",
          arguments: {},
        },
      },
      apiKeyHeaders,
    );
    expect(capRes.status).toBe(200);
    const capBody = (await capRes.json()) as {
      result: { content: Array<{ type: string; text: string }>; isError?: boolean };
    };
    expect(capBody.result.isError).not.toBe(true);
    const capPayload = JSON.parse(capBody.result.content[0]!.text) as {
      capacity: { dailyBudgetMinutes: number };
      velocitySummary: { globalMultiplier: number; peakHours: number[] };
      utilizationPct: number;
    };
    expect(capPayload.capacity.dailyBudgetMinutes).toBeGreaterThan(0);
    expect(typeof capPayload.velocitySummary.globalMultiplier).toBe("number");
    expect(Array.isArray(capPayload.velocitySummary.peakHours)).toBe(true);

    // 7. tools/call -> create_task (tagged externalSource: "mcp")
    const createRes = await postMcp(
      {
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: {
          name: "create_task",
          arguments: {
            title: "Refactor streamable MCP handler",
            description: "Created by IDE agent",
            priority: "HIGH",
            estimatedPomodoros: 2,
          },
        },
      },
      { Authorization: `Bearer ${rawApiKey}` },
    );
    expect(createRes.status).toBe(200);
    const createBody = (await createRes.json()) as {
      result: { content: Array<{ text: string }>; isError?: boolean };
    };
    expect(createBody.result.isError).not.toBe(true);
    const createdPayload = JSON.parse(createBody.result.content[0]!.text) as {
      task: { id: string; title: string; externalSource: string; priority: string };
      capacityUtilizationPct: number;
    };
    expect(createdPayload.task.title).toBe("Refactor streamable MCP handler");
    expect(createdPayload.task.externalSource).toBe("mcp");
    expect(createdPayload.task.priority).toBe("HIGH");
    expect(typeof createdPayload.capacityUtilizationPct).toBe("number");

    // 8. tools/call -> save_context_snapshot + start_focus_session + log_interruption_or_pause
    const snapRes = await postMcp(
      {
        jsonrpc: "2.0",
        id: 5,
        method: "tools/call",
        params: {
          name: "save_context_snapshot",
          arguments: {
            taskId: createdPayload.task.id,
            stoppedAt: "Finished writing route auth",
            nextMicroStep: "Verify SSE stream cleanup",
            referenceUrl: "https://github.com/acme/focusflow/pull/55",
          },
        },
      },
      apiKeyHeaders,
    );
    expect(snapRes.status).toBe(200);
    const snapBody = (await snapRes.json()) as {
      result: { content: Array<{ text: string }>; isError?: boolean };
    };
    expect(snapBody.result.isError).not.toBe(true);

    const startRes = await postMcp(
      {
        jsonrpc: "2.0",
        id: 6,
        method: "tools/call",
        params: {
          name: "start_focus_session",
          arguments: {
            taskId: createdPayload.task.id,
            plannedDurationSec: 1500,
          },
        },
      },
      apiKeyHeaders,
    );
    expect(startRes.status).toBe(200);
    const startBody = (await startRes.json()) as {
      result: { content: Array<{ text: string }>; isError?: boolean };
    };
    const started = JSON.parse(startBody.result.content[0]!.text) as {
      session: { id: string; state: string };
      latestContextSnapshot: { stoppedAt: string } | null;
    };
    expect(started.session.state).toBe("RUNNING");
    expect(started.latestContextSnapshot?.stoppedAt).toBe(
      "Finished writing route auth",
    );

    // 8b. tools/call -> mcp:health reports status ok, activeSessionCount === 1, and connectionLatencyMs >= 0
    const activeHealthRes = await postMcp(
      {
        jsonrpc: "2.0",
        id: 65,
        method: "tools/call",
        params: {
          name: "mcp:health",
          arguments: {},
        },
      },
      apiKeyHeaders,
    );
    expect(activeHealthRes.status).toBe(200);
    const activeHealthBody = (await activeHealthRes.json()) as {
      result: { content: Array<{ text: string }>; isError?: boolean };
    };
    expect(activeHealthBody.result.isError).not.toBe(true);
    const activeHealth = JSON.parse(activeHealthBody.result.content[0]!.text) as {
      status: string;
      service: string;
      activeSessionCount: number;
      connectionLatencyMs: number;
      serverTime: string;
    };
    expect(activeHealth.status).toBe("ok");
    expect(activeHealth.service).toBe("focusflow-mcp");
    expect(activeHealth.activeSessionCount).toBe(1);
    expect(typeof activeHealth.connectionLatencyMs).toBe("number");
    expect(activeHealth.connectionLatencyMs).toBeGreaterThanOrEqual(0);
    expect(Number.isNaN(Date.parse(activeHealth.serverTime))).toBe(false);

    const completeRes = await postMcp(
      {
        jsonrpc: "2.0",
        id: 7,
        method: "tools/call",
        params: {
          name: "log_interruption_or_pause",
          arguments: {
            sessionId: started.session.id,
            action: "complete",
            note: "Wrapped up cleanly from IDE",
          },
        },
      },
      apiKeyHeaders,
    );
    expect(completeRes.status).toBe(200);
    const completeBody = (await completeRes.json()) as {
      result: { content: Array<{ text: string }>; isError?: boolean };
    };
    expect(completeBody.result.isError).not.toBe(true);

    // 9. Read-only API key (`mcp:read`) can call `mcp:health` (now 0 active sessions) but cannot invoke `create_task`
    const readOnlyKeyRes = await fetch(`${baseUrl}/api/api-keys`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        name: "Read Only MCP Key",
        scopes: ["mcp:read"],
        generateWebhookSecret: false,
      }),
    });
    expect(readOnlyKeyRes.status).toBe(201);
    const readOnlyRaw = (
      (await readOnlyKeyRes.json()) as { data: { rawKey: string } }
    ).data.rawKey;

    const readOnlyHealthRes = await postMcp(
      {
        jsonrpc: "2.0",
        id: 75,
        method: "tools/call",
        params: {
          name: "mcp:health",
          arguments: {},
        },
      },
      { "X-API-Key": readOnlyRaw },
    );
    expect(readOnlyHealthRes.status).toBe(200);
    const readOnlyHealthBody = (await readOnlyHealthRes.json()) as {
      result: { content: Array<{ text: string }>; isError?: boolean };
    };
    expect(readOnlyHealthBody.result.isError).not.toBe(true);
    const readOnlyHealth = JSON.parse(
      readOnlyHealthBody.result.content[0]!.text,
    ) as { status: string; activeSessionCount: number };
    expect(readOnlyHealth.status).toBe("ok");
    expect(readOnlyHealth.activeSessionCount).toBe(0);

    const blockedWriteRes = await postMcp(
      {
        jsonrpc: "2.0",
        id: 8,
        method: "tools/call",
        params: {
          name: "create_task",
          arguments: { title: "Should be blocked by mcp:read" },
        },
      },
      { "X-API-Key": readOnlyRaw },
    );
    expect(blockedWriteRes.status).toBe(200);
    const blockedBody = (await blockedWriteRes.json()) as {
      result: { isError?: boolean; content: Array<{ text: string }> };
    };
    expect(blockedBody.result.isError).toBe(true);
    expect(blockedBody.result.content[0]?.text).toContain("mcp:write");
  });

  it("generates Companion QR PNG data URL, serves scoped companion endpoints, rejects tampered/expired tokens, and blocks access to normal protected routes", async () => {
    const { token, userId } = await registerUser("p5b-comp", "Companion User");

    // 1. Generate QR + scoped companion URL via normal user JWT
    const qrRes = await fetch(`${baseUrl}/api/companion/session-qr`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        Origin: "https://focusflow.app",
      },
    });
    expect(qrRes.status).toBe(200);
    const qrBody = (await qrRes.json()) as {
      success: boolean;
      data: { companionUrl: string; qrDataUrl: string; expiresAt: string };
    };
    expect(qrBody.success).toBe(true);
    expect(qrBody.data.qrDataUrl.startsWith("data:image/png;base64,")).toBe(
      true,
    );
    expect(
      qrBody.data.companionUrl.startsWith("https://focusflow.app/companion/"),
    ).toBe(true);
    expect(Number.isNaN(Date.parse(qrBody.data.expiresAt))).toBe(false);

    const companionToken = qrBody.data.companionUrl.split("/companion/")[1]!;
    expect(companionToken.split(".").length).toBe(2);

    // 2. Companion token MUST NOT work on normal JWT-protected routes like GET /api/users/me
    const meWithCompanionRes = await fetch(`${baseUrl}/api/users/me`, {
      headers: { Authorization: `Bearer ${companionToken}` },
    });
    expect(meWithCompanionRes.status).toBe(401);

    // 3. Normal user JWT MUST NOT work on X-Companion-Token endpoints
    const stateWithJwtRes = await fetch(`${baseUrl}/api/companion/state`, {
      headers: { "X-Companion-Token": token },
    });
    expect(stateWithJwtRes.status).toBe(401);

    // 4. Tampered & expired companion tokens are rejected with 401
    const tamperedToken = `${companionToken.slice(0, -4)}AAAA`;
    const tamperedRes = await fetch(`${baseUrl}/api/companion/state`, {
      headers: { "X-Companion-Token": tamperedToken },
    });
    expect(tamperedRes.status).toBe(401);

    const expired = signCompanionToken(userId, -60);
    expect(verifyCompanionToken(expired.token)).toBeNull();
    const expiredRes = await fetch(`${baseUrl}/api/companion/state`, {
      headers: { "X-Companion-Token": expired.token },
    });
    expect(expiredRes.status).toBe(401);

    // 5. Quick-capture task due today via X-Companion-Token
    const captureRes = await fetch(`${baseUrl}/api/companion/quick-capture`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Companion-Token": companionToken,
      },
      body: JSON.stringify({
        title: "Buy espresso beans after deep work",
        priority: "HIGH",
      }),
    });
    expect(captureRes.status).toBe(201);
    const capturedBody = (await captureRes.json()) as {
      data: { id: string; title: string; priority: string; dueDate: string | null };
    };
    expect(capturedBody.data.title).toBe("Buy espresso beans after deep work");
    expect(capturedBody.data.priority).toBe("HIGH");
    expect(capturedBody.data.dueDate).not.toBeNull();

    // 6. Start a focus session via normal JWT, then inspect + pause + resume + complete from companion
    const startSessionRes = await fetch(`${baseUrl}/api/focus/sessions/start`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        taskId: capturedBody.data.id,
        mode: "focus",
        plannedDurationSec: 1500,
      }),
    });
    expect(startSessionRes.status).toBe(201);

    const stateRes = await fetch(`${baseUrl}/api/companion/state`, {
      headers: { "X-Companion-Token": companionToken },
    });
    expect(stateRes.status).toBe(200);
    const stateBody = (await stateRes.json()) as {
      data: {
        activeSession: { id: string; state: string } | null;
        todayCapacity: {
          utilizationPct: number;
          completedTodayMinutes: number;
          dailyBudgetMinutes: number;
        };
        openTodayTasks: Array<{ id: string; title: string }>;
      };
    };
    expect(stateBody.data.activeSession?.state).toBe("RUNNING");
    expect(typeof stateBody.data.todayCapacity.utilizationPct).toBe("number");
    expect(
      stateBody.data.openTodayTasks.some((t) => t.id === capturedBody.data.id),
    ).toBe(true);
    // Ensure openTodayTasks exposes ONLY id & title
    const firstTaskKeys = Object.keys(stateBody.data.openTodayTasks[0]!).sort();
    expect(firstTaskKeys).toEqual(["id", "title"]);

    // Pause -> Resume -> Complete via companion endpoints
    const pauseRes = await fetch(`${baseUrl}/api/companion/focus/pause`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Companion-Token": companionToken,
      },
      body: JSON.stringify({
        source: "SLACK_OR_CHAT",
        note: "Quick ping from QA",
      }),
    });
    expect(pauseRes.status).toBe(200);
    const pauseBody = (await pauseRes.json()) as {
      data: { session: { state: string }; interruption: { source: string } | null };
    };
    expect(pauseBody.data.session.state).toBe("PAUSED");
    expect(pauseBody.data.interruption?.source).toBe("SLACK_OR_CHAT");

    const resumeRes = await fetch(`${baseUrl}/api/companion/focus/resume`, {
      method: "POST",
      headers: { "X-Companion-Token": companionToken },
    });
    expect(resumeRes.status).toBe(200);
    const resumeBody = (await resumeRes.json()) as {
      data: { session: { state: string } };
    };
    expect(resumeBody.data.session.state).toBe("RUNNING");

    const completeRes = await fetch(`${baseUrl}/api/companion/focus/complete`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Companion-Token": companionToken,
      },
      body: JSON.stringify({ notes: "Done on phone companion" }),
    });
    expect(completeRes.status).toBe(200);
    const completeBody = (await completeRes.json()) as {
      data: { session: { state: string } };
    };
    expect(completeBody.data.session.state).toBe("COMPLETED");
  });
});
