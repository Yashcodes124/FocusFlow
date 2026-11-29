import assert from "node:assert/strict";
import test from "node:test";
import type { DomainEventEnvelope } from "../../../../shared/types/automations.js";
import {
  emitDomainEvent,
  resetTestDomainEventHandler,
  setTestDomainEventHandler,
} from "../../events/domainBus.js";
import {
  buildOverdueStreakEventId,
  computeWebhookSignature,
  evaluateDomainEvent,
  validateWebhookUrl,
  type AutomationEngineDeps,
  type AutomationRuleRow,
} from "./automationEngine.js";

const USER_ID = "11111111-1111-4111-8111-111111111111";
const CATEGORY_ID = "22222222-2222-4222-8222-222222222222";
const HABIT_ID = "33333333-3333-4333-8333-333333333333";
const TASK_ID = "44444444-4444-4444-8444-444444444444";
const RULE_ID = "55555555-5555-4555-8555-555555555555";

function makeRule(overrides: Partial<AutomationRuleRow>): AutomationRuleRow {
  const now = new Date("2026-11-28T12:00:00.000Z");
  return {
    id: RULE_ID,
    userId: USER_ID,
    name: "Test Rule",
    recipeKey: "focus_to_habit",
    enabled: true,
    triggerType: "focus.completed",
    conditionsJson: {},
    actionType: "habit.auto_checkin",
    actionConfigJson: {},
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeBaseDeps(
  overrides: Partial<AutomationEngineDeps> = {},
): AutomationEngineDeps & {
  recordedRuns: Array<{
    ruleId: string;
    eventId: string;
    status: string;
    summary: string;
  }>;
  sseEvents: Array<{ userId: string; eventName: string; payload: unknown }>;
} {
  const recordedRuns: Array<{
    ruleId: string;
    eventId: string;
    status: string;
    summary: string;
  }> = [];
  const sseEvents: Array<{
    userId: string;
    eventName: string;
    payload: unknown;
  }> = [];

  return {
    recordedRuns,
    sseEvents,
    async fetchRules() {
      return [];
    },
    async hasExistingRun(ruleId, eventId) {
      return recordedRuns.some(
        (r) => r.ruleId === ruleId && r.eventId === eventId,
      );
    },
    async recordRun(run) {
      recordedRuns.push({
        ruleId: run.ruleId,
        eventId: run.eventId,
        status: run.status,
        summary: run.summary,
      });
    },
    async getUserTimezone() {
      return "UTC";
    },
    async getTaskMatchInfo() {
      return {
        id: TASK_ID,
        title: "Deep Architecture Spec",
        categoryId: CATEGORY_ID,
        tagIds: [],
      };
    },
    async getTodayFocusMinutesForFilter() {
      return 0;
    },
    async autoCheckInHabitForToday() {
      return {
        status: "CHECKED_IN",
        habitName: "Daily Deep Coding",
        currentStreak: 4,
      };
    },
    async ensureAndAttachTagToTask() {
      return {
        status: "TAGGED",
        tagId: "66666666-6666-4666-8666-666666666666",
        tagName: "needs-breakdown",
        taskTitle: "Stuck Refactor",
      };
    },
    async getRecentFinishedFocusSessions() {
      return [];
    },
    broadcastSse(userId, eventName, payload) {
      sseEvents.push({ userId, eventName, payload });
      return 1;
    },
    httpFetch: fetch,
    resolveHostname: async () => ["93.184.216.34"],
    now: () => new Date("2026-11-28T14:00:00.000Z"),
    isProduction: () => false,
    ...overrides,
  };
}

test("Focus -> Habit auto check-in fires once threshold is met and enforces duplicate eventId idempotency", async () => {
  let checkInCalls = 0;
  let accumulatedMinutes = 20;

  const rule = makeRule({
    name: "Auto check-in Deep Coding habit",
    recipeKey: "focus_to_habit",
    triggerType: "focus.completed",
    conditionsJson: { categoryId: CATEGORY_ID, minFocusMinutes: 50 },
    actionType: "habit.auto_checkin",
    actionConfigJson: { habitId: HABIT_ID },
  });

  const deps = makeBaseDeps({
    async fetchRules() {
      return [rule];
    },
    async getTodayFocusMinutesForFilter() {
      return accumulatedMinutes;
    },
    async autoCheckInHabitForToday() {
      checkInCalls += 1;
      return {
        status: "CHECKED_IN",
        habitName: "Daily Deep Coding",
        currentStreak: 5,
      };
    },
  });

  // 1) Below threshold (20m < 50m) -> SKIPPED, no habit check-in
  const belowEvent: DomainEventEnvelope = {
    eventId: "evt-focus-1",
    userId: USER_ID,
    type: "focus.completed",
    occurredAt: "2026-11-28T13:00:00.000Z",
    depth: 0,
    payload: { taskId: TASK_ID },
  };
  const firstResults = await evaluateDomainEvent(belowEvent, deps);
  assert.equal(firstResults.length, 1);
  assert.equal(firstResults[0]?.status, "SKIPPED");
  assert.equal(checkInCalls, 0);
  assert.equal(deps.sseEvents.length, 0);

  // 2) Threshold met (55m >= 50m) -> SUCCESS, habit checked in & SSE broadcasted
  accumulatedMinutes = 55;
  const thresholdEvent: DomainEventEnvelope = {
    eventId: "evt-focus-2",
    userId: USER_ID,
    type: "focus.completed",
    occurredAt: "2026-11-28T14:00:00.000Z",
    depth: 0,
    payload: { taskId: TASK_ID },
  };
  const secondResults = await evaluateDomainEvent(thresholdEvent, deps);
  assert.equal(secondResults.length, 1);
  assert.equal(secondResults[0]?.status, "SUCCESS");
  assert.equal(checkInCalls, 1);
  assert.equal(deps.sseEvents.length, 1);
  assert.equal(deps.sseEvents[0]?.eventName, "automation.triggered");

  // 3) Duplicate retry with identical eventId -> skipped by idempotency, never double-executed
  const duplicateResults = await evaluateDomainEvent(thresholdEvent, deps);
  assert.equal(duplicateResults.length, 1);
  assert.equal(duplicateResults[0]?.skippedDuplicate, true);
  assert.equal(checkInCalls, 1);
  assert.equal(deps.recordedRuns.length, 2);
});

test("Domain Event Bus loop guard blocks recursive events with depth >= 1", async () => {
  const prevEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = "test";
  let handlerInvocations = 0;

  setTestDomainEventHandler(() => {
    handlerInvocations += 1;
  });

  try {
    const allowed = await emitDomainEvent({
      userId: USER_ID,
      type: "focus.started",
      depth: 0,
      payload: { sessionId: "sess-1" },
    });
    assert.equal(allowed.emitted, true);
    assert.equal(handlerInvocations, 1);

    const blocked = await emitDomainEvent({
      userId: USER_ID,
      type: "focus.started",
      depth: 1,
      payload: { sessionId: "sess-1" },
    });
    assert.equal(blocked.emitted, false);
    assert.equal(blocked.droppedReason, "LOOP_GUARD");
    assert.equal(handlerInvocations, 1);

    // Defense-in-depth inside evaluateDomainEvent itself
    const evalResults = await evaluateDomainEvent(blocked.envelope);
    assert.deepEqual(evalResults, []);
  } finally {
    resetTestDomainEventHandler();
    process.env.NODE_ENV = prevEnv;
  }
});

test("SSRF URL validator blocks cloud metadata, RFC1918 private IPs, loopback, and unsafe protocols", () => {
  const blockedUrls = [
    "http://169.254.169.254/latest/meta-data/",
    "https://169.254.169.254/latest/meta-data/",
    "http://192.168.1.1/webhook",
    "https://192.168.1.1/webhook",
    "https://10.0.0.5/internal",
    "https://172.16.0.10/hook",
    "https://172.31.255.254/hook",
    "http://127.0.0.1:8080/hook",
    "https://127.0.0.1/hook",
    "https://[::1]/hook",
    "https://[::ffff:169.254.169.254]/hook",
    "https://2130706433/hook",
    "https://0177.0.0.1/hook",
    "http://hooks.example.com/plain-http",
    "file:///etc/passwd",
    "https://user:pass@hooks.example.com/hook",
  ];

  for (const url of blockedUrls) {
    const res = validateWebhookUrl(url, { allowLocalhostHttp: true });
    assert.equal(res.valid, false, `Expected URL to be blocked: ${url}`);
  }

  // Public HTTPS endpoint passes
  const validHttps = validateWebhookUrl("https://hooks.slack.com/services/T00/B00/XXX");
  assert.equal(validHttps.valid, true);

  // http://localhost allowed only in non-prod
  assert.equal(
    validateWebhookUrl("http://localhost:4000/hook", { allowLocalhostHttp: true })
      .valid,
    true,
  );
  assert.equal(
    validateWebhookUrl("http://localhost:4000/hook", {
      allowLocalhostHttp: false,
    }).valid,
    false,
  );
});

test("Webhook dispatch attaches FocusFlow event, timestamp, and HMAC signature headers", async () => {
  const captured: { url?: string; headers?: Record<string, string>; body?: string } = {};

  const rule = makeRule({
    name: "Slack Deep Work Status",
    recipeKey: "deep_work_webhook",
    triggerType: "focus.started",
    actionType: "webhook.dispatch",
    actionConfigJson: {
      url: "https://hooks.slack.com/services/T00/B00/XXX",
      secret: "top-secret-key",
      format: "slack",
      activeMessage: "Heads down on Q4 architecture",
    },
  });

  const deps = makeBaseDeps({
    async fetchRules() {
      return [rule];
    },
    httpFetch: (async (input, init) => {
      captured.url = String(input);
      captured.headers = (init?.headers ?? {}) as Record<string, string>;
      captured.body = String(init?.body ?? "");
      return new Response("ok", { status: 200 });
    }) as typeof fetch,
  });

  const results = await evaluateDomainEvent(
    {
      eventId: "evt-webhook-1",
      userId: USER_ID,
      type: "focus.started",
      occurredAt: "2026-11-28T14:00:00.000Z",
      depth: 0,
      payload: { taskTitle: "Q4 architecture" },
    },
    deps,
  );

  assert.equal(results[0]?.status, "SUCCESS");
  assert.equal(captured.url, "https://hooks.slack.com/services/T00/B00/XXX");
  assert.equal(captured.headers?.["X-FocusFlow-Event"], "focus.started");
  assert.ok(captured.headers?.["X-FocusFlow-Timestamp"]);
  const expectedSig = computeWebhookSignature(
    "top-secret-key",
    captured.headers!["X-FocusFlow-Timestamp"]!,
    captured.body!,
  );
  assert.equal(captured.headers?.["X-FocusFlow-Signature"], expectedSig);
  assert.match(captured.body ?? "", /Heads down on Q4 architecture/);
});

test("Fatigue circuit breaker triggers only after 2 consecutive short abandoned sessions", async () => {
  const rule = makeRule({
    name: "Fatigue Circuit Breaker",
    recipeKey: "fatigue_circuit_breaker",
    triggerType: "focus.abandoned",
    conditionsJson: { consecutiveAbandons: 2, maxCompletionRatio: 0.5 },
    actionType: "ui.fatigue_nudge",
    actionConfigJson: { breakMinutes: 15 },
  });

  // Case A: Only 1 abandoned + 1 completed -> SKIPPED
  const depsMixed = makeBaseDeps({
    async fetchRules() {
      return [rule];
    },
    async getRecentFinishedFocusSessions() {
      return [
        {
          id: "s2",
          state: "ABANDONED",
          elapsedSec: 300,
          plannedDurationSec: 1500,
          plannedMinutes: 25,
        },
        {
          id: "s1",
          state: "COMPLETED",
          elapsedSec: 1500,
          plannedDurationSec: 1500,
          plannedMinutes: 25,
        },
      ];
    },
  });

  const mixedRes = await evaluateDomainEvent(
    {
      eventId: "evt-fatigue-1",
      userId: USER_ID,
      type: "focus.abandoned",
      occurredAt: "2026-11-28T14:00:00.000Z",
      depth: 0,
      payload: { sessionId: "s2" },
    },
    depsMixed,
  );
  assert.equal(mixedRes[0]?.status, "SKIPPED");
  assert.equal(depsMixed.sseEvents.length, 0);

  // Case B: 2 abandoned, but one ran > 50% (1000/1500 = 66%) -> SKIPPED
  const depsLongAbandon = makeBaseDeps({
    async fetchRules() {
      return [rule];
    },
    async getRecentFinishedFocusSessions() {
      return [
        {
          id: "s3",
          state: "ABANDONED",
          elapsedSec: 300,
          plannedDurationSec: 1500,
          plannedMinutes: 25,
        },
        {
          id: "s2",
          state: "ABANDONED",
          elapsedSec: 1000,
          plannedDurationSec: 1500,
          plannedMinutes: 25,
        },
      ];
    },
  });

  const longRes = await evaluateDomainEvent(
    {
      eventId: "evt-fatigue-2",
      userId: USER_ID,
      type: "focus.abandoned",
      occurredAt: "2026-11-28T14:15:00.000Z",
      depth: 0,
      payload: { sessionId: "s3" },
    },
    depsLongAbandon,
  );
  assert.equal(longRes[0]?.status, "SKIPPED");
  assert.equal(depsLongAbandon.sseEvents.length, 0);

  // Case C: 2 consecutive short abandons (<= 50%) -> SUCCESS + SSE nudge broadcasted
  const depsFatigue = makeBaseDeps({
    async fetchRules() {
      return [rule];
    },
    async getRecentFinishedFocusSessions() {
      return [
        {
          id: "s4",
          state: "ABANDONED",
          elapsedSec: 450,
          plannedDurationSec: 1500,
          plannedMinutes: 25,
        },
        {
          id: "s3",
          state: "ABANDONED",
          elapsedSec: 600,
          plannedDurationSec: 1500,
          plannedMinutes: 25,
        },
      ];
    },
  });

  const triggerRes = await evaluateDomainEvent(
    {
      eventId: "evt-fatigue-3",
      userId: USER_ID,
      type: "focus.abandoned",
      occurredAt: "2026-11-28T14:30:00.000Z",
      depth: 0,
      payload: { sessionId: "s4" },
    },
    depsFatigue,
  );
  assert.equal(triggerRes[0]?.status, "SUCCESS");
  assert.equal(depsFatigue.sseEvents.length, 1);
  assert.equal(depsFatigue.sseEvents[0]?.eventName, "automation.triggered");
});

test("Overdue streak event ID helper produces deterministic per-task-per-day keys", () => {
  assert.equal(
    buildOverdueStreakEventId(TASK_ID, "2026-11-28"),
    `overdue:${TASK_ID}:2026-11-28`,
  );
});
