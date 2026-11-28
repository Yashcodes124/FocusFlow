import cron, { type ScheduledTask } from "node-cron";
import nodemailer, { type Transporter } from "nodemailer";
import {
  listCalendarTasksForUser,
  listPendingTaskReminders,
  listUsersForDailyDigest,
  markDailyDigestSentRepo,
  markTaskReminderSentRepo,
  type DailyDigestCandidate,
  type PendingTaskReminderRecord,
} from "../repositories/notificationPreferences.repository.js";
import { buildTaskInviteIcs } from "./calendar.service.js";
import { getEnergyProfileService } from "./analytics.service.js";
import { formatLocalDate } from "../utils/streak.js";
import {
  enqueueJob,
  isQueueReady,
  QUEUE_NAMES,
  registerQueueWorker,
} from "../workers/queue.js";

export interface MailPayload {
  from: string;
  to: string;
  subject: string;
  html: string;
  text: string;
  attachments?: Array<{
    filename: string;
    content: string;
    contentType: string;
  }>;
}

export interface EmailTransportLike {
  sendMail(mail: MailPayload): Promise<unknown>;
}

export interface ReminderSchedulerDeps {
  transport?: EmailTransportLike;
  listPending?: (now: Date) => Promise<PendingTaskReminderRecord[]>;
  markSent?: (taskId: string, sentAt: Date) => Promise<void>;
  now?: () => Date;
}

