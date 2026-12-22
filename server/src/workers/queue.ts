import {
  PgBoss,
  type ConstructorOptions,
  type Job,
  type SendOptions,
} from "pg-boss";
import { recomputeUserVelocityProfile } from "../services/calibration/velocityService.js";
import { isTransientPgConnectionError } from "../../../src/db/index.js";

import type { DomainEventEnvelope } from "../../../shared/types/automations.js";

export const QUEUE_NAMES = {
  EMAIL_REMINDER: "reminders.email.send",
  ROLLOVER_AUDIT: "tasks.rollover.audit",
  CALIBRATION_RECOMPUTE: "calibration.user.recompute",
  AUTOMATION_EVALUATE: "automation.rule.evaluate",
  CALENDAR_SYNC: "calendar.google.sync",
} as const;

export type QueueName = (typeof QUEUE_NAMES)[keyof typeof QUEUE_NAMES];

export type QueueWorkerHandler<T extends object = Record<string, unknown>> = (
  jobs: Job<T>[],
) => Promise<void>;

let bossInstance: PgBoss | null = null;
let initPromise: Promise<PgBoss | null> | null = null;

const workerRegistry = new Map<QueueName, QueueWorkerHandler<any>>();
const attachedWorkers = new Set<QueueName>();

function isQueueDisabledByEnv(): boolean {
  return (
    process.env.NODE_ENV === "test" ||
    process.env.DISABLE_JOB_QUEUE === "true"
  );
}

function shouldUseSsl(connectionString: string): boolean {
  if (process.env.PGSSLMODE === "disable") return false;
  if (process.env.PGSSLMODE === "require") return true;
  if (/sslmode=(require|verify-ca|verify-full)/i.test(connectionString)) {
    return true;
  }
  const isLocal = /@(localhost|127\.0\.0\.1|\[::1\])(?::|\/)/i.test(
    connectionString,
  );
  return !isLocal;
}

export function buildBossOptions(): ConstructorOptions | null {
  // 1. Prefer Cloud SQL discrete variables (matching src/db/index.ts and src/db/drizzle.config.ts)
  const sqlUser = process.env.SQL_ADMIN_USER || process.env.SQL_USER;
  const sqlPassword =
    process.env.SQL_ADMIN_PASSWORD || process.env.SQL_PASSWORD;

  if (process.env.SQL_HOST && process.env.SQL_DB_NAME && sqlUser) {
    return {
      host: process.env.SQL_HOST,
      port: process.env.SQL_PORT ? Number(process.env.SQL_PORT) : undefined,
      user: sqlUser,
      password: sqlPassword,
      database: process.env.SQL_DB_NAME,
      max: 5,
      connectionTimeoutMillis: 15_000,
      notifyKeepAliveInitialDelayMs: 10_000,
    };
  }

  // 2. Fallback to standard PostgreSQL / Supabase connection URL
  const databaseUrl =
    process.env.DATABASE_URL?.trim() || process.env.DIRECT_URL?.trim();

  if (databaseUrl) {
    return {
      connectionString: databaseUrl,
      ssl: shouldUseSsl(databaseUrl)
        ? { rejectUnauthorized: false }
        : undefined,
      max: 5,
      connectionTimeoutMillis: 15_000,
      notifyKeepAliveInitialDelayMs: 10_000,
    };
  }

  return null;
}

async function attachRegisteredWorkers(boss: PgBoss): Promise<void> {
  for (const [queueName, handler] of workerRegistry.entries()) {
    if (attachedWorkers.has(queueName)) continue;
    await boss.work(queueName, handler);
    attachedWorkers.add(queueName);
  }
}

export function isQueueReady(): boolean {
  return bossInstance !== null;
}

export function registerQueueWorker<T extends object>(
  queueName: QueueName,
  handler: QueueWorkerHandler<T>,
): void {
  workerRegistry.set(queueName, handler as QueueWorkerHandler<any>);

  if (bossInstance && !attachedWorkers.has(queueName)) {
    const activeBoss = bossInstance;
    attachedWorkers.add(queueName);
    void activeBoss.work<T>(queueName, handler).catch((error) => {
      attachedWorkers.delete(queueName);
      console.error(
        `[FocusFlow Queue] Failed to attach worker for ${queueName}:`,
        error instanceof Error ? error.message : error,
      );
    });
  }
}

