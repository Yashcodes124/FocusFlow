process.env.NODE_ENV = "test";

import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import app from "../app.js";
import { deleteUserById } from "../repositories/user.repository.js";
import {
  AI_ASSISTANT_MODEL,
  setAssistantRunnerForTest,
  type AssistantModelTurnParams,
} from "../services/assistant.service.js";
import { pool } from "../../../src/db/index.js";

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
  setAssistantRunnerForTest(null);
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

test("POST /api/ai/assistant tool execution loop with PostgreSQL services", async () => {
  const suffix = `${Date.now()}-${Math.floor(Math.random() * 10000)}`;
  const email = `assistant-test-${suffix}@example.com`;
  const password = "StrongPassword123";

  // 1. Unauthenticated request rejected with 401
  const unauthRes = await apiRequest("/api/ai/assistant", {
    method: "POST",
    body: { message: "List my tasks" },
  });
  assert.equal(unauthRes.status, 401);

  // 2. Register test user
  const reg = await apiRequest("/api/users/register", {
    method: "POST",
    body: { name: "Elena Brooks", email, password },
  });
  assert.equal(reg.status, 201);
  const user = reg.body.user as { id: string };
  const token = reg.body.token as string;
  createdUserIds.push(user.id);

  // 3. Empty message rejected with 400 validation error
  const badRes = await apiRequest("/api/ai/assistant", {
    method: "POST",
    token,
    body: { message: "   " },
  });
  assert.equal(badRes.status, 400);
  assert.equal(badRes.body.code, "VALIDATION_ERROR");

  // 4. Task creation tool-calling loop verifies gemini-3.8-flash, functionCall -> DB -> functionResponse -> reply
  const capturedTurns: AssistantModelTurnParams[] = [];
  let turnIndex = 0;
  setAssistantRunnerForTest(async (params) => {
    capturedTurns.push({
      ...params,
      contents: structuredClone(params.contents),
    });
    turnIndex += 1;

    if (turnIndex === 1) {
      return {
        functionCalls: [
          {
            id: "call-create-task-1",
            name: "create_task",
            args: {
              title: "Prepare Q4 board slides",
              priority: "HIGH",
              dueDate: "2026-12-02",
              estimatedMinutes: 45,
            },
          },
        ],
      };
    }

    return {
      text: 'Added "Prepare Q4 board slides" as a high-priority task due Dec 2.',
    };
  });

  const taskRes = await apiRequest("/api/ai/assistant", {
    method: "POST",
    token,
    body: {
      message: "Add a high priority task Prepare Q4 board slides due Dec 2",
      timezone: "UTC",
      currentRoute: "/tasks",
    },
  });
  assert.equal(taskRes.status, 200);
  const taskPayload = taskRes.body.data as {
    reply: string;
    model: string;
    mutatedEntities: string[];
    actions: Array<{ tool: string; status: string; mutated: boolean }>;
  };

  assert.equal(taskPayload.model, AI_ASSISTANT_MODEL);
  assert.equal(taskPayload.model, "gemini-3.8-flash");
  assert.equal(capturedTurns.length, 2);
  assert.equal(capturedTurns[0]!.model, "gemini-3.8-flash");
  assert.ok(capturedTurns[0]!.functionDeclarations.length >= 15);
  // Second turn must include functionResponse matching call.id and real DB result
  const lastContent =
    capturedTurns[1]!.contents[capturedTurns[1]!.contents.length - 1];
  const fnResp = lastContent?.parts?.[0]?.functionResponse;
  assert.equal(fnResp?.id, "call-create-task-1");
  assert.equal(fnResp?.name, "create_task");
  const createdTaskFromFnResp = (
    fnResp?.response as { result?: { id?: string; title?: string } }
  )?.result;
  assert.ok(createdTaskFromFnResp?.id);
  assert.equal(createdTaskFromFnResp?.title, "Prepare Q4 board slides");

  assert.deepEqual(taskPayload.mutatedEntities, ["tasks"]);
  assert.equal(taskPayload.actions.length, 1);
  assert.equal(taskPayload.actions[0]!.tool, "create_task");
  assert.equal(taskPayload.actions[0]!.status, "ok");

  // Confirm task persisted via existing GET /api/tasks endpoint
  const listTasksRes = await apiRequest("/api/tasks", { token });
  assert.equal(listTasksRes.status, 200);
  const persistedTasks = listTasksRes.body.data as Array<{
    id: string;
    title: string;
    priority: string;
  }>;
  assert.equal(persistedTasks.length, 1);
  assert.equal(persistedTasks[0]!.title, "Prepare Q4 board slides");
  assert.equal(persistedTasks[0]!.priority, "HIGH");
  const createdTaskId = persistedTasks[0]!.id;

  // 5. Multi-turn habit create + check-in + note create + focus session start/complete
  let multiTurnStep = 0;
  let createdHabitId = "";
  setAssistantRunnerForTest(async (params) => {
    multiTurnStep += 1;
    if (multiTurnStep === 1) {
      return {
        functionCalls: [
          {
            id: "call-habit-1",
            name: "create_habit",
            args: { name: "Morning stretch", frequency: "DAILY" },
          },
          {
            id: "call-note-1",
            name: "create_note",
            args: {
              title: "Weekly retro",
              content: "- [ ] Follow up with design team",
            },
          },
          {
            id: "call-toggle-1",
            name: "toggle_task_complete",
            args: { taskId: createdTaskId },
          },
        ],
      };
    }

    if (multiTurnStep === 2) {
      // Grab the newly created habit ID from the previous functionResponse
      const lastParts =
        params.contents[params.contents.length - 1]?.parts ?? [];
      const habitResp = lastParts.find(
        (p) => p.functionResponse?.name === "create_habit",
      )?.functionResponse?.response as { result?: { id?: string } } | undefined;
      createdHabitId = habitResp?.result?.id ?? "";
      assert.ok(createdHabitId);

      return {
        functionCalls: [
          {
            id: "call-checkin-1",
            name: "check_in_habit",
            args: { habitId: createdHabitId, completed: true },
          },
          {
            id: "call-focus-start",
            name: "start_focus_session",
            args: { mode: "focus", plannedMinutes: 25 },
          },
        ],
      };
    }

    if (multiTurnStep === 3) {
      return {
        functionCalls: [
          {
            id: "call-focus-complete",
            name: "control_focus_session",
            args: { action: "complete", note: "Wrapped up cleanly" },
          },
        ],
      };
    }

    return {
      text: "Completed your task, created and checked in Morning stretch, saved your Weekly retro note, and finished your focus session.",
    };
  });

  const multiRes = await apiRequest("/api/ai/assistant", {
    method: "POST",
    token,
    body: { message: "Run my morning setup" },
  });
  assert.equal(multiRes.status, 200);
  const multiPayload = multiRes.body.data as {
    reply: string;
    mutatedEntities: string[];
    actions: Array<{ tool: string; status: string }>;
  };
  assert.equal(multiPayload.actions.length, 6);
  assert.ok(multiPayload.actions.every((a) => a.status === "ok"));
  assert.ok(multiPayload.mutatedEntities.includes("tasks"));
  assert.ok(multiPayload.mutatedEntities.includes("habits"));
  assert.ok(multiPayload.mutatedEntities.includes("notes"));
  assert.ok(multiPayload.mutatedEntities.includes("focus"));

  // Verify database state via existing API routes
  const habitsAfter = await apiRequest("/api/habits", { token });
  const habitRows = habitsAfter.body.data as Array<{
    name: string;
    completedToday: boolean;
  }>;
  assert.equal(habitRows.length, 1);
  assert.equal(habitRows[0]!.name, "Morning stretch");
  assert.equal(habitRows[0]!.completedToday, true);

  const notesAfter = await apiRequest("/api/notes", { token });
  assert.equal((notesAfter.body.data as unknown[]).length, 1);

  const tasksAfter = await apiRequest("/api/tasks", { token });
  const updatedTask = (
    tasksAfter.body.data as Array<{ status: string }>
  )[0]!;
  assert.equal(updatedTask.status, "COMPLETED");

  // 6. Unknown tool & invalid UUID handled gracefully inside functionResponse
  let errStep = 0;
  setAssistantRunnerForTest(async (params) => {
    errStep += 1;
    if (errStep === 1) {
      return {
        functionCalls: [
          {
            id: "call-bad-id",
            name: "delete_task",
            args: { taskId: "not-a-uuid" },
          },
        ],
      };
    }
    const resp = params.contents[params.contents.length - 1]?.parts?.[0]
      ?.functionResponse?.response as { error?: string } | undefined;
    assert.ok(resp?.error);
    return {
      text: "I could not find that task to delete.",
    };
  });

  const invalidToolRes = await apiRequest("/api/ai/assistant", {
    method: "POST",
    token,
    body: { message: "Delete unknown task" },
  });
  assert.equal(invalidToolRes.status, 200);
  const invalidPayload = invalidToolRes.body.data as {
    mutatedEntities: string[];
    actions: Array<{ status: string }>;
  };
  assert.deepEqual(invalidPayload.mutatedEntities, []);
  assert.equal(invalidPayload.actions[0]!.status, "error");

  // 7. Upstream 429 rate-limit propagates as HTTP 429
  setAssistantRunnerForTest(async () => {
    const err = new Error("429 RESOURCE_EXHAUSTED");
    (err as { status?: number }).status = 429;
    throw err;
  });
  const rateRes = await apiRequest("/api/ai/assistant", {
    method: "POST",
    token,
    body: { message: "Check my tasks" },
  });
  assert.equal(rateRes.status, 429);
  assert.equal(rateRes.body.code, "AI_RATE_LIMITED");
});
