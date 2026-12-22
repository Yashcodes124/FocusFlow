import test from "node:test";
import assert from "node:assert/strict";
import {
  addDaysToDateKey,
  calculateHabitStreaks,
  formatLocalDate,
} from "../utils/streak.js";
import { extractActionItemsFromNote } from "../utils/noteExtractor.js";
import {
  buildPoolConfig,
  isTransientPgConnectionError,
} from "../../../src/db/index.js";
import { buildBossOptions } from "../workers/queue.js";

test("calculateHabitStreaks computes consecutive days ending today", () => {
  const result = calculateHabitStreaks(
    ["2026-11-17", "2026-11-18", "2026-11-19"],
    "2026-11-19",
  );
  assert.equal(result.currentStreak, 3);
  assert.equal(result.bestStreak, 3);
  assert.equal(result.completedToday, true);
  assert.equal(result.lastCompletedDate, "2026-11-19");
  assert.equal(result.weeklyCompletedCount, 3);
  assert.equal(result.recent7Days.length, 7);
});

test("calculateHabitStreaks preserves active streak from yesterday when today not yet checked in", () => {
  const result = calculateHabitStreaks(
    ["2026-11-16", "2026-11-17", "2026-11-18"],
    "2026-11-19",
  );
  assert.equal(result.currentStreak, 3);
  assert.equal(result.bestStreak, 3);
  assert.equal(result.completedToday, false);
  assert.equal(result.lastCompletedDate, "2026-11-18");
});

test("calculateHabitStreaks resets currentStreak to 0 after a missed day while keeping bestStreak", () => {
  const result = calculateHabitStreaks(
    ["2026-11-10", "2026-11-11", "2026-11-12", "2026-11-13", "2026-11-17"],
    "2026-11-19",
  );
  assert.equal(result.currentStreak, 0);
  assert.equal(result.bestStreak, 4);
  assert.equal(result.completedToday, false);
});

test("calculateHabitStreaks deduplicates duplicate check-ins and ignores future dates", () => {
  const result = calculateHabitStreaks(
    ["2026-11-18", "2026-11-18", "2026-11-19", "2026-11-19", "2026-11-25"],
    "2026-11-19",
  );
  assert.equal(result.currentStreak, 2);
  assert.equal(result.bestStreak, 2);
  assert.equal(result.completedToday, true);
  assert.equal(result.lastCompletedDate, "2026-11-19");
});

test("addDaysToDateKey and formatLocalDate handle month boundaries and timezones", () => {
  assert.equal(addDaysToDateKey("2026-03-01", -1), "2026-02-28");
  const utcMidnight = new Date("2026-11-19T02:00:00.000Z");
  assert.equal(formatLocalDate(utcMidnight, "UTC"), "2026-11-19");
  assert.equal(formatLocalDate(utcMidnight, "America/Los_Angeles"), "2026-11-18");
});

test("extractActionItemsFromNote extracts unchecked boxes and TODO/ACTION prefixes without duplicates", () => {
  const note = [
    "# Weekly Sync",
    "- [ ] Finalize API contract urgently",
    "- [x] Already completed item",
    "TODO: Review focus timer state persistence",
    "ACTION: Clean up optional CSS later",
    "- [ ] Finalize API contract urgently",
    "Regular note paragraph without action syntax.",
  ].join("\n");

  const items = extractActionItemsFromNote(note);
  assert.equal(items.length, 3);
  assert.deepEqual(items[0], {
    title: "Finalize API contract urgently",
    priority: "HIGH",
  });
  assert.deepEqual(items[1], {
    title: "Review focus timer state persistence",
    priority: "MEDIUM",
  });
  assert.deepEqual(items[2], {
    title: "Clean up optional CSS later",
    priority: "LOW",
  });
});

test("isTransientPgConnectionError detects expected idle disconnect errors and ignores query errors", () => {
  assert.equal(
    isTransientPgConnectionError(new Error("Connection terminated unexpectedly")),
    true,
  );
  assert.equal(
    isTransientPgConnectionError(
      Object.assign(new Error("admin shutdown"), { code: "57P01" }),
    ),
    true,
  );
  assert.equal(
    isTransientPgConnectionError(
      new Error("wrapped", {
        cause: Object.assign(new Error("reset"), { code: "ECONNRESET" }),
      }),
    ),
    true,
  );
  assert.equal(
    isTransientPgConnectionError(
      Object.assign(new Error("duplicate key"), { code: "23505" }),
    ),
    false,
  );
  assert.equal(isTransientPgConnectionError(null), false);
});

test("buildPoolConfig configures TCP keepalive and idle timeout for resilient PostgreSQL pooling", () => {
  const config = buildPoolConfig();
  assert.equal(config.keepAlive, true);
  assert.equal(config.keepAliveInitialDelayMillis, 10_000);
  assert.equal(config.idleTimeoutMillis, 20_000);
  assert.equal(config.connectionTimeoutMillis, 15_000);
  assert.equal(config.allowExitOnIdle, true);
});

test("buildBossOptions prefers Cloud SQL discrete variables over DATABASE_URL and falls back cleanly", () => {
  const keys = [
    "SQL_HOST",
    "SQL_DB_NAME",
    "SQL_USER",
    "SQL_PASSWORD",
    "SQL_ADMIN_USER",
    "SQL_ADMIN_PASSWORD",
    "DATABASE_URL",
    "DIRECT_URL",
  ] as const;
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));

  try {
    process.env.SQL_HOST = "/cloudsql/test-instance";
    process.env.SQL_DB_NAME = "focusflow";
    process.env.SQL_USER = "app_user";
    process.env.SQL_PASSWORD = "pw";
    delete process.env.SQL_ADMIN_USER;
    delete process.env.SQL_ADMIN_PASSWORD;
    process.env.DATABASE_URL = "postgresql://user:pass@unreachable.example.com:5432/postgres";
    delete process.env.DIRECT_URL;

    const cloudSqlOpts = buildBossOptions();
    assert.ok(cloudSqlOpts);
    assert.equal(cloudSqlOpts.host, "/cloudsql/test-instance");
    assert.equal(cloudSqlOpts.database, "focusflow");
    assert.equal(cloudSqlOpts.user, "app_user");
    assert.equal(cloudSqlOpts.connectionString, undefined);

    delete process.env.SQL_HOST;
    const urlOpts = buildBossOptions();
    assert.ok(urlOpts);
    assert.equal(
      urlOpts.connectionString,
      "postgresql://user:pass@unreachable.example.com:5432/postgres",
    );
  } finally {
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
});
