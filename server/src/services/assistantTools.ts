import { Type, type FunctionDeclaration } from "@google/genai";
import { z } from "zod";
import type { AssistantEntityType } from "../../../shared/types/assistant.js";
import { getTodayCapacity } from "./capacity/capacityService.js";
import { getDashboardSummaryService } from "./dashboard.service.js";
import {
  abandonServerFocusSessionService,
  ActiveFocusSessionConflictError,
  completeServerFocusSessionService,
  getActiveFocusSessionService,
  pauseServerFocusSessionService,
  resumeServerFocusSessionService,
  startServerFocusSessionService,
} from "./focus.service.js";
import {
  checkInHabitService,
  createHabitService,
  deleteHabitService,
  listHabitsService,
  updateHabitService,
} from "./habit.service.js";
import {
  createNoteService,
  deleteNoteService,
  extractTasksFromNoteService,
  listNotesService,
  updateNoteService,
} from "./note.service.js";
import {
  createTaskService,
  deleteTaskService,
  listTasksService,
  toggleTaskCompleteService,
  updateTaskService,
} from "./task.service.js";
import {
  createCategoryService,
  createTagService,
  listCategoriesService,
  listTagsService,
} from "./taxonomy.service.js";
import {
  focusModeSchema,
  interruptionSourceSchema,
  uuidParamSchema,
} from "../validators/focus.validator.js";
import {
  checkInHabitSchema,
  createHabitSchema,
  updateHabitSchema,
} from "../validators/habit.validator.js";
import {
  createNoteSchema,
  updateNoteSchema,
} from "../validators/note.validator.js";
import {
  createTaskSchema,
  listTasksQuerySchema,
  updateTaskSchema,
} from "../validators/task.validator.js";
import {
  createCategorySchema,
  createTagSchema,
} from "../validators/taxonomy.validator.js";

export interface AssistantToolContext {
  userId: string;
  timezone: string;
}

export interface AssistantToolExecutionResult {
  ok: boolean;
  entity: AssistantEntityType;
  mutated: boolean;
  summary: string;
  data?: unknown;
  error?: string;
}

export interface AssistantToolDefinition {
  name: string;
  entity: AssistantEntityType;
  mutates: boolean;
  declaration: FunctionDeclaration;
  execute: (
    rawArgs: Record<string, unknown>,
    ctx: AssistantToolContext,
  ) => Promise<{ data: unknown; summary: string }>;
}

const controlFocusActionSchema = z.object({
  action: z.enum(["pause", "resume", "complete", "abandon"]),
  sessionId: uuidParamSchema.optional(),
  interruptionSource: interruptionSourceSchema.optional(),
  note: z.string().trim().max(500).optional(),
  stoppedAt: z.string().trim().max(500).optional(),
  nextMicroStep: z.string().trim().max(500).optional(),
});

const startFocusArgsSchema = z.object({
  taskId: uuidParamSchema.optional().nullable(),
  mode: focusModeSchema.optional().default("focus"),
  plannedMinutes: z.coerce.number().int().min(1).max(180).optional().default(25),
  notes: z.string().trim().max(500).optional().nullable(),
});

function formatIsoOrNull(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString();
  return value;
}

function formatZodOrAppError(error: unknown): string {
  if (error instanceof z.ZodError) {
    const first = error.issues[0];
    return first?.message || "Invalid tool arguments";
  }
  if (error instanceof ActiveFocusSessionConflictError) {
    return `${error.message} (active session id: ${error.activeSession.id}, state: ${error.activeSession.state})`;
  }
  if (error instanceof Error && error.message) {
    return error.message;
  }
  return "Action failed";
}

function serializeTaskSummary(t: {
  id: string;
  title: string;
  description: string | null;
  status: string;
  priority: string;
  dueDate: Date | string | null;
  estimatedMinutes: number | null;
  estimatedPomodoros: number | null;
  isImportant: boolean;
  category?: { id: string; name: string } | null;
  tags?: Array<{ id: string; name: string }>;
}) {
  return {
    id: t.id,
    title: t.title,
    description: t.description,
    status: t.status,
    priority: t.priority,
    dueDate: formatIsoOrNull(t.dueDate),
    estimatedMinutes: t.estimatedMinutes,
    estimatedPomodoros: t.estimatedPomodoros,
    isImportant: t.isImportant,
    category: t.category ? { id: t.category.id, name: t.category.name } : null,
    tags: t.tags?.map((tag) => ({ id: tag.id, name: tag.name })) ?? [],
  };
}

/**
 * Dynamic tool registry mapping Gemini JSON functionDeclarations 1:1
 * onto FocusFlow's existing CRUD services and domain entities.
 */
