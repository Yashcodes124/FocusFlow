import { EventEmitter } from "node:events";
import type { AddressInfo } from "node:net";
import type http from "node:http";
import type { Request, Response } from "express";
import { eq } from "drizzle-orm";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import app from "../app.js";
import { db } from "../../../src/db/index.js";
import {
  focusInterruptions,
  focusSessions,
  users,
} from "../../../src/db/schema.js";
import {
  broadcastToUser,
  clearAllSubscribers,
  getSubscriberCount,
  subscribeUser,
} from "../events/sseHub.js";
import { computeLiveFocusMetrics } from "../services/focus.service.js";

function createMockSsePair() {
  const headers = new Map<string, string>();
  const chunks: string[] = [];
  let flushed = false;
  const reqEmitter = new EventEmitter();
  const resEmitter = new EventEmitter();

  const res = Object.assign(resEmitter, {
    writableEnded: false,
    destroyed: false,
    setHeader(name: string, value: string) {
      headers.set(name.toLowerCase(), value);
    },
    flushHeaders() {
      flushed = true;
    },
    write(chunk: string) {
      chunks.push(chunk);
      return true;
    },
  }) as unknown as Response;

  const req = reqEmitter as unknown as Request;

  return {
    req,
    res,
    reqEmitter,
    headers,
    chunks,
    wasFlushed: () => flushed,
  };
}

describe("Phase 1B: sseHub & computeLiveFocusMetrics unit checks", () => {
  afterEach(() => {
    clearAllSubscribers();
    vi.useRealTimers();
  });

  it("sets SSE headers, sends connected frame, broadcasts per user, pings every 25s, and cleans up on close", () => {
    vi.useFakeTimers();

    const user1 = createMockSsePair();
    const user2 = createMockSsePair();

    subscribeUser("user-a", user1.res, user1.req);
    subscribeUser("user-b", user2.res, user2.req);

    expect(user1.wasFlushed()).toBe(true);
    expect(user1.headers.get("content-type")).toBe("text/event-stream");
    expect(user1.headers.get("cache-control")).toBe("no-cache, no-transform");
    expect(user1.headers.get("connection")).toBe("keep-alive");
    expect(user1.headers.get("x-accel-buffering")).toBe("no");
    expect(user1.chunks[0]).toContain("event: connected\n");
    expect(getSubscriberCount("user-a")).toBe(1);
    expect(getSubscriberCount("user-b")).toBe(1);

    const delivered = broadcastToUser("user-a", "focus.updated", {
      type: "focus.updated",
      ok: true,
    });
    expect(delivered).toBe(1);
    expect(user1.chunks.join("")).toContain("event: focus.updated\n");
    expect(user2.chunks.join("")).not.toContain("focus.updated");

    // 25s keepalive ping
    vi.advanceTimersByTime(25_000);
    expect(user1.chunks.join("")).toContain(": ping\n\n");

    // Closing request cleans up socket & clears keepalive timer
    const chunksBeforeClose = user1.chunks.length;
    user1.reqEmitter.emit("close");
    expect(getSubscriberCount("user-a")).toBe(0);

    vi.advanceTimersByTime(50_000);
    expect(user1.chunks.length).toBe(chunksBeforeClose);
  });

  it("computes wall-clock elapsedSec and remainingSec accurately across states", () => {
    const t0 = new Date("2026-11-28T10:00:00.000Z");
    const t1 = new Date("2026-11-28T10:02:15.000Z"); // +135s

    const running = computeLiveFocusMetrics(
      {
        state: "RUNNING",
        plannedMinutes: 25,
        plannedDurationSec: 1500,
        elapsedSec: 60,
        startedAt: t0,
        lastResumedAt: t0,
      },
      t1,
    );
    expect(running).toEqual({
      plannedDurationSec: 1500,
      elapsedSec: 195,
      remainingSec: 1305,
    });

    const paused = computeLiveFocusMetrics(
      {
        state: "PAUSED",
        plannedMinutes: 25,
        plannedDurationSec: 1500,
        elapsedSec: 195,
        startedAt: t0,
        lastResumedAt: t0,
      },
      new Date("2026-11-28T10:15:00.000Z"),
    );
    expect(paused).toEqual({
      plannedDurationSec: 1500,
      elapsedSec: 195,
      remainingSec: 1305,
    });

    const completed = computeLiveFocusMetrics(
      {
        state: "COMPLETED",
        plannedMinutes: 25,
        plannedDurationSec: 1500,
        elapsedSec: 1500,
        startedAt: t0,
        lastResumedAt: t0,
      },
      t1,
    );
    expect(completed.remainingSec).toBe(0);
    expect(completed.elapsedSec).toBe(1500);
  });
});

