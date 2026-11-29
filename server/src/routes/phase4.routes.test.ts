import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "../../../src/db/index.js";
import {
  focusInterruptions,
  focusSessions,
  habitCompletions,
  habits,
  tasks,
  users,
} from "../../../src/db/schema.js";
import app from "../app.js";
import {
  createSignedOAuthState,
  decryptCalendarToken,
  encryptCalendarToken,
  verifySignedOAuthState,
} from "../integrations/googleCalendar/googleCalendarService.js";
import { addDaysToDateKey, formatLocalDate } from "../utils/streak.js";

describe("Phase 4B Routes — Calendar Sync, Glass-Box Schedule, Ripple Rebalance & Rituals", () => {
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

  it("reduces availableForTasksMinutes in GET /api/capacity/today when manual meetings are added and merges overlapping meetings", async () => {
    const { token } = await registerUser("p4b-cap", "Capacity Tester");
    const todayKey = formatLocalDate(new Date(), "UTC");

    // Baseline capacity with zero meetings
    const baseRes = await fetch(`${baseUrl}/api/capacity/today`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(baseRes.status).toBe(200);
    const baseBody = (await baseRes.json()) as {
      data: {
        dailyBudgetMinutes: number;
        calendarBusyMinutes: number;
        availableForTasksMinutes: number;
      };
    };
    expect(baseBody.data.calendarBusyMinutes).toBe(0);
    expect(baseBody.data.availableForTasksMinutes).toBe(
      baseBody.data.dailyBudgetMinutes,
    );

    // Add 60-min manual meeting inside default 09:00-18:00 UTC workday (10:00-11:00)
    const ev1Res = await fetch(`${baseUrl}/api/calendar/events/manual`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        title: "Sprint Planning",
        startAt: `${todayKey}T10:00:00.000Z`,
        endAt: `${todayKey}T11:00:00.000Z`,
      }),
    });
    expect(ev1Res.status).toBe(201);
    const ev1Body = (await ev1Res.json()) as { data: { id: string } };

    // Add overlapping 60-min meeting (10:30-11:30) -> merged total should be 90m, NOT 120m
    const ev2Res = await fetch(`${baseUrl}/api/calendar/events/manual`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        title: "Design Sync",
        startAt: `${todayKey}T10:30:00.000Z`,
        endAt: `${todayKey}T11:30:00.000Z`,
      }),
    });
    expect(ev2Res.status).toBe(201);

    const updatedRes = await fetch(`${baseUrl}/api/capacity/today`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(updatedRes.status).toBe(200);
    const updatedBody = (await updatedRes.json()) as {
      data: {
        dailyBudgetMinutes: number;
        calendarBusyMinutes: number;
        availableForTasksMinutes: number;
      };
    };

    expect(updatedBody.data.calendarBusyMinutes).toBe(90);
    expect(updatedBody.data.availableForTasksMinutes).toBe(
      baseBody.data.dailyBudgetMinutes - 90,
    );

    // Deleting the first manual event reduces busy minutes from 90m to 60m
    const delRes = await fetch(
      `${baseUrl}/api/calendar/events/${ev1Body.data.id}`,
      {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      },
    );
    expect(delRes.status).toBe(200);

    const afterDelRes = await fetch(`${baseUrl}/api/capacity/today`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const afterDelBody = (await afterDelRes.json()) as {
      data: { calendarBusyMinutes: number };
    };
    expect(afterDelBody.data.calendarBusyMinutes).toBe(60);
  });

  it("runs propose -> lock -> overlapping meeting -> conflict flag -> ripple rebalance preview -> commit end-to-end", async () => {
    const { token, userId } = await registerUser(
      "p4b-sched",
      "Scheduler Tester",
    );
    const { token: otherToken } = await registerUser(
      "p4b-other",
      "Other User",
    );

    // Use tomorrow in UTC so the entire workday (09:00-18:00) is always in the future
    const todayKey = formatLocalDate(new Date(), "UTC");
    const targetDate = addDaysToDateKey(todayKey, 1);

    // Create two tasks due on targetDate
    const [taskDeep] = await db
      .insert(tasks)
      .values({
        userId,
        title: "Build Glass-Box Scheduler",
        priority: "HIGH",
        status: "TODO",
        dueDate: new Date(`${targetDate}T12:00:00.000Z`),
        estimatedPomodoros: 3, // 75m
      })
      .returning();

    const [taskQuick] = await db
      .insert(tasks)
      .values({
        userId,
        title: "Update release notes",
        priority: "LOW",
        status: "TODO",
        dueDate: new Date(`${targetDate}T12:00:00.000Z`),
        estimatedPomodoros: 1, // 25m
      })
      .returning();

    // 1. Propose schedule (read-only)
    const proposeRes = await fetch(`${baseUrl}/api/schedule/propose`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ date: targetDate }),
    });
    expect(proposeRes.status).toBe(200);
    const proposeBody = (await proposeRes.json()) as {
      data: {
        proposedBlocks: Array<{
          taskId: string;
          title: string;
          startAt: string;
          endAt: string;
          windowType: "DEEP" | "SHALLOW";
        }>;
        unscheduledTasks: unknown[];
      };
    };
    expect(proposeBody.data.proposedBlocks.length).toBe(2);
    expect(proposeBody.data.unscheduledTasks.length).toBe(0);

    // Verify propose did not mutate DB
    const beforeLockDayRes = await fetch(
      `${baseUrl}/api/schedule/day?date=${targetDate}`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    const beforeLockDay = (await beforeLockDayRes.json()) as {
      data: { blocks: unknown[]; conflicts: string[] };
    };
    expect(beforeLockDay.data.blocks.length).toBe(0);

    // 2. Lock proposed blocks
    const lockRes = await fetch(`${baseUrl}/api/schedule/lock`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        blocks: proposeBody.data.proposedBlocks.map((b) => ({
          taskId: b.taskId,
          title: b.title,
          startAt: b.startAt,
          endAt: b.endAt,
          windowType: b.windowType,
        })),
      }),
    });
    expect(lockRes.status).toBe(201);
    const lockBody = (await lockRes.json()) as {
      data: {
        blocks: Array<{
          id: string;
          taskId: string;
          startAt: string;
          endAt: string;
        }>;
      };
    };
    expect(lockBody.data.blocks.length).toBe(2);

    const deepBlock = lockBody.data.blocks.find(
      (b) => b.taskId === taskDeep!.id,
    )!;
    const quickBlock = lockBody.data.blocks.find(
      (b) => b.taskId === taskQuick!.id,
    )!;
    expect(deepBlock).toBeTruthy();
    expect(quickBlock).toBeTruthy();

    // 3. Add a manual meeting directly overlapping the locked deep block
    const meetingRes = await fetch(`${baseUrl}/api/calendar/events/manual`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        title: "Urgent Incident Review",
        startAt: deepBlock.startAt,
        endAt: deepBlock.endAt,
      }),
    });
    expect(meetingRes.status).toBe(201);

    // 4. GET /api/schedule/day flags the overlapped block in conflicts
    const conflictDayRes = await fetch(
      `${baseUrl}/api/schedule/day?date=${targetDate}`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    expect(conflictDayRes.status).toBe(200);
    const conflictDay = (await conflictDayRes.json()) as {
      data: { conflicts: string[]; events: unknown[]; blocks: unknown[] };
    };
    expect(conflictDay.data.conflicts).toContain(deepBlock.id);
    expect(conflictDay.data.conflicts).not.toContain(quickBlock.id);

    // 5. Preview ripple rebalance (read-only)
    const previewRes = await fetch(
      `${baseUrl}/api/schedule/rebalance/preview`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ date: targetDate }),
      },
    );
    expect(previewRes.status).toBe(200);
    const previewBody = (await previewRes.json()) as {
      data: {
        movedCount: number;
        unscheduledCount: number;
        changes: Array<{
          blockId: string;
          outcome: "UNCHANGED" | "MOVED" | "UNSCHEDULED";
          newStartAt: string | null;
          newEndAt: string | null;
        }>;
      };
    };

    expect(previewBody.data.movedCount).toBe(1);
    expect(previewBody.data.unscheduledCount).toBe(0);
    const movedChange = previewBody.data.changes.find(
      (c) => c.blockId === deepBlock.id,
    )!;
    expect(movedChange.outcome).toBe("MOVED");
    expect(movedChange.newStartAt).toBeTruthy();
    expect(movedChange.newEndAt).toBeTruthy();
    expect(movedChange.newStartAt).not.toBe(deepBlock.startAt);

    // 6. Commit the rebalance move
    const commitRes = await fetch(`${baseUrl}/api/schedule/rebalance/commit`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        moves: [
          {
            blockId: movedChange.blockId,
            newStartAt: movedChange.newStartAt,
            newEndAt: movedChange.newEndAt,
          },
        ],
      }),
    });
    expect(commitRes.status).toBe(200);

    // Verify conflicts are now completely resolved and new timestamps persisted
    const resolvedDayRes = await fetch(
      `${baseUrl}/api/schedule/day?date=${targetDate}`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    const resolvedDay = (await resolvedDayRes.json()) as {
      data: {
        conflicts: string[];
        blocks: Array<{ id: string; startAt: string; endAt: string }>;
      };
    };
    expect(resolvedDay.data.conflicts).toEqual([]);
    const persistedDeep = resolvedDay.data.blocks.find(
      (b) => b.id === deepBlock.id,
    )!;
    expect(persistedDeep.startAt).toBe(movedChange.newStartAt);
    expect(persistedDeep.endAt).toBe(movedChange.newEndAt);

    // Verify cross-user isolation on PATCH/DELETE block
    const foreignPatch = await fetch(
      `${baseUrl}/api/schedule/blocks/${deepBlock.id}`,
      {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${otherToken}`,
        },
        body: JSON.stringify({ title: "Hijacked" }),
      },
    );
    expect(foreignPatch.status).toBe(404);
  });

  it("serves GET /api/rituals/morning and atomically triages overdue tasks via POST /api/rituals/morning/triage", async () => {
    const { token, userId } = await registerUser("p4b-morn", "Morning Tester");
    const todayKey = formatLocalDate(new Date(), "UTC");
    const twoDaysAgo = addDaysToDateKey(todayKey, -2);
    const fiveDaysAgo = addDaysToDateKey(todayKey, -5);

    const [t1, t2, t3] = await db
      .insert(tasks)
      .values([
        {
          userId,
          title: "Overdue API doc",
          priority: "HIGH",
          status: "TODO",
          dueDate: new Date(`${twoDaysAgo}T12:00:00.000Z`),
          estimatedPomodoros: 2,
        },
        {
          userId,
          title: "Overdue dependency cleanup",
          priority: "MEDIUM",
          status: "TODO",
          dueDate: new Date(`${fiveDaysAgo}T12:00:00.000Z`),
          estimatedPomodoros: 1,
        },
        {
          userId,
          title: "Obsolete brainstorm",
          priority: "LOW",
          status: "TODO",
          dueDate: new Date(`${twoDaysAgo}T12:00:00.000Z`),
          estimatedPomodoros: 1,
        },
      ])
      .returning();

    const morningRes = await fetch(`${baseUrl}/api/rituals/morning`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(morningRes.status).toBe(200);
    const morningBody = (await morningRes.json()) as {
      data: {
        overdueTasks: Array<{ id: string; daysOverdue: number }>;
        todayCapacity: { dailyBudgetMinutes: number };
        todayEvents: unknown[];
        proposedBlocks: unknown[];
      };
    };

    expect(morningBody.data.overdueTasks.length).toBe(3);
    expect(
      morningBody.data.overdueTasks.find((t) => t.id === t2!.id)?.daysOverdue,
    ).toBe(5);
    expect(
      morningBody.data.overdueTasks.find((t) => t.id === t1!.id)?.daysOverdue,
    ).toBe(2);
    expect(morningBody.data.todayCapacity.dailyBudgetMinutes).toBe(240);
    expect(Array.isArray(morningBody.data.todayEvents)).toBe(true);
    expect(Array.isArray(morningBody.data.proposedBlocks)).toBe(true);

    // Triage all 3 overdue tasks atomically
    const triageRes = await fetch(`${baseUrl}/api/rituals/morning/triage`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        decisions: [
          { taskId: t1!.id, action: "today" },
          { taskId: t2!.id, action: "tomorrow" },
          { taskId: t3!.id, action: "archive" },
        ],
      }),
    });
    expect(triageRes.status).toBe(200);
    const triageBody = (await triageRes.json()) as {
      data: { updatedCount: number };
    };
    expect(triageBody.data.updatedCount).toBe(3);

    // Re-fetch morning ritual: overdue list should now be empty
    const afterTriageRes = await fetch(`${baseUrl}/api/rituals/morning`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const afterTriageBody = (await afterTriageRes.json()) as {
      data: { overdueTasks: unknown[] };
    };
    expect(afterTriageBody.data.overdueTasks.length).toBe(0);

    // Verify DB mutations directly
    const updatedRows = await db
      .select()
      .from(tasks)
      .where(eq(tasks.userId, userId));
    const byId = new Map(updatedRows.map((r) => [r.id, r]));
    expect(formatLocalDate(byId.get(t1!.id)!.dueDate!, "UTC")).toBe(todayKey);
    expect(formatLocalDate(byId.get(t2!.id)!.dueDate!, "UTC")).toBe(
      addDaysToDateKey(todayKey, 1),
    );
    expect(byId.get(t3!.id)!.status).toBe("COMPLETED");
  });

  it("computes accurate Pomodoro counts, interruption breakdown, habits, and markdownSummary in GET /api/rituals/evening", async () => {
    const { token, userId } = await registerUser("p4b-eve", "Evening Tester");
    const todayKey = formatLocalDate(new Date(), "UTC");
    const now = new Date();

    // Seed tasks: 1 completed today (2 pomodoros) + 1 open today (3 pomodoros)
    const [doneTask] = await db
      .insert(tasks)
      .values([
        {
          userId,
          title: "Ship Phase 4B endpoints",
          priority: "HIGH",
          status: "COMPLETED",
          dueDate: new Date(`${todayKey}T12:00:00.000Z`),
          completedAt: now,
          estimatedPomodoros: 2,
        },
        {
          userId,
          title: "Write Phase 4C UI",
          priority: "MEDIUM",
          status: "TODO",
          dueDate: new Date(`${todayKey}T12:00:00.000Z`),
          estimatedPomodoros: 3,
        },
      ])
      .returning();

    // Seed 2 completed FOCUS sessions (25m each = 50m total)
    const [sess1] = await db
      .insert(focusSessions)
      .values([
        {
          userId,
          taskId: doneTask!.id,
          sessionType: "FOCUS",
          status: "COMPLETED",
          state: "COMPLETED",
          plannedMinutes: 25,
          plannedDurationSec: 1500,
          actualSeconds: 1500,
          elapsedSec: 1500,
          startedAt: now,
          endedAt: now,
        },
        {
          userId,
          taskId: doneTask!.id,
          sessionType: "FOCUS",
          status: "COMPLETED",
          state: "COMPLETED",
          plannedMinutes: 25,
          plannedDurationSec: 1500,
          actualSeconds: 1500,
          elapsedSec: 1500,
          startedAt: now,
          endedAt: now,
        },
      ])
      .returning();

    // Seed focus interruptions today: 2x SLACK_OR_CHAT, 1x MEETING
    await db.insert(focusInterruptions).values([
      { userId, sessionId: sess1!.id, source: "SLACK_OR_CHAT", note: "Ping" },
      { userId, sessionId: sess1!.id, source: "SLACK_OR_CHAT", note: "DM" },
      { userId, sessionId: sess1!.id, source: "MEETING", note: "Ad-hoc sync" },
    ]);

    // Seed 2 daily habits, 1 completed today
    const [h1] = await db
      .insert(habits)
      .values([
        { userId, name: "Read 20 mins", frequency: "DAILY", estimatedMinutes: 20 },
        { userId, name: "Evening stretch", frequency: "DAILY", estimatedMinutes: 10 },
      ])
      .returning();

    await db.insert(habitCompletions).values({
      userId,
      habitId: h1!.id,
      completedDate: todayKey,
    });

    const eveRes = await fetch(`${baseUrl}/api/rituals/evening`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(eveRes.status).toBe(200);
    const eveBody = (await eveRes.json()) as {
      data: {
        plannedPomodoros: number;
        completedPomodoros: number;
        focusMinutes: number;
        completedTasksCount: number;
        openTodayTasksCount: number;
        interruptionBreakdown: Record<string, number>;
        habitsCompletedCount: number;
        habitsTotalCount: number;
        markdownSummary: string;
      };
    };

    expect(eveBody.data.plannedPomodoros).toBe(5);
    expect(eveBody.data.completedPomodoros).toBe(2);
    expect(eveBody.data.focusMinutes).toBe(50);
    expect(eveBody.data.completedTasksCount).toBe(1);
    expect(eveBody.data.openTodayTasksCount).toBe(1);
    expect(eveBody.data.interruptionBreakdown).toEqual({
      SLACK_OR_CHAT: 2,
      MEETING: 1,
    });
    expect(eveBody.data.habitsCompletedCount).toBe(1);
    expect(eveBody.data.habitsTotalCount).toBe(2);
    expect(eveBody.data.markdownSummary).toContain(`## Daily Work Log — ${todayKey}`);
    expect(eveBody.data.markdownSummary).toContain("50 min");
    expect(eveBody.data.markdownSummary).toContain("Ship Phase 4B endpoints");
    expect(eveBody.data.markdownSummary).toContain("Slack / Chat: 2");
  });

  it("validates workdayStartHour/workdayEndHour in PATCH /api/users/me, calendar status/503, and AES-GCM token crypto", async () => {
    const { token, userId } = await registerUser("p4b-cfg", "Config Tester");

    // Valid working hours update
    const okRes = await fetch(`${baseUrl}/api/users/me`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ workdayStartHour: 8, workdayEndHour: 17 }),
    });
    expect(okRes.status).toBe(200);
    const okBody = (await okRes.json()) as {
      data: { workdayStartHour: number; workdayEndHour: number };
    };
    expect(okBody.data.workdayStartHour).toBe(8);
    expect(okBody.data.workdayEndHour).toBe(17);

    // Invalid: end <= start
    const badRes = await fetch(`${baseUrl}/api/users/me`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ workdayStartHour: 18, workdayEndHour: 17 }),
    });
    expect(badRes.status).toBe(400);

    // Invalid partial update: setting workdayStartHour=18 when stored workdayEndHour=17
    const partialBadRes = await fetch(`${baseUrl}/api/users/me`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ workdayStartHour: 18 }),
    });
    expect(partialBadRes.status).toBe(400);

    // Calendar status works out of the box without Google credentials
    const statusRes = await fetch(`${baseUrl}/api/calendar/status`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(statusRes.status).toBe(200);
    const statusBody = (await statusRes.json()) as {
      data: { connected: boolean; googleOAuthConfigured: boolean };
    };
    expect(statusBody.data.connected).toBe(false);

    // Auth URL returns 503 cleanly when Google OAuth env vars are not configured
    if (!statusBody.data.googleOAuthConfigured) {
      const authUrlRes = await fetch(`${baseUrl}/api/calendar/google/auth-url`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(authUrlRes.status).toBe(503);
    }

    // AES-256-GCM token round-trip & HMAC state verification
    const encrypted = encryptCalendarToken("ya29.test-access-token-xyz");
    expect(encrypted).not.toContain("ya29.test-access-token-xyz");
    expect(decryptCalendarToken(encrypted)).toBe("ya29.test-access-token-xyz");

    const signedState = createSignedOAuthState(userId);
    expect(verifySignedOAuthState(signedState).userId).toBe(userId);
    expect(() => verifySignedOAuthState(`${signedState}tampered`)).toThrow();
  });
});
