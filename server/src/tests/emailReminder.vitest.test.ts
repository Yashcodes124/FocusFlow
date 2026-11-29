import { describe, expect, it, vi } from "vitest";
import {
  escapeHtml,
  processDailyMorningBriefings,
  processDueTaskReminders,
  type MailPayload,
} from "../services/emailReminderService.js";
import type {
  DailyDigestCandidate,
  PendingTaskReminderRecord,
} from "../repositories/notificationPreferences.repository.js";

describe("Email Reminder & Morning Briefing Scheduler (mocked nodemailer)", () => {
  it("sends due reminders with escaped HTML + .ics attachment and marks reminderSentAt to prevent duplicate emails", async () => {
    const now = new Date("2026-11-26T14:00:00.000Z");

    interface MockTaskRow extends PendingTaskReminderRecord {
      reminderSentAt: Date | null;
    }

    const dbTasks: MockTaskRow[] = [
      {
        taskId: "task-001",
        title: 'Ship <script>alert("xss")</script> Release',
        description: "Verify build & run smoke tests.",
        priority: "HIGH",
        dueDate: new Date("2026-11-26T16:00:00.000Z"),
        reminderAt: new Date("2026-11-26T13:55:00.000Z"),
        estimatedMinutes: 40,
        pitfallsToAvoid: ["Don't skip staging checks"],
        userId: "user-1",
        userEmail: "alex@example.com",
        userName: "Alex <Admin>",
        timezone: "UTC",
        reminderSentAt: null,
      },
    ];

    const sendMail = vi.fn<(mail: MailPayload) => Promise<{ messageId: string }>>(
      async () => ({ messageId: "mock-msg-1" }),
    );

    const listPending = vi.fn(async (referenceNow: Date) =>
      dbTasks.filter(
        (t) =>
          t.reminderSentAt === null &&
          t.reminderAt.getTime() <= referenceNow.getTime(),
      ),
    );

    const markSent = vi.fn(async (taskId: string, sentAt: Date) => {
      const target = dbTasks.find((t) => t.taskId === taskId);
      if (target) {
        target.reminderSentAt = sentAt;
      }
    });

    // First scheduler tick sends the reminder and marks reminderSentAt
    const firstRun = await processDueTaskReminders({
      transport: { sendMail },
      listPending,
      markSent,
      now: () => now,
    });

    expect(firstRun).toEqual({ sentCount: 1, failedCount: 0 });
    expect(sendMail).toHaveBeenCalledTimes(1);
    expect(markSent).toHaveBeenCalledTimes(1);
    expect(dbTasks[0]!.reminderSentAt).toBeInstanceOf(Date);

    const sentPayload = sendMail.mock.calls[0]![0];
    expect(sentPayload.to).toBe("alex@example.com");
    expect(sentPayload.subject).toBe(
      'Reminder: Ship <script>alert("xss")</script> Release',
    );
    expect(sentPayload.html).not.toContain("<script>");
    expect(sentPayload.html).toContain(
      escapeHtml('Ship <script>alert("xss")</script> Release'),
    );
    expect(sentPayload.html).toContain("Priority: High");
    expect(sentPayload.html).toContain("/focus?taskId=task-001");
    expect(sentPayload.html).toContain(
      "https://calendar.google.com/calendar/render?",
    );
    expect(sentPayload.text).toContain("Priority: High");
    expect(sentPayload.text).toContain(
      "https://calendar.google.com/calendar/render?",
    );
    expect(sentPayload.attachments).toHaveLength(1);
    expect(sentPayload.attachments![0]!.filename).toBe("focusflow-task.ics");
    expect(sentPayload.attachments![0]!.content).toContain("BEGIN:VALARM");

    // Second scheduler tick immediately after MUST send zero duplicates
    const secondRun = await processDueTaskReminders({
      transport: { sendMail },
      listPending,
      markSent,
      now: () => now,
    });

    expect(secondRun).toEqual({ sentCount: 0, failedCount: 0 });
    expect(sendMail).toHaveBeenCalledTimes(1);
  });

  it("sends daily morning briefing once per day at the user's configured dailyDigestHour", async () => {
    const sentDigests = new Map<string, string>();
    const candidates: DailyDigestCandidate[] = [
      {
        userId: "user-1",
        userEmail: "alex@example.com",
        userName: "Alex",
        dailyDigestHour: 8,
        timezone: "UTC",
        lastDigestSentDate: null,
      },
      {
        userId: "user-2",
        userEmail: "sam@example.com",
        userName: "Sam",
        dailyDigestHour: 10,
        timezone: "UTC",
        lastDigestSentDate: null,
      },
    ];

    const sendMail = vi.fn(async () => ({ messageId: "digest-1" }));
    const nowAt8Utc = new Date("2026-11-26T08:05:00.000Z");

    const runDeps = {
      transport: { sendMail },
      listCandidates: async () =>
        candidates.map((c) => ({
          ...c,
          lastDigestSentDate: sentDigests.get(c.userId) ?? c.lastDigestSentDate,
        })),
      listUserOpenTasks: async () => [
        {
          id: "t-1",
          title: "Finalize sprint release notes",
          priority: "HIGH",
          dueDate: new Date("2026-11-26T17:00:00.000Z"),
        },
      ],
      getPeakWindowLabel: async () => "09:00 – 11:00",
      markDigestSent: async (userId: string, dateKey: string) => {
        sentDigests.set(userId, dateKey);
      },
      now: () => nowAt8Utc,
    };

    const first = await processDailyMorningBriefings(runDeps);
    expect(first.sentCount).toBe(1);
    expect(sendMail).toHaveBeenCalledTimes(1);
    expect(sentDigests.get("user-1")).toBe("2026-11-26");
    expect(sentDigests.has("user-2")).toBe(false);

    // Subsequent tick in the same hour does not duplicate the briefing
    const second = await processDailyMorningBriefings(runDeps);
    expect(second.sentCount).toBe(0);
    expect(sendMail).toHaveBeenCalledTimes(1);
  });
});
