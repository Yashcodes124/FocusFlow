import test from "node:test";
import assert from "node:assert/strict";
import { Type } from "@google/genai";
import {
  assistantRequestSchema,
  buildAssistantSystemInstruction,
  buildFallbackAssistantReply,
  extractMutatedEntities,
  normalizeAssistantHistory,
} from "../validators/assistant.validator.js";
import {
  ASSISTANT_TOOL_REGISTRY,
  getAssistantFunctionDeclarations,
} from "../services/assistantTools.js";
import { AI_ASSISTANT_MODEL } from "../services/assistant.service.js";

test("assistant model is strictly pinned to gemini-3.8-flash", () => {
  assert.equal(AI_ASSISTANT_MODEL, "gemini-3.8-flash");
});

test("getAssistantFunctionDeclarations dynamically maps all existing domain CRUD tools", () => {
  const declarations = getAssistantFunctionDeclarations();
  assert.equal(declarations.length, ASSISTANT_TOOL_REGISTRY.length);

  const names = new Set(declarations.map((d) => d.name));
  for (const expected of [
    "get_workspace_summary",
    "list_tasks",
    "create_task",
    "update_task",
    "toggle_task_complete",
    "delete_task",
    "list_habits",
    "create_habit",
    "update_habit",
    "check_in_habit",
    "delete_habit",
    "list_notes",
    "create_note",
    "update_note",
    "delete_note",
    "extract_tasks_from_note",
    "list_categories_and_tags",
    "create_category",
    "create_tag",
    "get_active_focus_session",
    "start_focus_session",
    "control_focus_session",
  ]) {
    assert.ok(names.has(expected), `Expected declaration "${expected}"`);
  }

  for (const decl of declarations) {
    assert.ok(decl.name && decl.name.length > 0);
    assert.ok(decl.description && decl.description.length > 10);
    assert.equal(decl.parameters?.type, Type.OBJECT);
  }
});

test("assistantRequestSchema validates and normalizes payloads", () => {
  assert.throws(() => assistantRequestSchema.parse({ message: "   " }));

  const parsed = assistantRequestSchema.parse({
    message: "  Create a task to file taxes tomorrow  ",
    timezone: "America/Los_Angeles",
    currentRoute: "/tasks",
    history: [
      { role: "user", text: "Hi" },
      { role: "assistant", text: "How can I help?" },
    ],
  });

  assert.equal(parsed.message, "Create a task to file taxes tomorrow");
  assert.equal(parsed.timezone, "America/Los_Angeles");
  assert.equal(parsed.history.length, 2);
});

test("normalizeAssistantHistory trims, filters empties, and caps length", () => {
  const many = Array.from({ length: 16 }, (_, idx) => ({
    role: idx % 2 === 0 ? ("user" as const) : ("assistant" as const),
    text: `  turn ${idx}  `,
  }));
  const normalized = normalizeAssistantHistory(many);
  assert.equal(normalized.length, 12);
  assert.equal(normalized[0]!.text, "turn 4");
  assert.equal(normalized[11]!.text, "turn 15");
});

test("extractMutatedEntities deduplicates successful mutations only", () => {
  const entities = extractMutatedEntities([
    {
      tool: "list_tasks",
      entity: "tasks",
      mutated: false,
      status: "ok",
      summary: "Found 2 tasks.",
    },
    {
      tool: "create_task",
      entity: "tasks",
      mutated: true,
      status: "ok",
      summary: 'Created task "Ship v2".',
    },
    {
      tool: "update_task",
      entity: "tasks",
      mutated: true,
      status: "ok",
      summary: 'Updated task "Ship v2".',
    },
    {
      tool: "delete_habit",
      entity: "habits",
      mutated: true,
      status: "error",
      summary: "Habit not found",
    },
    {
      tool: "create_note",
      entity: "notes",
      mutated: true,
      status: "ok",
      summary: 'Created note "Standup".',
    },
  ]);

  assert.deepEqual(entities, ["tasks", "notes"]);
});

test("buildFallbackAssistantReply and buildAssistantSystemInstruction produce concise output", () => {
  const fallback = buildFallbackAssistantReply([
    {
      tool: "create_task",
      entity: "tasks",
      mutated: true,
      status: "ok",
      summary: 'Created task "Book flights".',
    },
  ]);
  assert.equal(fallback, 'Created task "Book flights".');

  const instruction = buildAssistantSystemInstruction({
    todayIsoDate: "2026-11-30",
    nowIso: "2026-11-30T09:00:00.000Z",
    timezone: "UTC",
    currentRoute: "/tasks",
  });
  assert.ok(instruction.includes("2026-11-30"));
  assert.ok(instruction.includes("/tasks"));
});
