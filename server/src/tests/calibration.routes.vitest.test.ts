import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { VelocityProfileDTO } from "../../../shared/types/calibration.js";
import app from "../app.js";
import { deleteUserById } from "../repositories/user.repository.js";
import {
  applyVelocityCalibrationToSubtasks,
  setAiDecomposeGeneratorForTest,
} from "../services/ai.service.js";
import { formatLocalDate } from "../utils/streak.js";

process.env.NODE_ENV = "test";

let server: Server;
let baseUrl = "";
const createdUserIds: string[] = [];

async function apiRequest(
  path: string,
  options: {
    method?: string;
    token?: string;
    body?: unknown;
  } = {},
) {
  const headers: Record<string, string> = {};
  if (options.token) {
    headers.Authorization = `Bearer ${options.token}`;
  }
  if (options.body !== undefined) {
    headers["Content-Type"] = "application/json";
  }

  const res = await fetch(`${baseUrl}${path}`, {
    method: options.method ?? "GET",
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });

  const json = (await res.json()) as Record<string, any>;
  return { status: res.status, body: json };
}

async function registerTestUser(prefix: string) {
  const suffix = `${Date.now()}-${Math.floor(Math.random() * 100000)}`;
  const res = await apiRequest("/api/users/register", {
    method: "POST",
    body: {
      name: `Phase2B ${prefix}`,
      email: `${prefix}-${suffix}@example.com`,
      password: "StrongPassword123!",
      timezone: "UTC",
    },
  });
  expect(res.status).toBe(201);
  const userId = res.body.user.id as string;
  const token = res.body.token as string;
  createdUserIds.push(userId);
  return { userId, token };
}

