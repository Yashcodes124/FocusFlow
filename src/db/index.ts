import { drizzle } from "drizzle-orm/node-postgres";
import { Pool, type PoolConfig } from "pg";
import * as schema from "./schema.js";

declare global {
  var _postgresPool: Pool | undefined;
}

function shouldUseSsl(connectionString: string): boolean {
  if (process.env.PGSSLMODE === "disable") return false;
  if (process.env.PGSSLMODE === "require") return true;
  if (/sslmode=(require|verify-ca|verify-full)/i.test(connectionString)) {
    return true;
  }
  const isLocal =
    /@(localhost|127\.0\.0\.1|\[::1\])(?::|\/)/i.test(connectionString);
  return !isLocal;
}

const TRANSIENT_PG_CODES = new Set([
  "57P01", // admin_shutdown
  "57P02", // crash_shutdown
  "57P03", // cannot_connect_now
  "08000", // connection_exception
  "08003", // connection_does_not_exist
  "08006", // connection_failure
  "ECONNRESET",
  "ETIMEDOUT",
  "EPIPE",
  "ECONNREFUSED",
  "ENOTFOUND",
]);

const TRANSIENT_PG_MESSAGE_RE =
  /connection terminated unexpectedly|terminating connection due to administrator command|server closed the connection unexpectedly|socket hang up|read econnreset/i;

export function isTransientPgConnectionError(error: unknown): boolean {
  if (!error || typeof error !== "object") {
    return typeof error === "string" && TRANSIENT_PG_MESSAGE_RE.test(error);
  }

  const errObj = error as {
    code?: unknown;
    message?: unknown;
    cause?: unknown;
  };

  if (typeof errObj.code === "string" && TRANSIENT_PG_CODES.has(errObj.code)) {
    return true;
  }

  if (
    typeof errObj.message === "string" &&
    TRANSIENT_PG_MESSAGE_RE.test(errObj.message)
  ) {
    return true;
  }

  if (errObj.cause && errObj.cause !== error) {
    return isTransientPgConnectionError(errObj.cause);
  }

  return false;
}

const POOL_RESILIENCE_DEFAULTS: Pick<
  PoolConfig,
  | "max"
  | "idleTimeoutMillis"
  | "connectionTimeoutMillis"
  | "keepAlive"
  | "keepAliveInitialDelayMillis"
  | "allowExitOnIdle"
> = {
  max: 10,
  idleTimeoutMillis: 20_000,
  connectionTimeoutMillis: 15_000,
  keepAlive: true,
  keepAliveInitialDelayMillis: 10_000,
  allowExitOnIdle: true,
};

export function buildPoolConfig(): PoolConfig {
  // 1. Prefer Cloud SQL discrete variables (Unix socket or TCP host) when set
  if (process.env.SQL_HOST && process.env.SQL_DB_NAME && process.env.SQL_USER) {
    return {
      host: process.env.SQL_HOST,
      port: process.env.SQL_PORT ? Number(process.env.SQL_PORT) : undefined,
      user: process.env.SQL_USER,
      password: process.env.SQL_PASSWORD,
      database: process.env.SQL_DB_NAME,
      ...POOL_RESILIENCE_DEFAULTS,
    };
  }

  // 2. Fallback to standard PostgreSQL / Supabase connection URL
  const connectionString =
    process.env.DATABASE_URL?.trim() || process.env.DIRECT_URL?.trim();
  if (connectionString) {
    return {
      connectionString,
      ssl: shouldUseSsl(connectionString)
        ? { rejectUnauthorized: false }
        : undefined,
      ...POOL_RESILIENCE_DEFAULTS,
    };
  }

  // 3. Default empty config (pg reads PGHOST / PGUSER / PGDATABASE / PGPASSWORD)
  return {
    ...POOL_RESILIENCE_DEFAULTS,
  };
}

export const createPool = (): Pool => {
  if (!global._postgresPool) {
    global._postgresPool = new Pool(buildPoolConfig());

    global._postgresPool.on("error", (err) => {
      const message = err instanceof Error ? err.message : String(err);
      if (isTransientPgConnectionError(err)) {
        // pg.Pool automatically evicts closed idle clients and reconnects on the next query.
        console.warn(
          `[FocusFlow DB] Idle PostgreSQL client disconnected (${message}); pool will reconnect automatically.`,
        );
        return;
      }
      console.error("[FocusFlow DB] Unexpected error on idle SQL pool client:", message);
    });
  }
  return global._postgresPool;
};

const pool = createPool();

export const db = drizzle(pool, { schema });
export { pool, schema };