export interface DailyBriefingDeps {
  transport?: EmailTransportLike;
  listCandidates?: () => Promise<DailyDigestCandidate[]>;
  listUserOpenTasks?: (
    userId: string,
  ) => Promise<Array<{ id: string; title: string; priority: string; dueDate: Date | null }>>;
  getPeakWindowLabel?: (userId: string, timezone: string) => Promise<string | null>;
  markDigestSent?: (userId: string, dateKey: string) => Promise<void>;
  now?: () => Date;
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function resolveAppBaseUrl(): string {
  const configured = process.env.APP_BASE_URL?.trim();
  if (configured && /^https?:\/\//i.test(configured)) {
    return configured.replace(/\/+$/, "");
  }
  return "http://localhost:3000";
}

function getFromAddress(): string {
  return (
    process.env.SMTP_FROM?.trim() ||
    process.env.SMTP_USER?.trim() ||
    "FocusFlow Reminders <noreply@focusflow.local>"
  );
}

let cachedTransport: EmailTransportLike | null = null;

export function getEmailTransport(): EmailTransportLike {
  if (cachedTransport) return cachedTransport;

  const host = process.env.SMTP_HOST?.trim();
  const port = Number(process.env.SMTP_PORT || "587");
  const user = process.env.SMTP_USER?.trim();
  const pass = process.env.SMTP_PASS?.trim();

  if (host && user && pass) {
    const smtpTransport: Transporter = nodemailer.createTransport({
      host,
      port: Number.isFinite(port) ? port : 587,
      secure: port === 465,
      auth: { user, pass },
    });
    cachedTransport = smtpTransport;
    return cachedTransport;
  }

  // Safe $0 console fallback when SMTP environment variables are not configured
  cachedTransport = {
    async sendMail(mail: MailPayload) {
      if (process.env.NODE_ENV !== "test") {
        console.log(
          `[FocusFlow Email Fallback] To: ${mail.to} | Subject: ${mail.subject} | Attachments: ${mail.attachments?.length ?? 0}`,
        );
      }
      return { messageId: `console-${Date.now()}` };
    },
  };
  return cachedTransport;
}

export function buildTaskReminderEmail(
  reminder: PendingTaskReminderRecord,
): MailPayload {
  const baseUrl = resolveAppBaseUrl();
  const focusUrl = `${baseUrl}/focus?taskId=${encodeURIComponent(reminder.taskId)}`;
  const safeName = escapeHtml(reminder.userName);
  const safeTitle = escapeHtml(reminder.title);
  const safeDescription = reminder.description
    ? escapeHtml(reminder.description)
    : "";
  const safePriority = escapeHtml(reminder.priority);

  const pitfallsHtml =
    reminder.pitfallsToAvoid.length > 0
      ? `<div style="margin-top:16px;padding:12px 14px;border:1px solid #e2e8f0;border-radius:8px;background:#f8fafc;">
          <p style="margin:0 0 6px;font-size:12px;font-weight:600;color:#475569;">Mistakes to avoid</p>
          <ul style="margin:0;padding-left:18px;font-size:13px;color:#334155;line-height:1.5;">
            ${reminder.pitfallsToAvoid
              .map((item) => `<li>${escapeHtml(item)}</li>`)
              .join("")}
          </ul>
        </div>`
      : "";

  const html = `
    <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:560px;margin:0 auto;padding:24px;color:#0f172a;background:#ffffff;border:1px solid #e2e8f0;border-radius:12px;">
      <p style="margin:0 0 4px;font-size:12px;font-weight:600;color:#2563eb;letter-spacing:0.04em;">FOCUSFLOW REMINDER</p>
      <h1 style="margin:0 0 12px;font-size:20px;line-height:1.3;color:#0f172a;">${safeTitle}</h1>
      <p style="margin:0 0 12px;font-size:14px;color:#475569;">Hi ${safeName}, it is time to focus on this task.</p>
      <p style="margin:0 0 14px;font-size:13px;color:#334155;">
        <strong>Priority:</strong> ${safePriority}${
          reminder.estimatedMinutes
            ? ` &middot; <strong>Estimate:</strong> ${reminder.estimatedMinutes} min`
            : ""
        }
      </p>
      ${
        safeDescription
          ? `<p style="margin:0 0 16px;font-size:14px;line-height:1.6;color:#334155;">${safeDescription}</p>`
          : ""
      }
      ${pitfallsHtml}
      <div style="margin-top:20px;">
        <a href="${focusUrl}" style="display:inline-block;padding:10px 18px;background:#0f172a;color:#ffffff;text-decoration:none;border-radius:8px;font-size:13px;font-weight:600;">Start Focus Session</a>
      </div>
      <p style="margin:18px 0 0;font-size:12px;color:#64748b;">A calendar invite (.ics) is attached if you want to block this session on your calendar.</p>
    </div>
  `.trim();

  const text = [
    `FocusFlow Reminder: ${reminder.title}`,
    `Priority: ${reminder.priority}`,
    reminder.description ? `Notes: ${reminder.description}` : "",
    reminder.pitfallsToAvoid.length > 0
      ? `Mistakes to avoid:\n${reminder.pitfallsToAvoid.map((p) => `- ${p}`).join("\n")}`
      : "",
    `Start Focus Session: ${focusUrl}`,
  ]
    .filter(Boolean)
    .join("\n\n");

  const icsContent = buildTaskInviteIcs(
    {
      id: reminder.taskId,
      title: reminder.title,
      description: reminder.description,
      priority: reminder.priority,
      status: "TODO",
      dueDate: reminder.dueDate,
      reminderAt: reminder.reminderAt,
      estimatedMinutes: reminder.estimatedMinutes,
      pitfallsToAvoid: reminder.pitfallsToAvoid,
    },
    { timezone: reminder.timezone },
  );

  return {
    from: getFromAddress(),
    to: reminder.userEmail,
    subject: `[FocusFlow] Reminder: ${reminder.title}`,
    html,
    text,
    attachments: [
      {
        filename: "focusflow-task.ics",
        content: icsContent,
        contentType: "text/calendar; charset=utf-8; method=PUBLISH",
      },
    ],
  };
}

export async function processDueTaskReminders(
  deps: ReminderSchedulerDeps = {},
): Promise<{ sentCount: number; failedCount: number }> {
  const now = deps.now ? deps.now() : new Date();
  const listPending = deps.listPending ?? listPendingTaskReminders;
  const markSent = deps.markSent ?? markTaskReminderSentRepo;
  const transport = deps.transport ?? getEmailTransport();

  const dueReminders = await listPending(now);
  let sentCount = 0;
  let failedCount = 0;

  for (const reminder of dueReminders) {
    try {
      const mail = buildTaskReminderEmail(reminder);
      await transport.sendMail(mail);
      await markSent(reminder.taskId, new Date());
      sentCount += 1;
    } catch (error) {
      failedCount += 1;
      if (process.env.NODE_ENV !== "test") {
        console.error(
          `[FocusFlow Email Reminder] Failed to send reminder for task ${reminder.taskId}:`,
          error instanceof Error ? error.message : error,
        );
      }
    }
  }

  return { sentCount, failedCount };
}

function getLocalHourInTimezone(date: Date, timeZone: string): number {
  try {
    const formatted = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hour: "2-digit",
      hour12: false,
    }).format(date);
    const parsed = Number.parseInt(formatted, 10);
    return Number.isNaN(parsed) ? date.getUTCHours() : parsed % 24;
  } catch {
    return date.getUTCHours();
  }
}