export const ASSISTANT_TOOL_REGISTRY: readonly AssistantToolDefinition[] = [
  // --- Workspace Overview & Capacity ---
  {
    name: "get_workspace_summary",
    entity: "dashboard",
    mutates: false,
    declaration: {
      name: "get_workspace_summary",
      description:
        "Fetch today's FocusFlow dashboard overview including open/overdue/due-today tasks, habit completion progress, focus minutes, and daily capacity utilization.",
      parameters: {
        type: Type.OBJECT,
        properties: {
          includeLists: {
            type: Type.BOOLEAN,
            description:
              "When true (default), includes today's tasks, overdue tasks, and habits in the response.",
          },
        },
      },
    },
    execute: async (rawArgs, ctx) => {
      const includeLists = rawArgs.includeLists !== false;
      const [summary, capacity] = await Promise.all([
        getDashboardSummaryService(ctx.userId, ctx.timezone),
        getTodayCapacity(ctx.userId),
      ]);

      return {
        summary: "Checked workspace summary and daily capacity.",
        data: {
          dateKey: summary.dateKey,
          overview: summary.overview,
          capacity: {
            dailyBudgetMinutes: capacity.dailyBudgetMinutes,
            availableForTasksMinutes: capacity.availableForTasksMinutes,
            plannedTaskMinutes: capacity.plannedTaskMinutes,
            remainingMinutes: capacity.remainingMinutes,
            utilizationPct: capacity.utilizationPct,
            isOvercommitted: capacity.isOvercommitted,
            overcommitMinutes: capacity.overcommitMinutes,
          },
          ...(includeLists
            ? {
                todayTasks: summary.todayTasks.slice(0, 15).map(serializeTaskSummary),
                overdueTasks: summary.overdueTasks
                  .slice(0, 10)
                  .map(serializeTaskSummary),
                habits: summary.habits.slice(0, 15).map((h) => ({
                  id: h.id,
                  name: h.name,
                  frequency: h.frequency,
                  completedToday: h.completedToday,
                  currentStreak: h.currentStreak,
                })),
              }
            : {}),
        },
      };
    },
  },

  // --- Tasks CRUD ---
  {
    name: "list_tasks",
    entity: "tasks",
    mutates: false,
    declaration: {
      name: "list_tasks",
      description:
        "List or search the user's FocusFlow tasks with optional filters for status, priority, due date bucket, category, or search text.",
      parameters: {
        type: Type.OBJECT,
        properties: {
          status: {
            type: Type.STRING,
            enum: ["TODO", "IN_PROGRESS", "COMPLETED"],
            description: "Filter by task status.",
          },
          priority: {
            type: Type.STRING,
            enum: ["LOW", "MEDIUM", "HIGH"],
            description: "Filter by task priority.",
          },
          dueFilter: {
            type: Type.STRING,
            enum: ["all", "today", "overdue", "upcoming", "no_date"],
            description: "Filter by due date bucket.",
          },
          search: {
            type: Type.STRING,
            description: "Search substring matched against task titles and descriptions.",
          },
          categoryId: {
            type: Type.STRING,
            description: "Filter by category UUID.",
          },
          limit: {
            type: Type.INTEGER,
            description: "Maximum number of tasks to return (1 to 50, default 20).",
          },
        },
      },
    },
    execute: async (rawArgs, ctx) => {
      const parsed = listTasksQuerySchema.parse({
        status: rawArgs.status,
        priority: rawArgs.priority,
        dueFilter: rawArgs.dueFilter ?? "all",
        search: rawArgs.search,
        categoryId: rawArgs.categoryId,
        limit:
          typeof rawArgs.limit === "number"
            ? Math.min(50, Math.max(1, Math.round(rawArgs.limit)))
            : 20,
        sortBy: rawArgs.dueFilter && rawArgs.dueFilter !== "all" ? "dueDate" : "createdAt",
        sortOrder: rawArgs.dueFilter && rawArgs.dueFilter !== "all" ? "asc" : "desc",
      });

      const result = await listTasksService(ctx.userId, parsed);
      return {
        summary: `Found ${result.items.length} task${result.items.length === 1 ? "" : "s"}.`,
        data: {
          total: result.pagination.total,
          tasks: result.items.map(serializeTaskSummary),
        },
      };
    },
  },

  {
    name: "create_task",
    entity: "tasks",
    mutates: true,
    declaration: {
      name: "create_task",
      description: "Create a new task in FocusFlow.",
      parameters: {
        type: Type.OBJECT,
        properties: {
          title: {
            type: Type.STRING,
            description: "Concise actionable task title (max 140 characters).",
          },
          description: {
            type: Type.STRING,
            description: "Optional detailed notes or acceptance criteria.",
          },
          priority: {
            type: Type.STRING,
            enum: ["LOW", "MEDIUM", "HIGH"],
            description: "Priority level (default MEDIUM).",
          },
          status: {
            type: Type.STRING,
            enum: ["TODO", "IN_PROGRESS", "COMPLETED"],
            description: "Initial status (default TODO).",
          },
          dueDate: {
            type: Type.STRING,
            description: "Optional due date as YYYY-MM-DD or ISO-8601 datetime with timezone offset.",
          },
          estimatedMinutes: {
            type: Type.INTEGER,
            description: "Estimated duration in minutes (1 to 1440).",
          },
          estimatedPomodoros: {
            type: Type.INTEGER,
            description: "Estimated 25-minute Pomodoro sessions (1 to 20).",
          },
          categoryId: {
            type: Type.STRING,
            description: "Optional existing category UUID.",
          },
          isImportant: {
            type: Type.BOOLEAN,
            description: "Whether to star/mark this task as important.",
          },
        },
        required: ["title"],
      },
    },
    execute: async (rawArgs, ctx) => {
      const payload = createTaskSchema.parse({
        title: rawArgs.title,
        description: rawArgs.description ?? null,
        priority: rawArgs.priority ?? "MEDIUM",
        status: rawArgs.status ?? "TODO",
        dueDate: rawArgs.dueDate ?? undefined,
        estimatedMinutes:
          rawArgs.estimatedMinutes !== undefined
            ? Number(rawArgs.estimatedMinutes)
            : undefined,
        estimatedPomodoros:
          rawArgs.estimatedPomodoros !== undefined
            ? Number(rawArgs.estimatedPomodoros)
            : undefined,
        categoryId: rawArgs.categoryId ?? null,
        isImportant:
          rawArgs.isImportant !== undefined
            ? Boolean(rawArgs.isImportant)
            : String(rawArgs.priority ?? "").toUpperCase() === "HIGH",
      });

      const created = await createTaskService(payload, ctx.userId);
      return {
        summary: `Created task "${created.title}".`,
        data: serializeTaskSummary(created),
      };
    },
  },

  {
    name: "update_task",
    entity: "tasks",
    mutates: true,
    declaration: {
      name: "update_task",
      description:
        "Update fields on an existing FocusFlow task by its UUID (title, description, status, priority, dueDate, estimatedMinutes, estimatedPomodoros, categoryId, or isImportant).",
      parameters: {
        type: Type.OBJECT,
        properties: {
          taskId: {
            type: Type.STRING,
            description: "UUID of the existing task to update.",
          },
          title: { type: Type.STRING, description: "Updated task title." },
          description: {
            type: Type.STRING,
            description: "Updated task description.",
          },
          status: {
            type: Type.STRING,
            enum: ["TODO", "IN_PROGRESS", "COMPLETED"],
            description: "Updated task status.",
          },
          priority: {
            type: Type.STRING,
            enum: ["LOW", "MEDIUM", "HIGH"],
            description: "Updated task priority.",
          },
          dueDate: {
            type: Type.STRING,
            description:
              "Updated due date (YYYY-MM-DD or ISO datetime with offset), or empty string to clear.",
          },
          estimatedMinutes: {
            type: Type.INTEGER,
            description: "Updated estimated minutes (1 to 1440).",
          },
          estimatedPomodoros: {
            type: Type.INTEGER,
            description: "Updated estimated Pomodoros (1 to 20).",
          },
          categoryId: {
            type: Type.STRING,
            description: "Updated category UUID.",
          },
          isImportant: {
            type: Type.BOOLEAN,
            description: "Star or unstar task importance.",
          },
        },
        required: ["taskId"],
      },
    },
    execute: async (rawArgs, ctx) => {
      const taskId = uuidParamSchema.parse(rawArgs.taskId);
      const normalizedDueDate =
        rawArgs.dueDate === "" ? null : rawArgs.dueDate;
      const payload = updateTaskSchema.parse({
        ...(rawArgs.title !== undefined ? { title: rawArgs.title } : {}),
        ...(rawArgs.description !== undefined
          ? { description: rawArgs.description }
          : {}),
        ...(rawArgs.status !== undefined ? { status: rawArgs.status } : {}),
        ...(rawArgs.priority !== undefined ? { priority: rawArgs.priority } : {}),
        ...(normalizedDueDate !== undefined
          ? { dueDate: normalizedDueDate }
          : {}),
        ...(rawArgs.estimatedMinutes !== undefined
          ? { estimatedMinutes: Number(rawArgs.estimatedMinutes) }
          : {}),
        ...(rawArgs.estimatedPomodoros !== undefined
          ? { estimatedPomodoros: Number(rawArgs.estimatedPomodoros) }
          : {}),
        ...(rawArgs.categoryId !== undefined
          ? { categoryId: rawArgs.categoryId }
          : {}),
        ...(rawArgs.isImportant !== undefined
          ? { isImportant: Boolean(rawArgs.isImportant) }
          : {}),
      });

      const updated = await updateTaskService(taskId, ctx.userId, payload);
      return {
        summary: `Updated task "${updated.title}".`,
        data: serializeTaskSummary(updated),
      };
    },
  },

  {
    name: "toggle_task_complete",
    entity: "tasks",
    mutates: true,
    declaration: {
      name: "toggle_task_complete",
      description:
        "Toggle an existing task between COMPLETED and TODO by its UUID.",
      parameters: {
        type: Type.OBJECT,
        properties: {
          taskId: {
            type: Type.STRING,
            description: "UUID of the task to complete or reopen.",
          },
        },
        required: ["taskId"],
      },
    },
    execute: async (rawArgs, ctx) => {
      const taskId = uuidParamSchema.parse(rawArgs.taskId);
      const updated = await toggleTaskCompleteService(taskId, ctx.userId);
      const verb = updated.status === "COMPLETED" ? "Completed" : "Reopened";
      return {
        summary: `${verb} task "${updated.title}".`,
        data: serializeTaskSummary(updated),
      };
    },
  },

  {
    name: "delete_task",
    entity: "tasks",
    mutates: true,
    declaration: {
      name: "delete_task",
      description: "Permanently delete a FocusFlow task by its UUID.",
      parameters: {
        type: Type.OBJECT,
        properties: {
          taskId: {
            type: Type.STRING,
            description: "UUID of the task to delete.",
          },
        },
        required: ["taskId"],
      },
    },
    execute: async (rawArgs, ctx) => {
      const taskId = uuidParamSchema.parse(rawArgs.taskId);
      await deleteTaskService(taskId, ctx.userId);
      return {
        summary: "Deleted task.",
        data: { deleted: true, taskId },
      };
    },
  },

  // --- Habits CRUD & Check-in ---
  {
    name: "list_habits",
    entity: "habits",
    mutates: false,
    declaration: {
      name: "list_habits",
      description:
        "List all of the user's habits along with today's check-in status, streaks, and weekly progress.",
      parameters: {
        type: Type.OBJECT,
        properties: {
          onlyPendingToday: {
            type: Type.BOOLEAN,
            description:
              "When true, only return habits not yet completed today.",
          },
        },
      },
    },
    execute: async (rawArgs, ctx) => {
      const allHabits = await listHabitsService(ctx.userId, ctx.timezone);
      const filtered =
        rawArgs.onlyPendingToday === true
          ? allHabits.filter((h) => !h.completedToday)
          : allHabits;

      return {
        summary: `Found ${filtered.length} habit${filtered.length === 1 ? "" : "s"}.`,
        data: {
          count: filtered.length,
          habits: filtered.map((h) => ({
            id: h.id,
            name: h.name,
            description: h.description,
            frequency: h.frequency,
            target: h.target,
            estimatedMinutes: h.estimatedMinutes,
            completedToday: h.completedToday,
            currentStreak: h.currentStreak,
            bestStreak: h.bestStreak,
          })),
        },
      };
    },
  },

  {
    name: "create_habit",
    entity: "habits",
    mutates: true,
    declaration: {
      name: "create_habit",
      description: "Create a new recurring habit in FocusFlow.",
      parameters: {
        type: Type.OBJECT,
        properties: {
          name: {
            type: Type.STRING,
            description: "Habit name (max 100 characters).",
          },
          description: {
            type: Type.STRING,
            description: "Optional habit description or cue.",
          },
          frequency: {
            type: Type.STRING,
            enum: ["DAILY", "WEEKLY", "MONTHLY"],
            description: "Habit cadence (default DAILY).",
          },
          target: {
            type: Type.INTEGER,
            description: "Target completions per period (1 to 31, default 1).",
          },
          estimatedMinutes: {
            type: Type.INTEGER,
            description: "Estimated minutes per session (1 to 480, default 15).",
          },
        },
        required: ["name"],
      },
    },
    execute: async (rawArgs, ctx) => {
      const payload = createHabitSchema.parse({
        name: rawArgs.name,
        description: rawArgs.description ?? null,
        frequency: rawArgs.frequency ?? "DAILY",
        target: rawArgs.target !== undefined ? Number(rawArgs.target) : 1,
        estimatedMinutes:
          rawArgs.estimatedMinutes !== undefined
            ? Number(rawArgs.estimatedMinutes)
            : 15,
      });

      const created = await createHabitService(ctx.userId, payload, ctx.timezone);
      return {
        summary: `Created habit "${created.name}".`,
        data: {
          id: created.id,
          name: created.name,
          frequency: created.frequency,
          estimatedMinutes: created.estimatedMinutes,
          completedToday: created.completedToday,
          currentStreak: created.currentStreak,
        },
      };
    },
  },

  {
    name: "update_habit",
    entity: "habits",
    mutates: true,
    declaration: {
      name: "update_habit",
      description: "Update an existing habit by its UUID.",
      parameters: {
        type: Type.OBJECT,
        properties: {
          habitId: {
            type: Type.STRING,
            description: "UUID of the habit to update.",
          },
          name: { type: Type.STRING, description: "Updated habit name." },
          description: {
            type: Type.STRING,
            description: "Updated habit description.",
          },
          frequency: {
            type: Type.STRING,
            enum: ["DAILY", "WEEKLY", "MONTHLY"],
            description: "Updated habit cadence.",
          },
          target: {
            type: Type.INTEGER,
            description: "Updated target count.",
          },
          estimatedMinutes: {
            type: Type.INTEGER,
            description: "Updated duration in minutes.",
          },
        },
        required: ["habitId"],
      },
    },
    execute: async (rawArgs, ctx) => {
      const habitId = uuidParamSchema.parse(rawArgs.habitId);
      const payload = updateHabitSchema.parse({
        ...(rawArgs.name !== undefined ? { name: rawArgs.name } : {}),
        ...(rawArgs.description !== undefined
          ? { description: rawArgs.description }
          : {}),
        ...(rawArgs.frequency !== undefined
          ? { frequency: rawArgs.frequency }
          : {}),
        ...(rawArgs.target !== undefined ? { target: Number(rawArgs.target) } : {}),
        ...(rawArgs.estimatedMinutes !== undefined
          ? { estimatedMinutes: Number(rawArgs.estimatedMinutes) }
          : {}),
      });

      const updated = await updateHabitService(
        habitId,
        ctx.userId,
        payload,
        ctx.timezone,
      );
      return {
        summary: `Updated habit "${updated.name}".`,
        data: {
          id: updated.id,
          name: updated.name,
          frequency: updated.frequency,
          estimatedMinutes: updated.estimatedMinutes,
          completedToday: updated.completedToday,
          currentStreak: updated.currentStreak,
        },
      };
    },
  },

  {
    name: "check_in_habit",
    entity: "habits",
    mutates: true,
    declaration: {
      name: "check_in_habit",
      description:
        "Check in (or undo check-in for) an existing habit for today or a past date (YYYY-MM-DD).",
      parameters: {
        type: Type.OBJECT,
        properties: {
          habitId: {
            type: Type.STRING,
            description: "UUID of the habit to check in.",
          },
          date: {
            type: Type.STRING,
            description: "Optional date in YYYY-MM-DD format (defaults to today).",
          },
          completed: {
            type: Type.BOOLEAN,
            description:
              "Set true to mark complete, false to unmark, or omit to toggle.",
          },
        },
        required: ["habitId"],
      },
    },
    execute: async (rawArgs, ctx) => {
      const habitId = uuidParamSchema.parse(rawArgs.habitId);
      const payload = checkInHabitSchema.parse({
        date: rawArgs.date,
        completed: rawArgs.completed,
        timezone: ctx.timezone,
      });

      const updated = await checkInHabitService(habitId, ctx.userId, payload);
      return {
        summary: updated.completedToday
          ? `Checked in "${updated.name}" (${updated.currentStreak}-day streak).`
          : `Updated check-in for "${updated.name}".`,
        data: {
          id: updated.id,
          name: updated.name,
          completedToday: updated.completedToday,
          currentStreak: updated.currentStreak,
          bestStreak: updated.bestStreak,
        },
      };
    },
  },

  {
    name: "delete_habit",
    entity: "habits",
    mutates: true,
    declaration: {
      name: "delete_habit",
      description: "Delete a habit by its UUID.",
      parameters: {
        type: Type.OBJECT,
        properties: {
          habitId: {
            type: Type.STRING,
            description: "UUID of the habit to delete.",
          },
        },
        required: ["habitId"],
      },
    },
    execute: async (rawArgs, ctx) => {
      const habitId = uuidParamSchema.parse(rawArgs.habitId);
      await deleteHabitService(habitId, ctx.userId);
      return {
        summary: "Deleted habit.",
        data: { deleted: true, habitId },
      };
    },
  },

  // --- Notes CRUD & Extraction ---
  {
    name: "list_notes",
    entity: "notes",
    mutates: false,
    declaration: {
      name: "list_notes",
      description: "List or search the user's FocusFlow notes.",
      parameters: {
        type: Type.OBJECT,
        properties: {
          search: {
            type: Type.STRING,
            description: "Optional text search across note titles and content.",
          },
          categoryId: {
            type: Type.STRING,
            description: "Optional category UUID filter.",
          },
        },
      },
    },
    execute: async (rawArgs, ctx) => {
      const search =
        typeof rawArgs.search === "string" && rawArgs.search.trim().length > 0
          ? rawArgs.search.trim().slice(0, 120)
          : undefined;
      const categoryId =
        typeof rawArgs.categoryId === "string" && rawArgs.categoryId.trim().length > 0
          ? uuidParamSchema.parse(rawArgs.categoryId)
          : undefined;

      const notes = await listNotesService(ctx.userId, { search, categoryId });
      return {
        summary: `Found ${notes.length} note${notes.length === 1 ? "" : "s"}.`,
        data: {
          count: notes.length,
          notes: notes.slice(0, 20).map((n) => ({
            id: n.id,
            title: n.title,
            contentPreview: n.content.slice(0, 300),
            isPinned: n.isPinned,
            categoryId: n.categoryId,
            updatedAt: formatIsoOrNull(n.updatedAt),
          })),
        },
      };
    },
  },

  {
    name: "create_note",
    entity: "notes",
    mutates: true,
    declaration: {
      name: "create_note",
      description: "Create a new note in FocusFlow.",
      parameters: {
        type: Type.OBJECT,
        properties: {
          title: {
            type: Type.STRING,
            description: "Note title (max 140 characters).",
          },
          content: {
            type: Type.STRING,
            description: "Markdown or plain-text note body.",
          },
          categoryId: {
            type: Type.STRING,
            description: "Optional category UUID.",
          },
          isPinned: {
            type: Type.BOOLEAN,
            description: "Pin this note to the top.",
          },
        },
        required: ["title"],
      },
    },
    execute: async (rawArgs, ctx) => {
      const payload = createNoteSchema.parse({
        title: rawArgs.title,
        content: rawArgs.content ?? "",
        categoryId: rawArgs.categoryId ?? null,
        isPinned: Boolean(rawArgs.isPinned ?? false),
      });

      const created = await createNoteService(ctx.userId, payload);
      return {
        summary: `Created note "${created.title}".`,
        data: {
          id: created.id,
          title: created.title,
          isPinned: created.isPinned,
          categoryId: created.categoryId,
        },
      };
    },
  },

  {
    name: "update_note",
    entity: "notes",
    mutates: true,
    declaration: {
      name: "update_note",
      description:
        "Update an existing note's title, content, pin status, or category by its UUID.",
      parameters: {
        type: Type.OBJECT,
        properties: {
          noteId: {
            type: Type.STRING,
            description: "UUID of the note to update.",
          },
          title: { type: Type.STRING, description: "Updated note title." },
          content: { type: Type.STRING, description: "Updated note body." },
          isPinned: { type: Type.BOOLEAN, description: "Pin or unpin note." },
          categoryId: { type: Type.STRING, description: "Updated category UUID." },
        },
        required: ["noteId"],
      },
    },
    execute: async (rawArgs, ctx) => {
      const noteId = uuidParamSchema.parse(rawArgs.noteId);
      const payload = updateNoteSchema.parse({
        ...(rawArgs.title !== undefined ? { title: rawArgs.title } : {}),
        ...(rawArgs.content !== undefined ? { content: rawArgs.content } : {}),
        ...(rawArgs.isPinned !== undefined
          ? { isPinned: Boolean(rawArgs.isPinned) }
          : {}),
        ...(rawArgs.categoryId !== undefined
          ? { categoryId: rawArgs.categoryId }
          : {}),
      });

      const updated = await updateNoteService(noteId, ctx.userId, payload);
      return {
        summary: `Updated note "${updated.title}".`,
        data: {
          id: updated.id,
          title: updated.title,
          isPinned: updated.isPinned,
        },
      };
    },
  },

  {
    name: "delete_note",
    entity: "notes",
    mutates: true,
    declaration: {
      name: "delete_note",
      description: "Delete a FocusFlow note by its UUID.",
      parameters: {
        type: Type.OBJECT,
        properties: {
          noteId: {
            type: Type.STRING,
            description: "UUID of the note to delete.",
          },
        },
        required: ["noteId"],
      },
    },
    execute: async (rawArgs, ctx) => {
      const noteId = uuidParamSchema.parse(rawArgs.noteId);
      await deleteNoteService(noteId, ctx.userId);
      return {
        summary: "Deleted note.",
        data: { deleted: true, noteId },
      };
    },
  },

  {
    name: "extract_tasks_from_note",
    entity: "tasks",
    mutates: true,
    declaration: {
      name: "extract_tasks_from_note",
      description:
        "Extract checklist/TODO action items from an existing note into FocusFlow tasks.",
      parameters: {
        type: Type.OBJECT,
        properties: {
          noteId: {
            type: Type.STRING,
            description: "UUID of the note containing checklist or TODO items.",
          },
        },
        required: ["noteId"],
      },
    },
    execute: async (rawArgs, ctx) => {
      const noteId = uuidParamSchema.parse(rawArgs.noteId);
      const result = await extractTasksFromNoteService(noteId, ctx.userId, {});
      return {
        summary: `Extracted ${result.extractedCount} task${result.extractedCount === 1 ? "" : "s"} from note.`,
        data: {
          extractedCount: result.extractedCount,
          createdTasks: result.createdTasks.map(serializeTaskSummary),
        },
      };
    },
  },

  // --- Categories & Tags ---
  {
    name: "list_categories_and_tags",
    entity: "categories",
    mutates: false,
    declaration: {
      name: "list_categories_and_tags",
      description:
        "List all of the user's existing task/note categories and tags with their UUIDs.",
      parameters: {
        type: Type.OBJECT,
        properties: {},
      },
    },
    execute: async (_rawArgs, ctx) => {
      const [categories, tags] = await Promise.all([
        listCategoriesService(ctx.userId),
        listTagsService(ctx.userId),
      ]);
      return {
        summary: `Found ${categories.length} categories and ${tags.length} tags.`,
        data: {
          categories: categories.map((c) => ({
            id: c.id,
            name: c.name,
            color: c.color,
          })),
          tags: tags.map((t) => ({ id: t.id, name: t.name, color: t.color })),
        },
      };
    },
  },

  {
    name: "create_category",
    entity: "categories",
    mutates: true,
    declaration: {
      name: "create_category",
      description: "Create a new workspace category for organizing tasks and notes.",
      parameters: {
        type: Type.OBJECT,
        properties: {
          name: {
            type: Type.STRING,
            description: "Category name (max 50 characters).",
          },
          color: {
            type: Type.STRING,
            description: "Optional 6-digit hex color code (e.g. #0F766E).",
          },
        },
        required: ["name"],
      },
    },
    execute: async (rawArgs, ctx) => {
      const payload = createCategorySchema.parse({
        name: rawArgs.name,
        ...(rawArgs.color !== undefined ? { color: rawArgs.color } : {}),
      });
      const created = await createCategoryService(ctx.userId, payload);
      return {
        summary: `Created category "${created.name}".`,
        data: { id: created.id, name: created.name, color: created.color },
      };
    },
  },

  {
    name: "create_tag",
    entity: "tags",
    mutates: true,
    declaration: {
      name: "create_tag",
      description: "Create a new task tag in FocusFlow.",
      parameters: {
        type: Type.OBJECT,
        properties: {
          name: {
            type: Type.STRING,
            description: "Tag name (max 40 characters).",
          },
          color: {
            type: Type.STRING,
            description: "Optional 6-digit hex color code.",
          },
        },
        required: ["name"],
      },
    },
    execute: async (rawArgs, ctx) => {
      const payload = createTagSchema.parse({
        name: rawArgs.name,
        ...(rawArgs.color !== undefined ? { color: rawArgs.color } : {}),
      });
      const created = await createTagService(ctx.userId, payload);
      return {
        summary: `Created tag "#${created.name}".`,
        data: { id: created.id, name: created.name, color: created.color },
      };
    },
  },

  // --- Focus Sessions ---
  {
    name: "get_active_focus_session",
    entity: "focus",
    mutates: false,
    declaration: {
      name: "get_active_focus_session",
      description:
        "Check whether the user currently has a running or paused FocusFlow timer session.",
      parameters: {
        type: Type.OBJECT,
        properties: {},
      },
    },
    execute: async (_rawArgs, ctx) => {
      const session = await getActiveFocusSessionService(ctx.userId);
      return {
        summary: session
          ? `Active focus session is ${session.state.toLowerCase()}.`
          : "No active focus session.",
        data: { activeSession: session },
      };
    },
  },

  {
    name: "start_focus_session",
    entity: "focus",
    mutates: true,
    declaration: {
      name: "start_focus_session",
      description:
        "Start a server-authoritative FocusFlow focus or break timer session (broadcasting live to open clients).",
      parameters: {
        type: Type.OBJECT,
        properties: {
          mode: {
            type: Type.STRING,
            enum: ["focus", "short_break", "long_break"],
            description: "Session mode (default focus).",
          },
          plannedMinutes: {
            type: Type.INTEGER,
            description: "Planned duration in minutes (1 to 180, default 25).",
          },
          taskId: {
            type: Type.STRING,
            description: "Optional task UUID to link to this focus session.",
          },
          notes: {
            type: Type.STRING,
            description: "Optional session intention or note.",
          },
        },
      },
    },
    execute: async (rawArgs, ctx) => {
      const parsed = startFocusArgsSchema.parse({
        taskId: rawArgs.taskId ?? null,
        mode: rawArgs.mode ?? "focus",
        plannedMinutes: rawArgs.plannedMinutes ?? 25,
        notes: rawArgs.notes ?? null,
      });

      const session = await startServerFocusSessionService(ctx.userId, {
        taskId: parsed.taskId ?? null,
        mode: parsed.mode,
        plannedDurationSec: parsed.plannedMinutes * 60,
        notes: parsed.notes ?? null,
        clientId: "assistant",
      });

      const label =
        parsed.mode === "short_break"
          ? "short break"
          : parsed.mode === "long_break"
            ? "long break"
            : "focus session";

      return {
        summary: `Started a ${parsed.plannedMinutes}-minute ${label}.`,
        data: {
          id: session.id,
          state: session.state,
          sessionType: session.sessionType,
          plannedMinutes: Math.round(session.plannedDurationSec / 60),
          taskTitle: session.task?.title ?? null,
        },
      };
    },
  },

  {
    name: "control_focus_session",
    entity: "focus",
    mutates: true,
    declaration: {
      name: "control_focus_session",
      description:
        "Pause, resume, complete, or abandon the user's current active FocusFlow timer session.",
      parameters: {
        type: Type.OBJECT,
        properties: {
          action: {
            type: Type.STRING,
            enum: ["pause", "resume", "complete", "abandon"],
            description: "Action to perform on the active focus session.",
          },
          sessionId: {
            type: Type.STRING,
            description:
              "Optional active session UUID. When omitted, automatically targets the user's active session.",
          },
          interruptionSource: {
            type: Type.STRING,
            enum: [
              "MEETING",
              "SLACK_OR_CHAT",
              "BLOCKER",
              "CONTEXT_SWITCH",
              "FATIGUE",
              "OTHER",
            ],
            description: "Optional interruption category when pausing or abandoning.",
          },
          note: {
            type: Type.STRING,
            description: "Optional interruption or completion note.",
          },
          stoppedAt: {
            type: Type.STRING,
            description: "Optional breadcrumb of where work stopped.",
          },
          nextMicroStep: {
            type: Type.STRING,
            description: "Optional next concrete step when resuming.",
          },
        },
        required: ["action"],
      },
    },
    execute: async (rawArgs, ctx) => {
      const parsed = controlFocusActionSchema.parse(rawArgs);
      let sessionId = parsed.sessionId;
      if (!sessionId) {
        const active = await getActiveFocusSessionService(ctx.userId);
        if (!active) {
          throw new Error("There is no active focus session right now.");
        }
        sessionId = active.id;
      }

      const interruption =
        parsed.interruptionSource || (parsed.note && parsed.action !== "complete")
          ? {
              source: parsed.interruptionSource ?? ("OTHER" as const),
              note: parsed.note ?? null,
            }
          : undefined;

      const contextSnapshot =
        parsed.stoppedAt && parsed.nextMicroStep
          ? {
              stoppedAt: parsed.stoppedAt,
              nextMicroStep: parsed.nextMicroStep,
            }
          : undefined;

      if (parsed.action === "pause") {
        const result = await pauseServerFocusSessionService(
          sessionId,
          ctx.userId,
          { interruption, contextSnapshot, clientId: "assistant" },
        );
        return {
          summary: "Paused the active focus session.",
          data: {
            id: result.session.id,
            state: result.session.state,
            remainingSec: result.session.remainingSec,
          },
        };
      }

      if (parsed.action === "resume") {
        const session = await resumeServerFocusSessionService(
          sessionId,
          ctx.userId,
          { clientId: "assistant" },
        );
        return {
          summary: "Resumed the active focus session.",
          data: {
            id: session.id,
            state: session.state,
            remainingSec: session.remainingSec,
          },
        };
      }

      if (parsed.action === "abandon") {
        const result = await abandonServerFocusSessionService(
          sessionId,
          ctx.userId,
          {
            interruption,
            contextSnapshot,
            notes: parsed.note ?? null,
            clientId: "assistant",
          },
        );
        return {
          summary: "Ended the active focus session.",
          data: {
            id: result.session.id,
            state: result.session.state,
            elapsedSec: result.session.elapsedSec,
          },
        };
      }

      const result = await completeServerFocusSessionService(
        sessionId,
        ctx.userId,
        {
          notes: parsed.note ?? null,
          contextSnapshot,
          clientId: "assistant",
        },
      );
      return {
        summary: "Completed the active focus session.",
        data: {
          id: result.session.id,
          state: result.session.state,
          elapsedSec: result.session.elapsedSec,
        },
      };
    },
  },
];

