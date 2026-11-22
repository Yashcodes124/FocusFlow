process.env.NODE_ENV = "test";

import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import app from "../app.js";
import { deleteUserById } from "../repositories/user.repository.js";
import { db, pool } from "../../../src/db/index.js";
import { focusSessions } from "../../../src/db/schema.js";

let server: Server;
let baseUrl = "";
const createdUserIds: string[] = [];

async function apiRequest(
  path: string,
  options: { method?: string; token?: string; body?: unknown } = {},
) {
  const headers: Record<string, string> = {};
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  if (options.body !== undefined) headers["Content-Type"] = "application/json";

  const res = await fetch(`${baseUrl}${path}`, {
    method: options.method ?? "GET",
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });

  const json = (await res.json()) as Record<string, unknown>;
  return { status: res.status, body: json };
}

before(async () => {
  await new Promise<void>((resolve) => {
    server = app.listen(0, "127.0.0.1", () => {
      const addr = server.address() as AddressInfo;
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

after(async () => {
  for (const id of createdUserIds) {
    try {
      await deleteUserById(id);
    } catch {
      // Ignore cleanup errors
    }
  }
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await pool.end();
});

test("GET /api/analytics/energy-profile and POST /api/analytics/daily-briefing enforce auth and aggregate PostgreSQL focus sessions", async () => {
  const unauth = await apiRequest("/api/analytics/energy-profile");
  assert.equal(unauth.status, 401);

  const suffix = `${Date.now()}-${Math.floor(Math.random() * 10000)}`;
  const reg = await apiRequest("/api/users/register", {
    method: "POST",
    body: {
      name: "Energy Tester",
      email: `energy-${suffix}@example.com`,
      password: "StrongPassword123",
    },
  });
  assert.equal(reg.status, 201);
  const userId = (reg.body.user as { id: string }).id;
  const token = reg.body.token as string;
  createdUserIds.push(userId);

  // Empty profile first
  const emptyRes = await apiRequest("/api/analytics/energy-profile?timezone=UTC", {
    token,
  });
  assert.equal(emptyRes.status, 200);
  const emptyData = emptyRes.body.data as {
    cognitiveCapacityScore: number;
    hourlyPerformance: unknown[];
    peakWindow: unknown;
    slumpWindow: unknown;
  };
  assert.equal(emptyData.cognitiveCapacityScore, 0);
  assert.equal(emptyData.hourlyPerformance.length, 24);
  assert.equal(emptyData.peakWindow, null);
  assert.equal(emptyData.slumpWindow, null);

  // Seed historical focus_sessions across peak (09:00-11:00) and slump (15:00-17:00)
  const now = new Date();
  const makeUtcDate = (daysAgo: number, hour: number) => {
    const d = new Date(now.getTime() - daysAgo * 24 * 60 * 60 * 1000);
    d.setUTCHours(hour, 10, 0, 0);
    return d;
  };

  await db.insert(focusSessions).values([
    {
      userId,
      sessionType: "FOCUS",
      status: "COMPLETED",
      plannedMinutes: 50,
      actualSeconds: 3000,
      startedAt: makeUtcDate(1, 9),
      endedAt: makeUtcDate(1, 9),
    },
    {
      userId,
      sessionType: "FOCUS",
      status: "COMPLETED",
      plannedMinutes: 50,
      actualSeconds: 3000,
      startedAt: makeUtcDate(2, 10),
      endedAt: makeUtcDate(2, 10),
    },
    {
      userId,
      sessionType: "FOCUS",
      status: "COMPLETED",
      plannedMinutes: 45,
      actualSeconds: 2700,
      startedAt: makeUtcDate(3, 9),
      endedAt: makeUtcDate(3, 9),
    },
    {
      userId,
      sessionType: "FOCUS",
      status: "CANCELLED",
      plannedMinutes: 25,
      actualSeconds: 300,
      startedAt: makeUtcDate(1, 15),
      endedAt: makeUtcDate(1, 15),
    },
    {
      userId,
      sessionType: "FOCUS",
      status: "CANCELLED",
      plannedMinutes: 25,
      actualSeconds: 240,
      startedAt: makeUtcDate(2, 16),
      endedAt: makeUtcDate(2, 16),
    },
  ]);

  const populatedRes = await apiRequest(
    "/api/analytics/energy-profile?timezone=UTC",
    { token },
  );
  assert.equal(populatedRes.status, 200);
  const profile = populatedRes.body.data as {
    cognitiveCapacityScore: number;
    peakWindow: { label: string; completionRate: number } | null;
    slumpWindow: { label: string; completionRate: number } | null;
    totalSessions30d: number;
    completedSessions30d: number;
    abandonedSessions30d: number;
    recommendedSessionLength: number;
    actionableInsight: string;
  };

  assert.equal(profile.totalSessions30d, 5);
  assert.equal(profile.completedSessions30d, 3);
  assert.equal(profile.abandonedSessions30d, 2);
  assert.ok(profile.cognitiveCapacityScore > 0);
  assert.equal(profile.peakWindow?.label, "09:00–11:00");
  assert.equal(profile.peakWindow?.completionRate, 100);
  assert.equal(profile.slumpWindow?.label, "15:00–17:00");
  assert.equal(profile.slumpWindow?.completionRate, 0);
  assert.ok(
    profile.recommendedSessionLength === 25 ||
      profile.recommendedSessionLength === 50,
  );
  assert.ok(profile.actionableInsight.length > 10);

  // Daily briefing works with graceful fallback when GEMINI_API_KEY is absent
  const prevKey = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;
  try {
    const briefingRes = await apiRequest("/api/analytics/daily-briefing", {
      method: "POST",
      token,
      body: { timezone: "UTC" },
    });
    assert.equal(briefingRes.status, 200);
    const briefing = briefingRes.body.data as {
      briefing: string;
      source: string;
      cognitiveCapacityScore: number;
    };
    assert.equal(briefing.source, "deterministic");
    assert.ok(briefing.briefing.includes("09:00–11:00"));
    assert.equal(briefing.cognitiveCapacityScore, profile.cognitiveCapacityScore);
  } finally {
    if (prevKey !== undefined) {
      process.env.GEMINI_API_KEY = prevKey;
    }
  }
});