describe("Phase 1B: Server-Authoritative Focus State Machine & Authenticated SSE API", () => {
  let server: http.Server;
  let baseUrl = "";
  const createdUserIds: string[] = [];

  async function apiJson<T = Record<string, unknown>>(
    path: string,
    options: {
      method?: string;
      token?: string;
      body?: unknown;
    } = {},
  ): Promise<{ status: number; body: T }> {
    const res = await fetch(`${baseUrl}${path}`, {
      method: options.method ?? "GET",
      headers: {
        ...(options.body !== undefined
          ? { "Content-Type": "application/json" }
          : {}),
        ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
      },
      ...(options.body !== undefined
        ? { body: JSON.stringify(options.body) }
        : {}),
    });
    const body = (await res.json()) as T;
    return { status: res.status, body };
  }

  async function createAuthenticatedTestUser(label: string) {
    const email = `focus-p1b-${label}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`;
    const reg = await apiJson<{
      success: boolean;
      data: { token: string; user: { id: string; email: string } };
    }>("/api/users/register", {
      method: "POST",
      body: {
        name: `Focus Tester ${label}`,
        email,
        password: "Password123!",
      },
    });
    expect(reg.status).toBe(201);
    createdUserIds.push(reg.body.data.user.id);
    return {
      token: reg.body.data.token,
      userId: reg.body.data.user.id,
    };
  }

  async function createTask(token: string, title: string) {
    const res = await apiJson<{
      success: boolean;
      data: { id: string; title: string };
    }>("/api/tasks", {
      method: "POST",
      token,
      body: {
        title,
        priority: "HIGH",
      },
    });
    expect(res.status).toBe(201);
    return res.body.data;
  }

  beforeAll(async () => {
    server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    clearAllSubscribers();
    for (const userId of createdUserIds) {
      await db.delete(users).where(eq(users.id, userId));
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("runs full lifecycle start -> pause (interruption + snapshot) -> resume -> complete with accurate elapsedSec and Dashboard focus-minute compatibility", async () => {
    const { token, userId } = await createAuthenticatedTestUser("lifecycle");
    const task = await createTask(token, "Ship Phase 1B State Machine");

    // Subscribe a mock SSE socket for this user to verify emitted events
    const sseSocket = createMockSsePair();
    subscribeUser(userId, sseSocket.res, sseSocket.req);

    // 1. Initially no active session
    const initialActive = await apiJson<{
      success: boolean;
      session: unknown;
      data: { session: unknown };
    }>("/api/focus/active", { token });
    expect(initialActive.status).toBe(200);
    expect(initialActive.body.session).toBeNull();
    expect(initialActive.body.data.session).toBeNull();

    // 2. Start focus session
    const started = await apiJson<{
      success: boolean;
      session: {
        id: string;
        state: string;
        plannedDurationSec: number;
        elapsedSec: number;
        remainingSec: number;
        taskId: string;
        task: { id: string; title: string } | null;
      };
    }>("/api/focus/sessions/start", {
      method: "POST",
      token,
      body: {
        taskId: task.id,
        mode: "focus",
        plannedDurationSec: 1500,
      },
    });
    expect(started.status).toBe(201);
    const sessionId = started.body.session.id;
    expect(started.body.session.state).toBe("RUNNING");
    expect(started.body.session.plannedDurationSec).toBe(1500);
    expect(started.body.session.elapsedSec).toBe(0);
    expect(started.body.session.remainingSec).toBe(1500);
    expect(started.body.session.task?.title).toBe(
      "Ship Phase 1B State Machine",
    );

    // Backdate started_at & last_resumed_at by 90s to simulate elapsed deep work
    const ninetySecondsAgo = new Date(Date.now() - 90_000);
    await db
      .update(focusSessions)
      .set({
        startedAt: ninetySecondsAgo,
        lastResumedAt: ninetySecondsAgo,
      })
      .where(eq(focusSessions.id, sessionId));

    // Verify GET /api/focus/active computes live wall-clock elapsedSec & remainingSec
    const activeRunning = await apiJson<{
      session: {
        id: string;
        state: string;
        elapsedSec: number;
        remainingSec: number;
      };
    }>("/api/focus/active", { token });
    expect(activeRunning.status).toBe(200);
    expect(activeRunning.body.session.id).toBe(sessionId);
    expect(activeRunning.body.session.state).toBe("RUNNING");
    expect(activeRunning.body.session.elapsedSec).toBeGreaterThanOrEqual(90);
    expect(activeRunning.body.session.remainingSec).toBeLessThanOrEqual(1410);

    // 3. Pause with interruption + context snapshot
    const paused = await apiJson<{
      session: {
        id: string;
        state: string;
        elapsedSec: number;
        remainingSec: number;
        pausedAt: string | null;
        latestContextSnapshot: {
          stoppedAt: string;
          nextMicroStep: string;
          referenceUrl: string | null;
        } | null;
      };
      interruption: {
        id: string;
        source: string;
        note: string | null;
        resumedAt: string | null;
      };
      contextSnapshot: {
        id: string;
        taskId: string;
        sessionId: string;
        stoppedAt: string;
        nextMicroStep: string;
        referenceUrl: string | null;
      };
    }>(`/api/focus/sessions/${sessionId}/pause`, {
      method: "POST",
      token,
      body: {
        interruption: {
          source: "SLACK_OR_CHAT",
          note: "Urgent incident triage in Slack",
        },
        contextSnapshot: {
          stoppedAt: "Completed pause transaction handler",
          nextMicroStep: "Verify resume closes open interruption",
          referenceUrl: "https://example.com/focusflow/pr-42",
        },
      },
    });
    expect(paused.status).toBe(200);
    expect(paused.body.session.state).toBe("PAUSED");
    expect(paused.body.session.pausedAt).toBeTruthy();
    expect(paused.body.session.elapsedSec).toBeGreaterThanOrEqual(90);
    expect(paused.body.session.elapsedSec).toBeLessThan(110);
    expect(paused.body.interruption.source).toBe("SLACK_OR_CHAT");
    expect(paused.body.interruption.resumedAt).toBeNull();
    expect(paused.body.contextSnapshot.stoppedAt).toBe(
      "Completed pause transaction handler",
    );
    expect(paused.body.contextSnapshot.referenceUrl).toBe(
      "https://example.com/focusflow/pr-42",
    );
    expect(paused.body.session.latestContextSnapshot?.nextMicroStep).toBe(
      "Verify resume closes open interruption",
    );

    const pausedElapsedSec = paused.body.session.elapsedSec;

    // 4. Resume session -> closes open interruption & clears pausedAt
    const resumed = await apiJson<{
      session: {
        id: string;
        state: string;
        pausedAt: string | null;
        lastResumedAt: string | null;
        elapsedSec: number;
      };
    }>(`/api/focus/sessions/${sessionId}/resume`, {
      method: "POST",
      token,
      body: {},
    });
    expect(resumed.status).toBe(200);
    expect(resumed.body.session.state).toBe("RUNNING");
    expect(resumed.body.session.pausedAt).toBeNull();
    expect(resumed.body.session.lastResumedAt).toBeTruthy();

    const interruptionRows = await db
      .select()
      .from(focusInterruptions)
      .where(eq(focusInterruptions.sessionId, sessionId));
    expect(interruptionRows).toHaveLength(1);
    expect(interruptionRows[0]!.resumedAt).toBeInstanceOf(Date);

    // Backdate last_resumed_at by 60s to simulate second work interval
    await db
      .update(focusSessions)
      .set({ lastResumedAt: new Date(Date.now() - 60_000) })
      .where(eq(focusSessions.id, sessionId));

    // 5. Complete session
    const completed = await apiJson<{
      session: {
        id: string;
        state: string;
        elapsedSec: number;
        remainingSec: number;
        endedAt: string | null;
      };
    }>(`/api/focus/sessions/${sessionId}/complete`, {
      method: "POST",
      token,
      body: {},
    });
    expect(completed.status).toBe(200);
    expect(completed.body.session.state).toBe("COMPLETED");
    expect(completed.body.session.endedAt).toBeTruthy();
    expect(completed.body.session.remainingSec).toBe(0);
    expect(completed.body.session.elapsedSec).toBeGreaterThanOrEqual(
      pausedElapsedSec + 60,
    );

    // Active session should now be null
    const afterCompleteActive = await apiJson<{ session: unknown }>(
      "/api/focus/active",
      { token },
    );
    expect(afterCompleteActive.status).toBe(200);
    expect(afterCompleteActive.body.session).toBeNull();

    // Dashboard 7-day focus metrics must include the completed session
    const dashboard = await apiJson<{
      success: boolean;
      data: {
        overview: {
          todayFocusMinutes: number;
          todayFocusSessions: number;
          weeklyFocusMinutes: number;
        };
      };
    }>("/api/dashboard?timezone=UTC", { token });
    expect(dashboard.status).toBe(200);
    expect(dashboard.body.data.overview.todayFocusSessions).toBe(1);
    expect(dashboard.body.data.overview.todayFocusMinutes).toBeGreaterThanOrEqual(
      2,
    );
    expect(
      dashboard.body.data.overview.weeklyFocusMinutes,
    ).toBeGreaterThanOrEqual(2);

    // Verify SSE hub emitted focus.updated and focus.completed frames
    const streamLog = sseSocket.chunks.join("");
    expect(streamLog).toContain("event: focus.updated\n");
    expect(streamLog).toContain("event: focus.completed\n");

    sseSocket.reqEmitter.emit("close");
  });

  it("enforces 409 Conflict with { error, activeSession } when starting a second concurrent active session", async () => {
    const { token } = await createAuthenticatedTestUser("conflict");

    const first = await apiJson<{
      session: { id: string; state: string };
    }>("/api/focus/sessions/start", {
      method: "POST",
      token,
      body: {
        mode: "focus",
        plannedDurationSec: 1200,
      },
    });
    expect(first.status).toBe(201);
    const activeId = first.body.session.id;

    // Concurrent start while RUNNING -> 409
    const secondWhileRunning = await apiJson<{
      success: boolean;
      error: string;
      activeSession: { id: string; state: string };
    }>("/api/focus/sessions/start", {
      method: "POST",
      token,
      body: {
        mode: "short_break",
        plannedDurationSec: 300,
      },
    });
    expect(secondWhileRunning.status).toBe(409);
    expect(secondWhileRunning.body.error).toBeTruthy();
    expect(secondWhileRunning.body.activeSession.id).toBe(activeId);
    expect(secondWhileRunning.body.activeSession.state).toBe("RUNNING");

    // Pause first session, then attempt start while PAUSED -> still 409
    const paused = await apiJson(`/api/focus/sessions/${activeId}/pause`, {
      method: "POST",
      token,
      body: {},
    });
    expect(paused.status).toBe(200);

    const secondWhilePaused = await apiJson<{
      error: string;
      activeSession: { id: string; state: string };
    }>("/api/focus/sessions/start", {
      method: "POST",
      token,
      body: {
        mode: "focus",
        plannedDurationSec: 900,
      },
    });
    expect(secondWhilePaused.status).toBe(409);
    expect(secondWhilePaused.body.activeSession.id).toBe(activeId);
    expect(secondWhilePaused.body.activeSession.state).toBe("PAUSED");
  });

  it("handles abandon flow with interruption reason + context snapshot and returns latest breadcrumb via GET /api/focus/tasks/:taskId/latest-context", async () => {
    const { token, userId } = await createAuthenticatedTestUser("abandon");
    const task = await createTask(token, "Refactor API pagination");
    const emptyTask = await createTask(token, "Fresh task with no snapshots");

    const sseSocket = createMockSsePair();
    subscribeUser(userId, sseSocket.res, sseSocket.req);

    // Fresh task returns { snapshot: null }
    const emptyContext = await apiJson<{
      snapshot: unknown;
      data: { snapshot: unknown };
    }>(`/api/focus/tasks/${emptyTask.id}/latest-context`, { token });
    expect(emptyContext.status).toBe(200);
    expect(emptyContext.body.snapshot).toBeNull();

    const started = await apiJson<{ session: { id: string } }>(
      "/api/focus/sessions/start",
      {
        method: "POST",
        token,
        body: {
          taskId: task.id,
          mode: "focus",
          plannedDurationSec: 1800,
        },
      },
    );
    expect(started.status).toBe(201);
    const sessionId = started.body.session.id;

    const abandoned = await apiJson<{
      session: {
        id: string;
        state: string;
        endedAt: string | null;
      };
      interruption: {
        source: string;
        note: string | null;
      };
      contextSnapshot: {
        stoppedAt: string;
        nextMicroStep: string;
        sessionId: string;
      };
    }>(`/api/focus/sessions/${sessionId}/abandon`, {
      method: "POST",
      token,
      body: {
        interruption: {
          source: "BLOCKER",
          note: "Waiting on backend migration approval",
        },
        contextSnapshot: {
          stoppedAt: "Wrote cursor query in task.repository.ts",
          nextMicroStep: "Add composite index benchmark test",
          referenceUrl: "https://example.com/docs/pagination",
        },
      },
    });
    expect(abandoned.status).toBe(200);
    expect(abandoned.body.session.state).toBe("ABANDONED");
    expect(abandoned.body.session.endedAt).toBeTruthy();
    expect(abandoned.body.interruption.source).toBe("BLOCKER");
    expect(abandoned.body.contextSnapshot.sessionId).toBe(sessionId);

    // GET /api/focus/tasks/:taskId/latest-context returns saved breadcrumb
    const latestContext = await apiJson<{
      snapshot: {
        taskId: string;
        sessionId: string;
        stoppedAt: string;
        nextMicroStep: string;
        referenceUrl: string | null;
      };
    }>(`/api/focus/tasks/${task.id}/latest-context`, { token });
    expect(latestContext.status).toBe(200);
    expect(latestContext.body.snapshot.taskId).toBe(task.id);
    expect(latestContext.body.snapshot.sessionId).toBe(sessionId);
    expect(latestContext.body.snapshot.stoppedAt).toBe(
      "Wrote cursor query in task.repository.ts",
    );
    expect(latestContext.body.snapshot.nextMicroStep).toBe(
      "Add composite index benchmark test",
    );
    expect(latestContext.body.snapshot.referenceUrl).toBe(
      "https://example.com/docs/pagination",
    );

    expect(sseSocket.chunks.join("")).toContain("event: focus.abandoned\n");
    sseSocket.reqEmitter.emit("close");
  });

  it("rejects invalid state transitions (pausing COMPLETED, resuming RUNNING, re-completing COMPLETED)", async () => {
    const { token } = await createAuthenticatedTestUser("invalid");

    const started = await apiJson<{ session: { id: string } }>(
      "/api/focus/sessions/start",
      {
        method: "POST",
        token,
        body: {
          mode: "focus",
          plannedDurationSec: 600,
        },
      },
    );
    expect(started.status).toBe(201);
    const sessionId = started.body.session.id;

    // Resuming an already RUNNING session -> 409
    const resumeRunning = await apiJson(
      `/api/focus/sessions/${sessionId}/resume`,
      {
        method: "POST",
        token,
        body: {},
      },
    );
    expect(resumeRunning.status).toBe(409);

    // Complete session
    const completed = await apiJson(
      `/api/focus/sessions/${sessionId}/complete`,
      {
        method: "POST",
        token,
        body: {},
      },
    );
    expect(completed.status).toBe(200);

    // Pausing an already COMPLETED session -> 409
    const pauseCompleted = await apiJson(
      `/api/focus/sessions/${sessionId}/pause`,
      {
        method: "POST",
        token,
        body: {},
      },
    );
    expect(pauseCompleted.status).toBe(409);

    // Resuming a COMPLETED session -> 409
    const resumeCompleted = await apiJson(
      `/api/focus/sessions/${sessionId}/resume`,
      {
        method: "POST",
        token,
        body: {},
      },
    );
    expect(resumeCompleted.status).toBe(409);

    // Re-completing or abandoning a COMPLETED session -> 409
    const completeAgain = await apiJson(
      `/api/focus/sessions/${sessionId}/complete`,
      {
        method: "POST",
        token,
        body: {},
      },
    );
    expect(completeAgain.status).toBe(409);

    const abandonCompleted = await apiJson(
      `/api/focus/sessions/${sessionId}/abandon`,
      {
        method: "POST",
        token,
        body: {},
      },
    );
    expect(abandonCompleted.status).toBe(409);
  });

  it("GET /api/events/stream rejects missing auth and query-string JWTs, and streams connected + focus events with Bearer header", async () => {
    const { token } = await createAuthenticatedTestUser("sse");

    // 1. Missing Authorization header -> 401
    const noAuthRes = await fetch(`${baseUrl}/api/events/stream`);
    expect(noAuthRes.status).toBe(401);

    // 2. JWT passed in query string MUST be rejected -> 401
    const queryJwtRes = await fetch(
      `${baseUrl}/api/events/stream?token=${encodeURIComponent(token)}`,
    );
    expect(queryJwtRes.status).toBe(401);

    // 3. Valid Authorization: Bearer <token> connects and receives connected + focus.updated
    const controller = new AbortController();
    const streamRes = await fetch(`${baseUrl}/api/events/stream`, {
      headers: {
        Authorization: `Bearer ${token}`,
      },
      signal: controller.signal,
    });
    expect(streamRes.status).toBe(200);
    expect(streamRes.headers.get("content-type")).toContain(
      "text/event-stream",
    );

    const reader = streamRes.body!.getReader();
    const decoder = new TextDecoder();

    // Read initial connected event
    const firstChunk = await reader.read();
    const firstText = decoder.decode(firstChunk.value, { stream: true });
    expect(firstText).toContain("event: connected\n");

    // Trigger a focus session start and verify SSE delivers focus.updated
    const started = await apiJson<{ session: { id: string } }>(
      "/api/focus/sessions/start",
      {
        method: "POST",
        token,
        body: {
          mode: "focus",
          plannedDurationSec: 600,
        },
      },
    );
    expect(started.status).toBe(201);

    let collected = firstText;
    while (!collected.includes("event: focus.updated\n")) {
      const nextChunk = await reader.read();
      if (nextChunk.done) break;
      collected += decoder.decode(nextChunk.value, { stream: true });
    }

    expect(collected).toContain("event: focus.updated\n");
    expect(collected).toContain(started.body.session.id);

    controller.abort();
    await reader.cancel().catch(() => undefined);
  });
});
