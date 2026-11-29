import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { and, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "../../../src/db/index.js";
import { focusSessions, taskContextSnapshots } from "../../../src/db/schema.js";
import { getSubscriberCount } from "../events/sseHub.js";
import {
  findActiveFocusSessionByUser,
} from "../repositories/focus.repository.js";
import { findTaskByIdAndUser } from "../repositories/task.repository.js";
import { getUserVelocityProfile } from "../services/calibration/velocityService.js";
import { getTodayCapacity } from "../services/capacity/capacityService.js";
import {
  abandonServerFocusSessionService,
  ActiveFocusSessionConflictError,
  completeServerFocusSessionService,
  pauseServerFocusSessionService,
  startServerFocusSessionService,
  toTaskContextSnapshotDTO,
} from "../services/focus.service.js";
import { createTaskService, listTasksService } from "../services/task.service.js";
import { interruptionSourceSchema } from "../validators/focus.validator.js";

export interface FocusFlowMcpOptions {
  /**
   * Present when caller authenticated with a scoped Phase 5A API key.
   * When omitted or null, caller authenticated with a standard user JWT.
   */
  scopes?: string[] | null;
}

function jsonToolResult(data: unknown) {
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(data, null, 2),
      },
    ],
  };
}

function errorToolResult(message: string) {
  return {
    isError: true,
    content: [
      {
        type: "text" as const,
        text: message,
      },
    ],
  };
}

