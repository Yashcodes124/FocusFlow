import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  buildGoogleCalendarEventUrl,
  buildGoogleCalendarSubscribeUrl,
} from "./googleCalendar.js";

describe("googleCalendar URL helpers", () => {
  it("builds a Google Calendar subscription URL using webcal protocol", () => {
    const url = buildGoogleCalendarSubscribeUrl(
      "https://focusflow.app/api/calendar/feed/abc123.ics",
    );
    assert.ok(url.startsWith("https://calendar.google.com/calendar/r?cid="));
    const parsed = new URL(url);
    assert.equal(
      parsed.searchParams.get("cid"),
      "webcal://focusflow.app/api/calendar/feed/abc123.ics",
    );
  });

  it("builds a Google Calendar TEMPLATE event URL with duration and details", () => {
    const url = buildGoogleCalendarEventUrl(
      {
        taskId: "task-99",
        title: "Ship Q4 Release",
        description: "Finalize migration notes and deploy.",
        priority: "HIGH",
        reminderAt: "2026-11-28T16:00:00.000Z",
        estimatedMinutes: 45,
        pitfallsToAvoid: ["Avoid skipping staging smoke test"],
      },
      { appOrigin: "https://focusflow.app" },
    );

    const parsed = new URL(url);
    assert.equal(parsed.origin + parsed.pathname, "https://calendar.google.com/calendar/render");
    assert.equal(parsed.searchParams.get("action"), "TEMPLATE");
    assert.equal(parsed.searchParams.get("text"), "Ship Q4 Release");
    assert.equal(
      parsed.searchParams.get("dates"),
      "20261128T160000Z/20261128T164500Z",
    );
    const details = parsed.searchParams.get("details") ?? "";
    assert.ok(details.includes("Priority: High"));
    assert.ok(details.includes("Finalize migration notes"));
    assert.ok(details.includes("Avoid skipping staging smoke test"));
    assert.ok(details.includes("https://focusflow.app/focus?taskId=task-99"));
  });

  it("defaults event duration to 30m when estimatedMinutes is omitted", () => {
    const url = buildGoogleCalendarEventUrl({
      title: "Quick standup prep",
      reminderAt: "2026-11-28T10:00:00.000Z",
    });
    const parsed = new URL(url);
    assert.equal(
      parsed.searchParams.get("dates"),
      "20261128T100000Z/20261128T103000Z",
    );
  });
});