const TOOL_MAP = new Map<string, AssistantToolDefinition>(
  ASSISTANT_TOOL_REGISTRY.map((tool) => [tool.name, tool]),
);

/**
 * Dynamically maps the declarative tool registry to Gemini FunctionDeclaration[].
 */
export function getAssistantFunctionDeclarations(): FunctionDeclaration[] {
  return ASSISTANT_TOOL_REGISTRY.map((tool) => tool.declaration);
}

/**
 * Dispatches a Gemini functionCall directly to the registered FocusFlow service.
 */
export async function executeAssistantToolCall(
  name: string,
  args: Record<string, unknown> | undefined,
  ctx: AssistantToolContext,
): Promise<AssistantToolExecutionResult> {
  const tool = TOOL_MAP.get(name);
  if (!tool) {
    return {
      ok: false,
      entity: "dashboard",
      mutated: false,
      summary: `Unknown tool "${name}".`,
      error: `Tool "${name}" is not available.`,
    };
  }

  try {
    const { data, summary } = await tool.execute(args ?? {}, ctx);
    return {
      ok: true,
      entity: tool.entity,
      mutated: tool.mutates,
      summary,
      data,
    };
  } catch (error) {
    const message = formatZodOrAppError(error);
    return {
      ok: false,
      entity: tool.entity,
      mutated: false,
      summary: message,
      error: message,
    };
  }
}