function sanitizeHttpUrl(raw: string | undefined): string | null {
  if (!raw || !raw.trim()) return null;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.toString().slice(0, 2048);
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Factory creating a stateless, user-scoped FocusFlow MCP server exposing 6
 * tools directly backed by FocusFlow's real Phase 1–4 domain services.
 */
export function createFocusFlowMcpServer(
  userId: string,
  options: FocusFlowMcpOptions = {},
): McpServer {
  const canWrite = !options.scopes || options.scopes.includes("mcp:write");

  const server = new McpServer(
    {
      name: "focusflow-mcp",
      version: "1.0.0",
    },
    {
      capabilities: {
        tools: {},
      },
    },
  );

  // 1. get_today_capacity
  server.registerTool(
    "get_today_capacity",
    {
      title: "Get Today Capacity & Velocity Profile",
      description:
        "Returns today's focus capacity physics (budget, meetings, planned tasks, utilization, overcommit status) alongside the user's calibrated velocity multiplier and peak chronotype hours.",
    },
    async () => {
      try {
        const [capacity, velocityProfile] = await Promise.all([
          getTodayCapacity(userId),
          getUserVelocityProfile(userId),
        ]);

        return jsonToolResult({
          capacity,
          velocitySummary: {
            globalMultiplier: velocityProfile.global.multiplier,
            sampleCount: velocityProfile.global.sampleCount,
            confidence: velocityProfile.global.confidence,
            peakHours: velocityProfile.peakHours,
            updatedAt: velocityProfile.updatedAt,
          },
          isOvercommitted: capacity.isOvercommitted,
          overcommitMinutes: capacity.overcommitMinutes,
          utilizationPct: capacity.utilizationPct,
        });
      } catch (error) {
        return errorToolResult(
          error instanceof Error
            ? error.message
            : "Failed to load today's capacity",
        );
      }
    },
  );

  // 2. list_tasks
  server.registerTool(
    "list_tasks",
    {
      title: "List Tasks",
      description:
        "Lists the user's FocusFlow tasks with optional status and due-date filters.",
      inputSchema: {
        status: z.enum(["open", "completed"]).optional(),
        dueFilter: z.enum(["today", "overdue", "upcoming"]).optional(),
        limit: z.number().int().min(1).max(50).optional(),
      },
    },
    async (args) => {
      try {
        const limit = args.limit ?? 20;
        const dueFilter = args.dueFilter ?? "all";

        if (args.status === "completed") {
          const result = await listTasksService(userId, {
            status: "COMPLETED",
            dueFilter,
            sortBy: "updatedAt",
            sortOrder: "desc",
            page: 1,
            limit,
          });
          return jsonToolResult({
            count: result.items.length,
            total: result.pagination.total,
            tasks: result.items.map((t) => ({
              id: t.id,
              title: t.title,
              status: t.status,
              priority: t.priority,
              dueDate: t.dueDate ? t.dueDate.toISOString() : null,
              estimatedPomodoros: t.estimatedPomodoros,
              category: t.category?.name ?? null,
              externalSource: t.externalSource ?? null,
              externalUrl: t.externalUrl ?? null,
            })),
          });
        }

        const result = await listTasksService(userId, {
          dueFilter,
          sortBy: "dueDate",
          sortOrder: "asc",
          page: 1,
          limit: args.status === "open" ? Math.min(50, limit * 2) : limit,
        });

        const filtered =
          args.status === "open"
            ? result.items.filter((t) => t.status !== "COMPLETED").slice(0, limit)
            : result.items.slice(0, limit);

        return jsonToolResult({
          count: filtered.length,
          tasks: filtered.map((t) => ({
            id: t.id,
            title: t.title,
            status: t.status,
            priority: t.priority,
            dueDate: t.dueDate ? t.dueDate.toISOString() : null,
            estimatedPomodoros: t.estimatedPomodoros,
            category: t.category?.name ?? null,
            externalSource: t.externalSource ?? null,
            externalUrl: t.externalUrl ?? null,
          })),
        });
      } catch (error) {
        return errorToolResult(
          error instanceof Error ? error.message : "Failed to list tasks",
        );
      }
    },
  );

  // 3. create_task
  server.registerTool(
    "create_task",
    {
      title: "Create Task",
      description:
        "Creates a new FocusFlow task tagged with externalSource='mcp' and returns the created task alongside updated daily capacity utilization.",
      inputSchema: {
        title: z.string().trim().min(1).max(140),
        description: z.string().trim().max(2000).optional(),
        priority: z
          .enum(["LOW", "MEDIUM", "HIGH", "low", "medium", "high"])
          .optional(),
        dueDate: z.string().trim().max(40).optional(),
        estimatedPomodoros: z.number().int().min(1).max(20).optional(),
      },
    },
    async (args) => {
      if (!canWrite) {
        return errorToolResult(
          "Forbidden: API key is missing required scope 'mcp:write'",
        );
      }

      try {
        const normalizedPriority = (
          args.priority?.toUpperCase() ?? "MEDIUM"
        ) as "LOW" | "MEDIUM" | "HIGH";

        const created = await createTaskService(
          {
            title: args.title,
            description: args.description ?? null,
            priority: normalizedPriority,
            status: "TODO",
            color: "#0F766E",
            dueDate: args.dueDate ?? null,
            emailReminderOptIn: false,
            calendarReminderOptIn: false,
            pitfallsToAvoid: [],
            estimatedPomodoros: args.estimatedPomodoros ?? null,
            isImportant: normalizedPriority === "HIGH",
            tagIds: [],
            externalSource: "mcp",
          },
          userId,
        );

        const capacity = await getTodayCapacity(userId);

        return jsonToolResult({
          task: {
            id: created.id,
            title: created.title,
            description: created.description,
            priority: created.priority,
            status: created.status,
            dueDate: created.dueDate ? created.dueDate.toISOString() : null,
            estimatedPomodoros: created.estimatedPomodoros,
            externalSource: created.externalSource,
          },
          capacityUtilizationPct: capacity.utilizationPct,
          isOvercommitted: capacity.isOvercommitted,
          remainingMinutes: capacity.remainingMinutes,
        });
      } catch (error) {
        return errorToolResult(
          error instanceof Error ? error.message : "Failed to create task",
        );
      }
    },
  );

  // 4. start_focus_session
  server.registerTool(
    "start_focus_session",
    {
      title: "Start Focus Session",
      description:
        "Starts a server-authoritative FocusFlow timer session (broadcasting live via SSE) and returns the active session plus the latest task context snapshot.",
      inputSchema: {
        taskId: z.string().uuid().optional(),
        plannedDurationSec: z.number().int().min(60).max(14400).optional(),
      },
    },
    async (args) => {
      if (!canWrite) {
        return errorToolResult(
          "Forbidden: API key is missing required scope 'mcp:write'",
        );
      }

      try {
        const session = await startServerFocusSessionService(userId, {
          taskId: args.taskId ?? null,
          mode: "focus",
          plannedDurationSec: args.plannedDurationSec ?? 1500,
          clientId: "mcp",
        });

        return jsonToolResult({
          session,
          latestContextSnapshot: session.latestContextSnapshot,
        });
      } catch (error) {
        if (error instanceof ActiveFocusSessionConflictError) {
          return errorToolResult(
            `An active focus session is already in progress (sessionId: ${error.activeSession.id}, state: ${error.activeSession.state}).`,
          );
        }
        return errorToolResult(
          error instanceof Error
            ? error.message
            : "Failed to start focus session",
        );
      }
    },
  );

  // 5. log_interruption_or_pause
  server.registerTool(
    "log_interruption_or_pause",
    {
      title: "Log Interruption, Pause, Abandon, or Complete Focus Session",
      description:
        "Updates an active focus session (pause, abandon, or complete), optionally logging an interruption source/note and saving a context snapshot breadcrumb.",
      inputSchema: {
        sessionId: z.string().uuid(),
        action: z.enum(["pause", "abandon", "complete"]),
        interruptionSource: interruptionSourceSchema.optional(),
        note: z.string().trim().max(500).optional(),
        stoppedAt: z.string().trim().max(500).optional(),
        nextMicroStep: z.string().trim().max(500).optional(),
      },
    },
    async (args) => {
      if (!canWrite) {
        return errorToolResult(
          "Forbidden: API key is missing required scope 'mcp:write'",
        );
      }

      try {
        const interruption =
          args.interruptionSource || (args.note && args.action !== "complete")
            ? {
                source: args.interruptionSource ?? ("OTHER" as const),
                note: args.note ?? null,
              }
            : undefined;

        const contextSnapshot =
          args.stoppedAt && args.nextMicroStep
            ? {
                stoppedAt: args.stoppedAt,
                nextMicroStep: args.nextMicroStep,
              }
            : undefined;

        if (args.action === "pause") {
          const result = await pauseServerFocusSessionService(
            args.sessionId,
            userId,
            {
              interruption,
              contextSnapshot,
              clientId: "mcp",
            },
          );
          return jsonToolResult(result);
        }

        if (args.action === "abandon") {
          const result = await abandonServerFocusSessionService(
            args.sessionId,
            userId,
            {
              interruption,
              contextSnapshot,
              notes: args.note ?? null,
              clientId: "mcp",
            },
          );
          return jsonToolResult(result);
        }

        const result = await completeServerFocusSessionService(
          args.sessionId,
          userId,
          {
            notes: args.note ?? null,
            contextSnapshot,
            clientId: "mcp",
          },
        );
        return jsonToolResult(result);
      } catch (error) {
        return errorToolResult(
          error instanceof Error
            ? error.message
            : "Failed to update focus session",
        );
      }
    },
  );

  // 6. save_context_snapshot
  server.registerTool(
    "save_context_snapshot",
    {
      title: "Save Task Context Snapshot",
      description:
        "Saves a standalone resume breadcrumb (where you stopped + next micro-step + optional reference URL) for an owned task right from your IDE or AI agent.",
      inputSchema: {
        taskId: z.string().uuid(),
        stoppedAt: z.string().trim().min(1).max(500),
        nextMicroStep: z.string().trim().min(1).max(500),
        referenceUrl: z.string().trim().max(2048).optional(),
      },
    },
    async (args) => {
      if (!canWrite) {
        return errorToolResult(
          "Forbidden: API key is missing required scope 'mcp:write'",
        );
      }

      try {
        const task = await findTaskByIdAndUser(args.taskId, userId);
        if (!task) {
          return errorToolResult("Task not found");
        }

        let safeReferenceUrl: string | null = null;
        if (args.referenceUrl && args.referenceUrl.trim().length > 0) {
          safeReferenceUrl = sanitizeHttpUrl(args.referenceUrl);
          if (!safeReferenceUrl) {
            return errorToolResult(
              "referenceUrl must be a valid http:// or https:// URL",
            );
          }
        }

        const activeSession = await findActiveFocusSessionByUser(userId);
        const linkedSessionId =
          activeSession && activeSession.taskId === task.id
            ? activeSession.id
            : null;

        const inserted = await db
          .insert(taskContextSnapshots)
          .values({
            taskId: task.id,
            userId,
            sessionId: linkedSessionId,
            stoppedAt: args.stoppedAt,
            nextMicroStep: args.nextMicroStep,
            referenceUrl: safeReferenceUrl,
            createdAt: new Date(),
          })
          .returning();

        const created = inserted[0]!;
        return jsonToolResult({
          snapshot: toTaskContextSnapshotDTO(created),
        });
      } catch (error) {
        return errorToolResult(
          error instanceof Error
            ? error.message
            : "Failed to save context snapshot",
        );
      }
    },
  );

  // 7. mcp:health
  server.registerTool(
    "mcp:health",
    {
      title: "MCP Connection Health Check",
      description:
        "Returns the FocusFlow MCP service status, active focus session count, live stream subscriber count, and measured database connection latency in milliseconds so IDE clients can verify connectivity.",
    },
    async () => {
      const startNs = process.hrtime.bigint();
      try {
        const rows = await db
          .select({ count: sql<number>`count(*)::int` })
          .from(focusSessions)
          .where(
            and(
              eq(focusSessions.userId, userId),
              inArray(focusSessions.state, ["RUNNING", "PAUSED"]),
            ),
          );

        const elapsedMs = Number(process.hrtime.bigint() - startNs) / 1e6;
        const connectionLatencyMs = Math.max(
          0,
          Math.round((elapsedMs + Number.EPSILON) * 100) / 100,
        );
        const activeSessionCount = rows[0]?.count ?? 0;

        return jsonToolResult({
          status: "ok",
          service: "focusflow-mcp",
          version: "1.0.0",
          activeSessionCount,
          liveStreamSubscribers: getSubscriberCount(userId),
          connectionLatencyMs,
          serverTime: new Date().toISOString(),
        });
      } catch (error) {
        const elapsedMs = Number(process.hrtime.bigint() - startNs) / 1e6;
        const connectionLatencyMs = Math.max(
          0,
          Math.round((elapsedMs + Number.EPSILON) * 100) / 100,
        );
        return errorToolResult(
          JSON.stringify({
            status: "degraded",
            service: "focusflow-mcp",
            connectionLatencyMs,
            message:
              error instanceof Error
                ? error.message
                : "Health check failed",
          }),
        );
      }
    },
  );

  return server;
}
