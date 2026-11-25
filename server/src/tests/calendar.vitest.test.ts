import { describe, expect, it } from "vitest";
import {
  buildTaskInviteIcs,
  buildUserCalendarFeedIcs,
} from "../services/calendar.service.js";

describe("Calendar .ics feed & invite generation (ical-generator)", () => {
  it("generates a single-event .ics invite with 15-minute VALARM and pitfalls", () => {
    const ics = buildTaskInviteIcs(
      {
        id: "task-123",
        title: "Write Q4 Architecture RFC",
        description: "Document SSE timer sync and zero-cost iCal architecture.",
        priority: "HIGH",
        status: "TODO",
        reminderAt: new Date("2026-11-26T15:00:00.000Z"),
        dueDate: new Date("2026-11-26T17:00:00.000Z"),
        estimatedMinutes: 50,
        pitfallsToAvoid: [
          "Avoid checking Slack during the first 30 minutes",
          "Do not over-engineer diagrams before writing the summary",
        ],
      },
      { timezone: "UTC" },
    );

    // Unfold RFC 5545 75-octet wrapped lines before asserting long DESCRIPTION strings
    const unfolded = ics.replace(/\r?\n[ \t]/g, "");

    expect(unfolded).toContain("BEGIN:VCALENDAR");
    expect(unfolded).toContain("BEGIN:VEVENT");
    expect(unfolded).toContain("SUMMARY:[FocusFlow] Write Q4 Architecture RFC");
    expect(unfolded).toContain("BEGIN:VALARM");
    expect(unfolded).toContain("ACTION:DISPLAY");
    expect(unfolded).toContain("TRIGGER:-PT15M");
    expect(unfolded).toContain("Mistakes to avoid:");
    expect(unfolded).toContain(
      "Avoid checking Slack during the first 30 minutes",
    );
    expect(unfolded).toContain("/focus?taskId=task-123");
    expect(unfolded).toContain("END:VCALENDAR");
  });

  it("generates a subscribable user iCal feed excluding completed/undated tasks and including deep-work blocks with VALARM", () => {
    const ics = buildUserCalendarFeedIcs({
      userName: "Maya Chen",
      timezone: "America/New_York",
      tasks: [
        {
          id: "t-pending",
          title: "Prepare client sprint demo",
          description: "Walk through multi-device timer sync.",
          priority: "HIGH",
          status: "TODO",
          dueDate: new Date("2026-11-27T14:00:00.000Z"),
          estimatedMinutes: 45,
        },
        {
          id: "t-done",
          title: "Completed task should be excluded",
          priority: "LOW",
          status: "COMPLETED",
          dueDate: new Date("2026-11-27T16:00:00.000Z"),
        },
        {
          id: "t-nodate",
          title: "Undated backlog item",
          priority: "MEDIUM",
          status: "TODO",
          dueDate: null,
          reminderAt: null,
        },
      ],
      focusSessions: [
        {
          id: "sess-1",
          sessionType: "FOCUS",
          status: "COMPLETED",
          plannedMinutes: 50,
          startedAt: new Date("2026-11-26T10:00:00.000Z"),
          endedAt: new Date("2026-11-26T10:50:00.000Z"),
          taskTitle: "Prepare client sprint demo",
        },
        {
          id: "sess-cancelled",
          sessionType: "FOCUS",
          status: "CANCELLED",
          plannedMinutes: 25,
          startedAt: new Date("2026-11-26T11:00:00.000Z"),
          taskTitle: "Should not appear",
        },
      ],
    });

    expect(ics).toContain("BEGIN:VCALENDAR");
    expect(ics).toContain("X-WR-CALNAME:FocusFlow — Maya Chen");
    expect(ics).toContain("Prepare client sprint demo");
    expect(ics).toContain("Deep Work: Prepare client sprint demo");
    expect(ics).not.toContain("Completed task should be excluded");
    expect(ics).not.toContain("Undated backlog item");
    expect(ics).not.toContain("Should not appear");

    // Both the pending task and the deep-work block should have 15-minute VALARM reminders
    const alarmMatches = ics.match(/BEGIN:VALARM/g) ?? [];
    expect(alarmMatches.length).toBe(2);
    expect(ics).toContain("TRIGGER:-PT15M");
  });
});