beforeAll(async () => {
  await new Promise<void>((resolve) => {
    server = app.listen(0, "127.0.0.1", () => {
      const addr = server.address() as AddressInfo;
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

afterAll(async () => {
  setAiDecomposeGeneratorForTest(null);
  for (const id of createdUserIds) {
    try {
      await deleteUserById(id);
    } catch {
      // Ignore cleanup errors
    }
  }
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe("Phase 2B: Capacity Physics, Auto-Defer, User Budget & Calibrated AI Decomposer", () => {
  it("computes GET /api/capacity/today with habit reservations and overcommit detection", async () => {
    const { token } = await registerTestUser("cap-today");
    const todayKey = formatLocalDate(new Date(), "UTC");

    // Set daily focus budget to 120 minutes
    const budgetRes = await apiRequest("/api/users/me", {
      method: "PATCH",
      token,
      body: { dailyFocusBudgetMinutes: 120, focusDurationMinutes: 25 },
    });
    expect(budgetRes.status).toBe(200);
    expect(budgetRes.body.data.dailyFocusBudgetMinutes).toBe(120);

    // Create 2 daily habits (default estimatedMinutes = 15 each => 30m reserved)
    // Available for tasks = 120 - 30 = 90m
    for (const name of ["Morning stretch", "Daily review"]) {
      const hRes = await apiRequest("/api/habits", {
        method: "POST",
        token,
        body: { name, frequency: "DAILY" },
      });
      expect(hRes.status).toBe(201);
    }

    // Create 2 tasks due today totaling 6 pomodoros (6 * 25 = 150m planned => 60m overcommit)
    const t1 = await apiRequest("/api/tasks", {
      method: "POST",
      token,
      body: {
        title: "Ship payment webhook retries",
        priority: "HIGH",
        dueDate: todayKey,
        estimatedPomodoros: 3,
      },
    });
    expect(t1.status).toBe(201);
    expect(t1.body.data.estimatedPomodoros).toBe(3);

    const t2 = await apiRequest("/api/tasks", {
      method: "POST",
      token,
      body: {
        title: "Clean up old feature flags",
        priority: "LOW",
        dueDate: todayKey,
        estimatedPomodoros: 3,
      },
    });
    expect(t2.status).toBe(201);

    const capRes = await apiRequest("/api/capacity/today", { token });
    expect(capRes.status).toBe(200);
    expect(capRes.body.data).toMatchObject({
      date: todayKey,
      timezone: "UTC",
      dailyBudgetMinutes: 120,
      habitReservedMinutes: 30,
      availableForTasksMinutes: 90,
      plannedTaskMinutes: 150,
      isOvercommitted: true,
      overcommitMinutes: 60,
      remainingMinutes: 0,
      utilizationPct: 167,
    });
  });

  it("handles POST /api/capacity/auto-defer dryRun preview vs commit while protecting high-priority and active-session tasks", async () => {
    const { token } = await registerTestUser("auto-defer");
    const todayKey = formatLocalDate(new Date(), "UTC");

    // Daily budget = 100m, 0 habits => available = 100m
    await apiRequest("/api/users/me", {
      method: "PATCH",
      token,
      body: { dailyFocusBudgetMinutes: 100, focusDurationMinutes: 25 },
    });

    // 1. High-priority task (2 pomodoros = 50m) -> should stay today
    const highTaskRes = await apiRequest("/api/tasks", {
      method: "POST",
      token,
      body: {
        title: "Critical production fix",
        priority: "HIGH",
        dueDate: todayKey,
        estimatedPomodoros: 2,
      },
    });
    const highTaskId = highTaskRes.body.data.id as string;

    // 2. Low-priority task WITH active RUNNING focus session (2 pomodoros = 50m) -> MUST BE PROTECTED
    const activeLowRes = await apiRequest("/api/tasks", {
      method: "POST",
      token,
      body: {
        title: "Active low-priority task in progress",
        priority: "LOW",
        dueDate: todayKey,
        estimatedPomodoros: 2,
      },
    });
    const activeLowTaskId = activeLowRes.body.data.id as string;

    const startRes = await apiRequest("/api/focus/sessions/start", {
      method: "POST",
      token,
      body: {
        taskId: activeLowTaskId,
        mode: "focus",
        plannedDurationSec: 1500,
      },
    });
    expect(startRes.status).toBe(201);

    // 3. Low-priority idle task (3 pomodoros = 75m) -> should be deferred to clear 75m overcommit
    const idleLowRes = await apiRequest("/api/tasks", {
      method: "POST",
      token,
      body: {
        title: "Refactor internal readme links",
        priority: "LOW",
        dueDate: todayKey,
        estimatedPomodoros: 3,
      },
    });
    const idleLowTaskId = idleLowRes.body.data.id as string;

    // Total planned = 50 + 50 + 75 = 175m > 100m available (overcommit = 75m)
    const dryRunRes = await apiRequest("/api/capacity/auto-defer", {
      method: "POST",
      token,
      body: { dryRun: true },
    });
    expect(dryRunRes.status).toBe(200);
    expect(dryRunRes.body.data.committed).toBe(false);
    expect(dryRunRes.body.data.deferredTasks).toHaveLength(1);
    expect(dryRunRes.body.data.deferredTasks[0].taskId).toBe(idleLowTaskId);
    expect(dryRunRes.body.data.newCapacityPreview.isOvercommitted).toBe(false);
    expect(dryRunRes.body.data.newCapacityPreview.plannedTaskMinutes).toBe(100);

    // Verify dryRun did NOT mutate the DB
    const stillToday = await apiRequest(`/api/tasks/${idleLowTaskId}`, { token });
    expect(
      formatLocalDate(new Date(stillToday.body.data.dueDate), "UTC"),
    ).toBe(todayKey);

    // Commit deferral (dryRun: false)
    const commitRes = await apiRequest("/api/capacity/auto-defer", {
      method: "POST",
      token,
      body: { dryRun: false },
    });
    expect(commitRes.status).toBe(200);
    expect(commitRes.body.data.committed).toBe(true);
    expect(commitRes.body.data.deferredCount).toBe(1);
    expect(commitRes.body.data.deferredTasks[0].taskId).toBe(idleLowTaskId);
    expect(commitRes.body.data.updatedCapacity.isOvercommitted).toBe(false);
    expect(commitRes.body.data.updatedCapacity.plannedTaskMinutes).toBe(100);

    // Verify DB state: idleLowTask moved to tomorrow; highTask and activeLowTask untouched
    const movedTask = await apiRequest(`/api/tasks/${idleLowTaskId}`, { token });
    expect(
      formatLocalDate(new Date(movedTask.body.data.dueDate), "UTC"),
    ).toBe(commitRes.body.data.targetDate);

    const untouchedHigh = await apiRequest(`/api/tasks/${highTaskId}`, { token });
    expect(
      formatLocalDate(new Date(untouchedHigh.body.data.dueDate), "UTC"),
    ).toBe(todayKey);

    const untouchedActive = await apiRequest(`/api/tasks/${activeLowTaskId}`, {
      token,
    });
    expect(
      formatLocalDate(new Date(untouchedActive.body.data.dueDate), "UTC"),
    ).toBe(todayKey);
  });

  it("updates dailyFocusBudgetMinutes via PATCH/PUT /api/users/me and rejects out-of-range values", async () => {
    const { token } = await registerTestUser("budget-settings");

    // Default returned by GET /api/users/me
    const initialMe = await apiRequest("/api/users/me", { token });
    expect(initialMe.status).toBe(200);
    expect(initialMe.body.data.dailyFocusBudgetMinutes).toBe(240);

    // Valid PATCH update
    const patchRes = await apiRequest("/api/users/me", {
      method: "PATCH",
      token,
      body: { dailyFocusBudgetMinutes: 300 },
    });
    expect(patchRes.status).toBe(200);
    expect(patchRes.body.data.dailyFocusBudgetMinutes).toBe(300);

    // Valid PUT update
    const putRes = await apiRequest("/api/users/me", {
      method: "PUT",
      token,
      body: { dailyFocusBudgetMinutes: 180 },
    });
    expect(putRes.status).toBe(200);
    expect(putRes.body.data.dailyFocusBudgetMinutes).toBe(180);

    // Reject below minimum (< 30)
    const tooLow = await apiRequest("/api/users/me", {
      method: "PATCH",
      token,
      body: { dailyFocusBudgetMinutes: 25 },
    });
    expect(tooLow.status).toBe(400);
    expect(tooLow.body.code).toBe("VALIDATION_ERROR");

    // Reject above maximum (> 720)
    const tooHigh = await apiRequest("/api/users/me", {
      method: "PATCH",
      token,
      body: { dailyFocusBudgetMinutes: 721 },
    });
    expect(tooHigh.status).toBe(400);
    expect(tooHigh.body.code).toBe("VALIDATION_ERROR");

    // Verify persisted value remained 180
    const finalMe = await apiRequest("/api/users/me", { token });
    expect(finalMe.body.data.dailyFocusBudgetMinutes).toBe(180);
  });

  it("deterministically calibrates Gemini decomposer subtasks without relying on LLM arithmetic", async () => {
    const backendCatId = "11111111-1111-4111-8111-111111111111";
    const coldCatId = "22222222-2222-4222-8222-222222222222";

    const calibratedProfile: VelocityProfileDTO = {
      global: {
        categoryId: null,
        categoryName: "Global Baseline",
        multiplier: 1.2,
        sampleCount: 6,
        confidence: "MEDIUM",
        avgEstimatedPomodoros: 2,
        avgActualPomodoros: 2.4,
      },
      byCategory: [
        {
          categoryId: backendCatId,
          categoryName: "Backend",
          multiplier: 1.45,
          sampleCount: 4,
          confidence: "MEDIUM",
          avgEstimatedPomodoros: 2,
          avgActualPomodoros: 2.9,
        },
        {
          categoryId: coldCatId,
          categoryName: "Docs",
          multiplier: 2.0,
          sampleCount: 1, // Below 2-sample guard -> falls back to global
          confidence: "LOW",
          avgEstimatedPomodoros: 1,
          avgActualPomodoros: 2,
        },
      ],
      chronotype: [],
      peakHours: [9, 10],
      updatedAt: new Date().toISOString(),
    };

    const result = applyVelocityCalibrationToSubtasks(
      [
        {
          title: "Build webhook worker",
          description: "Implement durable retry worker",
          estimatedPomodoros: 2,
          priority: "high",
          suggestedCategoryId: backendCatId,
          suggestedDueDate: "2026-12-01",
        },
        {
          title: "Write API docs",
          description: "Document new calibration routes",
          estimatedPomodoros: 2,
          priority: "low",
          suggestedCategoryId: coldCatId,
          suggestedDueDate: "2026-12-02",
        },
      ],
      calibratedProfile,
    );

    // Subtask 1 uses Backend category multiplier 1.45x (2 * 1.45 = 2.9 -> budget 3 Pomodoros)
    expect(result[0]?.estimatedPomodoros).toBe(2);
    expect(result[0]?.appliedMultiplier).toBe(1.45);
    expect(result[0]?.calibratedPomodoros).toBe(2.9);
    expect(result[0]?.calibrationNote).toBe(
      "Your #backend tasks average 1.45x estimates -> budget 3 Pomodoros",
    );

    // Subtask 2 falls back to global multiplier 1.20x because Docs only has 1 sample
    expect(result[1]?.estimatedPomodoros).toBe(2);
    expect(result[1]?.appliedMultiplier).toBe(1.2);
    expect(result[1]?.calibratedPomodoros).toBe(2.4);
    expect(result[1]?.calibrationNote).toBe(
      "Your focus history averages 1.20x estimates -> budget 2 Pomodoros",
    );

    // Cold-start profile keeps raw estimate and returns null calibrationNote
    const coldProfile: VelocityProfileDTO = {
      ...calibratedProfile,
      global: {
        ...calibratedProfile.global,
        multiplier: 1.8,
        sampleCount: 1,
        confidence: "LOW",
      },
      byCategory: [],
    };
    const coldResult = applyVelocityCalibrationToSubtasks(
      [
        {
          title: "Initial setup",
          description: "Bootstrap project",
          estimatedPomodoros: 3,
          priority: "medium",
          suggestedCategoryId: null,
          suggestedDueDate: "2026-12-01",
        },
      ],
      coldProfile,
    );
    expect(coldResult[0]?.calibratedPomodoros).toBe(3);
    expect(coldResult[0]?.appliedMultiplier).toBe(1.0);
    expect(coldResult[0]?.calibrationNote).toBeNull();
  });

  it("serves GET /api/calibration/profile, POST /api/calibration/recompute, and velocitySummary in /api/ai/decompose-task", async () => {
    const { token } = await registerTestUser("cal-endpoints");

    const profileRes = await apiRequest("/api/calibration/profile", { token });
    expect(profileRes.status).toBe(200);
    expect(profileRes.body.data.global.confidence).toBe("COLD_START");
    expect(profileRes.body.data.chronotype).toHaveLength(24);

    const recomputeRes = await apiRequest("/api/calibration/recompute", {
      method: "POST",
      token,
    });
    expect(recomputeRes.status).toBe(200);
    expect(recomputeRes.body.data.global.multiplier).toBe(1);

    let capturedPrompt = "";
    setAiDecomposeGeneratorForTest(async (params) => {
      capturedPrompt = params.userPrompt;
      return JSON.stringify({
        strategySummary: "Plan, implement, and verify step by step.",
        subtasks: [
          {
            title: "Design schema",
            description: "Define tables",
            estimatedPomodoros: 2,
            priority: "high",
            suggestedCategoryId: null,
            suggestedDueDate: "2026-12-01",
          },
          {
            title: "Build routes",
            description: "Wire Express handlers",
            estimatedPomodoros: 3,
            priority: "medium",
            suggestedCategoryId: null,
            suggestedDueDate: "2026-12-02",
          },
          {
            title: "Add tests",
            description: "Cover happy and edge paths",
            estimatedPomodoros: 1,
            priority: "low",
            suggestedCategoryId: null,
            suggestedDueDate: "2026-12-03",
          },
        ],
      });
    });

    const aiRes = await apiRequest("/api/ai/decompose-task", {
      method: "POST",
      token,
      body: { goal: "Ship capacity calibration endpoints", autoCreate: true },
    });
    expect(aiRes.status).toBe(201);
    expect(capturedPrompt).toContain("personal focus calibration telemetry");
    expect(aiRes.body.data.velocitySummary).toMatchObject({
      globalMultiplier: 1,
      globalConfidence: "COLD_START",
      calibratedSubtaskCount: 0,
    });
    expect(aiRes.body.data.subtasks[0]).toMatchObject({
      estimatedPomodoros: 2,
      calibratedPomodoros: 2,
      appliedMultiplier: 1,
      calibrationNote: null,
    });
    expect(aiRes.body.data.createdTasks[0].estimatedPomodoros).toBe(2);
  });
});