export async function initQueue(): Promise<PgBoss | null> {
  if (isQueueDisabledByEnv()) {
    return null;
  }

  if (bossInstance) {
    return bossInstance;
  }

  if (initPromise) {
    return initPromise;
  }

  initPromise = (async () => {
    const options = buildBossOptions();
    if (!options) {
      console.warn(
        "[FocusFlow Queue] DATABASE_URL not configured; skipping pg-boss initialization.",
      );
      return null;
    }

    const boss = new PgBoss(options);
    boss.on("error", (error) => {
      const message = error instanceof Error ? error.message : String(error);
      if (isTransientPgConnectionError(error)) {
        console.warn(
          `[FocusFlow Queue] Transient PostgreSQL disconnect (${message}); pg-boss will reconnect automatically.`,
        );
        return;
      }
      console.error("[FocusFlow Queue] pg-boss error:", message);
    });

    await boss.start();

    for (const queueName of Object.values(QUEUE_NAMES)) {
      await boss.createQueue(queueName);
    }

    bossInstance = boss;
    await attachRegisteredWorkers(boss);
    return boss;
  })();

  try {
    return await initPromise;
  } catch (error) {
    initPromise = null;
    throw error;
  }
}

export async function enqueueJob<T extends object>(
  queueName: QueueName,
  payload: T,
  options?: SendOptions,
): Promise<string | null> {
  if (isQueueDisabledByEnv() || !bossInstance) {
    if (process.env.NODE_ENV !== "test") {
      console.log(
        `[FocusFlow Queue] Queue disabled or not initialized; skipped enqueue for "${queueName}".`,
      );
    }
    return null;
  }

  return bossInstance.send(queueName, payload, options);
}

export async function stopQueue(): Promise<void> {
  const activeBoss = bossInstance;
  bossInstance = null;
  initPromise = null;
  attachedWorkers.clear();

  if (!activeBoss) {
    return;
  }

  await activeBoss.stop({ graceful: true, timeout: 10_000 });
}

export interface CalibrationRecomputeJobPayload {
  userId: string;
}

registerQueueWorker<CalibrationRecomputeJobPayload>(
  QUEUE_NAMES.CALIBRATION_RECOMPUTE,
  async (jobs) => {
    for (const job of jobs) {
      const userId = job.data?.userId;
      if (!userId || typeof userId !== "string") continue;
      await recomputeUserVelocityProfile(userId);
    }
  },
);

export interface RolloverAuditJobPayload {
  userId?: string;
  minOverdueDays?: number;
}

registerQueueWorker<DomainEventEnvelope>(
  QUEUE_NAMES.AUTOMATION_EVALUATE,
  async (jobs) => {
    const { evaluateDomainEvent } = await import(
      "../services/automations/automationEngine.js"
    );
    for (const job of jobs) {
      const envelope = job.data;
      if (!envelope || !envelope.userId || !envelope.type || !envelope.eventId) {
        continue;
      }
      await evaluateDomainEvent(envelope);
    }
  },
);

registerQueueWorker<RolloverAuditJobPayload>(
  QUEUE_NAMES.ROLLOVER_AUDIT,
  async (jobs) => {
    const { runRolloverOverdueAudit } = await import(
      "../services/automations/automationEngine.js"
    );
    for (const job of jobs) {
      await runRolloverOverdueAudit({
        userId: job.data?.userId,
        minOverdueDays: job.data?.minOverdueDays ?? 3,
      });
    }
  },
);

export interface CalendarSyncJobPayload {
  userId: string;
}

registerQueueWorker<CalendarSyncJobPayload>(
  QUEUE_NAMES.CALENDAR_SYNC,
  async (jobs) => {
    const { syncUserCalendar } = await import(
      "../integrations/googleCalendar/googleCalendarService.js"
    );
    for (const job of jobs) {
      const userId = job.data?.userId;
      if (!userId || typeof userId !== "string") continue;
      await syncUserCalendar(userId);
    }
  },
);