export async function processDailyMorningBriefings(
  deps: DailyBriefingDeps = {},
): Promise<{ sentCount: number }> {
  const now = deps.now ? deps.now() : new Date();
  const listCandidates = deps.listCandidates ?? listUsersForDailyDigest;
  const listUserOpenTasks =
    deps.listUserOpenTasks ??
    (async (userId: string) => listCalendarTasksForUser(userId));
  const getPeakWindowLabel =
    deps.getPeakWindowLabel ??
    (async (userId: string, timezone: string) => {
      try {
        const profile = await getEnergyProfileService(userId, timezone);
        return profile.peakWindow?.label ?? null;
      } catch {
        return null;
      }
    });
  const markDigestSent = deps.markDigestSent ?? markDailyDigestSentRepo;
  const transport = deps.transport ?? getEmailTransport();

  const candidates = await listCandidates();
  let sentCount = 0;

  for (const candidate of candidates) {
    const tz = candidate.timezone || "UTC";
    const todayKey = formatLocalDate(now, tz);
    if (candidate.lastDigestSentDate === todayKey) {
      continue;
    }
    const localHour = getLocalHourInTimezone(now, tz);
    if (localHour !== candidate.dailyDigestHour) {
      continue;
    }

    try {
      const [openTasks, peakWindowLabel] = await Promise.all([
        listUserOpenTasks(candidate.userId),
        getPeakWindowLabel(candidate.userId, tz),
      ]);

      const topTasks = openTasks.slice(0, 6);
      const baseUrl = resolveAppBaseUrl();
      const safeName = escapeHtml(candidate.userName);
      const safePeak = peakWindowLabel
        ? escapeHtml(peakWindowLabel)
        : "Morning deep-work block";

      const taskListHtml =
        topTasks.length > 0
          ? `<ul style="margin:12px 0;padding-left:18px;font-size:14px;color:#1e293b;line-height:1.6;">
              ${topTasks
                .map(
                  (t) =>
                    `<li><strong>${escapeHtml(t.title)}</strong> (${escapeHtml(t.priority)})</li>`,
                )
                .join("")}
            </ul>`
          : `<p style="font-size:14px;color:#475569;">No open tasks yet — a clean slate to plan your top priority.</p>`;

      await transport.sendMail({
        from: getFromAddress(),
        to: candidate.userEmail,
        subject: `[FocusFlow] Morning Briefing — ${openTasks.length} open ${openTasks.length === 1 ? "task" : "tasks"}`,
        html: `
          <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:560px;margin:0 auto;padding:24px;color:#0f172a;background:#ffffff;border:1px solid #e2e8f0;border-radius:12px;">
            <p style="margin:0 0 4px;font-size:12px;font-weight:600;color:#2563eb;">MORNING BRIEFING</p>
            <h1 style="margin:0 0 10px;font-size:20px;">Good morning, ${safeName}</h1>
            <p style="margin:0 0 12px;font-size:14px;color:#475569;">Peak focus window: <strong>${safePeak}</strong></p>
            ${taskListHtml}
            <div style="margin-top:18px;">
              <a href="${baseUrl}/focus" style="display:inline-block;padding:10px 18px;background:#0f172a;color:#ffffff;text-decoration:none;border-radius:8px;font-size:13px;font-weight:600;">Open Focus Mode</a>
            </div>
          </div>
        `.trim(),
        text: `Good morning ${candidate.userName}! Peak focus window: ${peakWindowLabel || "Morning deep-work block"}. Open tasks: ${openTasks.length}. Start focusing: ${baseUrl}/focus`,
      });

      await markDigestSent(candidate.userId, todayKey);
      sentCount += 1;
    } catch (error) {
      if (process.env.NODE_ENV !== "test") {
        console.error(
          `[FocusFlow Morning Briefing] Failed for user ${candidate.userId}:`,
          error instanceof Error ? error.message : error,
        );
      }
    }
  }

  return { sentCount };
}

export type EmailReminderJobPayload =
  | {
      kind: "task_reminders_sweep";
      scheduledAt?: string;
    }
  | {
      kind: "daily_briefings_sweep";
      scheduledAt?: string;
    };

export async function handleEmailReminderJob(
  payload: EmailReminderJobPayload,
): Promise<void> {
  if (payload.kind === "task_reminders_sweep") {
    await processDueTaskReminders();
    return;
  }

  if (payload.kind === "daily_briefings_sweep") {
    await processDailyMorningBriefings();
  }
}

export function registerEmailReminderWorker(): void {
  registerQueueWorker<EmailReminderJobPayload>(
    QUEUE_NAMES.EMAIL_REMINDER,
    async (jobs) => {
      for (const job of jobs) {
        await handleEmailReminderJob(job.data);
      }
    },
  );
}

let activeCronTask: ScheduledTask | null = null;
let isTickRunning = false;

export function startEmailReminderScheduler(): void {
  if (process.env.NODE_ENV === "test" || activeCronTask) {
    return;
  }

  activeCronTask = cron.schedule("* * * * *", async () => {
    if (isTickRunning) return;
    isTickRunning = true;
    try {
      const scheduledAt = new Date().toISOString();
      if (isQueueReady()) {
        await enqueueJob<EmailReminderJobPayload>(
          QUEUE_NAMES.EMAIL_REMINDER,
          { kind: "task_reminders_sweep", scheduledAt },
          { singletonKey: "reminders-sweep", singletonSeconds: 50 },
        );
        await enqueueJob<EmailReminderJobPayload>(
          QUEUE_NAMES.EMAIL_REMINDER,
          { kind: "daily_briefings_sweep", scheduledAt },
          { singletonKey: "briefings-sweep", singletonSeconds: 50 },
        );
      } else {
        await processDueTaskReminders();
        await processDailyMorningBriefings();
      }
    } catch (error) {
      console.error(
        "[FocusFlow Reminder Scheduler] Tick failed:",
        error instanceof Error ? error.message : error,
      );
    } finally {
      isTickRunning = false;
    }
  });
}

export function stopEmailReminderScheduler(): void {
  if (activeCronTask) {
    activeCronTask.stop();
    activeCronTask = null;
  }
}
