import { and, eq, gte, inArray, sql } from "drizzle-orm";
import { db } from "../../../src/db/index.js";
import { focusSessions } from "../../../src/db/schema.js";
import type {
  HourlyAggregateRow,
  RecentWindowAggregate,
} from "../utils/energyEngine.js";

/**
 * Aggregates historical FOCUS sessions (completed vs. abandoned/cancelled)
 * grouped by UTC hour bucket over the given lookback window using Drizzle ORM SQL aggregations.
 */
export async function getFocusSessionHourlyAggregates(
  userId: string,
  since: Date,
): Promise<HourlyAggregateRow[]> {
  const hourBucketExpr = sql<Date>`date_trunc('hour', ${focusSessions.startedAt})`;

  const rows = await db
    .select({
      hourBucketUtc: hourBucketExpr,
      completedCount: sql<number>`coalesce(sum(case when ${focusSessions.status} = 'COMPLETED' then 1 else 0 end), 0)::int`,
      abandonedCount: sql<number>`coalesce(sum(case when ${focusSessions.status} = 'CANCELLED' then 1 else 0 end), 0)::int`,
      completedSeconds: sql<number>`coalesce(sum(case when ${focusSessions.status} = 'COMPLETED' then ${focusSessions.actualSeconds} else 0 end), 0)::int`,
    })
    .from(focusSessions)
    .where(
      and(
        eq(focusSessions.userId, userId),
        eq(focusSessions.sessionType, "FOCUS"),
        inArray(focusSessions.status, ["COMPLETED", "CANCELLED"]),
        gte(focusSessions.startedAt, since),
      ),
    )
    .groupBy(hourBucketExpr);

  return rows.map((row) => ({
    hourBucketUtc: row.hourBucketUtc,
    completedCount: Number(row.completedCount) || 0,
    abandonedCount: Number(row.abandonedCount) || 0,
    completedSeconds: Number(row.completedSeconds) || 0,
  }));
}

/**
 * Computes aggregated recent focus performance (e.g. last 7 days) directly in PostgreSQL.
 */
export async function getRecentFocusAggregate(
  userId: string,
  since: Date,
): Promise<RecentWindowAggregate> {
  const rows = await db
    .select({
      completedCount: sql<number>`coalesce(sum(case when ${focusSessions.status} = 'COMPLETED' then 1 else 0 end), 0)::int`,
      abandonedCount: sql<number>`coalesce(sum(case when ${focusSessions.status} = 'CANCELLED' then 1 else 0 end), 0)::int`,
      avgCompletedSeconds: sql<number>`coalesce(avg(case when ${focusSessions.status} = 'COMPLETED' then ${focusSessions.actualSeconds} end), 0)::float8`,
      totalCompletedSeconds: sql<number>`coalesce(sum(case when ${focusSessions.status} = 'COMPLETED' then ${focusSessions.actualSeconds} else 0 end), 0)::int`,
    })
    .from(focusSessions)
    .where(
      and(
        eq(focusSessions.userId, userId),
        eq(focusSessions.sessionType, "FOCUS"),
        inArray(focusSessions.status, ["COMPLETED", "CANCELLED"]),
        gte(focusSessions.startedAt, since),
      ),
    );

  const row = rows[0];
  return {
    completedCount: Number(row?.completedCount) || 0,
    abandonedCount: Number(row?.abandonedCount) || 0,
    avgCompletedSeconds: Number(row?.avgCompletedSeconds) || 0,
    totalCompletedSeconds: Number(row?.totalCompletedSeconds) || 0,
  };
}
