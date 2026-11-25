import ical, { ICalAlarmType, ICalCalendarMethod } from "ical-generator";
import { Errors } from "../lib/errors.js";
import {
  findUserByCalendarFeedToken,
  listCalendarFocusSessionsForUser,
  listCalendarTasksForUser,
} from "../repositories/notificationPreferences.repository.js";
import { findTaskByIdAndUser } from "../repositories/task.repository.js";

export interface CalendarTaskInput {
  id: string;
  title: string;
  description?: string | null;
  priority: "LOW" | "MEDIUM" | "HIGH";
  status: "TODO" | "IN_PROGRESS" | "COMPLETED";
  dueDate?: Date | string | null;
  reminderAt?: Date | string | null;
  estimatedMinutes?: number | null;
  calendarReminderOptIn?: boolean;
  pitfallsToAvoid?: string[] | null;
}

export interface CalendarFocusBlockInput {
  id: string;
  sessionType: "FOCUS" | "SHORT_BREAK" | "LONG_BREAK";
  status: "IN_PROGRESS" | "COMPLETED" | "CANCELLED";
  plannedMinutes: number;
  startedAt: Date | string;
  endedAt?: Date | string | null;
  taskTitle?: string | null;
}

function toValidDate(value: Date | string | null | undefined): Date | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function resolveAppBaseUrl(): string {
  const configured = process.env.APP_BASE_URL?.trim();
  if (configured && /^https?:\/\//i.test(configured)) {
    return configured.replace(/\/+$/, "");
  }
  return "http://localhost:3000";
}

function buildTaskEventDescription(task: CalendarTaskInput): string {
  const lines: string[] = [];
  if (task.description?.trim()) {
    lines.push(task.description.trim());
  }
  lines.push(`Priority: ${task.priority}`);
  if (task.estimatedMinutes) {
    lines.push(`Estimated focus time: ${task.estimatedMinutes} min`);
  }
  const pitfalls = Array.isArray(task.pitfallsToAvoid)
    ? task.pitfallsToAvoid.filter((item) => item.trim().length > 0)
    : [];
  if (pitfalls.length > 0) {
    lines.push("");
    lines.push("Mistakes to avoid:");
    for (const pitfall of pitfalls) {
      lines.push(`- ${pitfall}`);
    }
  }
  lines.push("");
  lines.push(`Start Focus Session: ${resolveAppBaseUrl()}/focus?taskId=${task.id}`);
  return lines.join("\n");
}

function sanitizeIcsFileName(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return `${slug || "focusflow-task"}.ics`;
}

/**
 * Builds a single-event `.ics` calendar invite for a task or Pomodoro block
 * with a 15-minute VALARM display alert.
 */
export function buildTaskInviteIcs(
  task: CalendarTaskInput,
  options?: { timezone?: string; fallbackStart?: Date },
): string {
  const timezone = options?.timezone || "UTC";
  const calendar = ical({
    name: `FocusFlow — ${task.title}`,
    prodId: { company: "FocusFlow", product: "Smart Calendar", language: "EN" },
    method: ICalCalendarMethod.PUBLISH,
    timezone,
  });

  const start =
    toValidDate(task.reminderAt) ??
    toValidDate(task.dueDate) ??
    options?.fallbackStart ??
    new Date(Date.now() + 60 * 60 * 1000);

  const durationMinutes =
    task.estimatedMinutes && task.estimatedMinutes > 0
      ? task.estimatedMinutes
      : 25;
  const end = new Date(start.getTime() + durationMinutes * 60 * 1000);

  const event = calendar.createEvent({
    id: `task-${task.id}@focusflow.app`,
    start,
    end,
    summary: `[FocusFlow] ${task.title}`,
    description: buildTaskEventDescription(task),
    url: `${resolveAppBaseUrl()}/focus?taskId=${task.id}`,
  });

  event.createAlarm({
    type: ICalAlarmType.display,
    triggerBefore: 900, // 15 minutes before
    description: `Upcoming FocusFlow task: ${task.title}`,
  });

  return calendar.toString();
}

/**
 * Builds a live subscribable iCal feed (`VCALENDAR`) containing pending tasks
 * with due dates or reminders and deep-work focus blocks, each equipped with a
 * 15-minute VALARM reminder.
 */
export function buildUserCalendarFeedIcs(params: {
  userName: string;
  timezone?: string;
  tasks: CalendarTaskInput[];
  focusSessions?: CalendarFocusBlockInput[];
}): string {
  const timezone = params.timezone || "UTC";
  const calendar = ical({
    name: `FocusFlow — ${params.userName}`,
    description:
      "Live FocusFlow tasks, reminders, and scheduled deep-work blocks",
    prodId: { company: "FocusFlow", product: "Calendar Feed", language: "EN" },
    method: ICalCalendarMethod.PUBLISH,
    timezone,
    ttl: 900,
  });

  for (const task of params.tasks) {
    if (task.status === "COMPLETED") continue;
    const start = toValidDate(task.reminderAt) ?? toValidDate(task.dueDate);
    if (!start) continue;

    const durationMinutes =
      task.estimatedMinutes && task.estimatedMinutes > 0
        ? task.estimatedMinutes
        : 30;
    const end = new Date(start.getTime() + durationMinutes * 60 * 1000);

    const event = calendar.createEvent({
      id: `task-${task.id}@focusflow.app`,
      start,
      end,
      summary: `[Task · ${task.priority}] ${task.title}`,
      description: buildTaskEventDescription(task),
      url: `${resolveAppBaseUrl()}/focus?taskId=${task.id}`,
    });

    event.createAlarm({
      type: ICalAlarmType.display,
      triggerBefore: 900, // 15 minutes before
      description: `Reminder: ${task.title}`,
    });
  }

  for (const session of params.focusSessions ?? []) {
    if (session.sessionType !== "FOCUS" || session.status === "CANCELLED") {
      continue;
    }
    const start = toValidDate(session.startedAt);
    if (!start) continue;
    const end =
      toValidDate(session.endedAt) ??
      new Date(start.getTime() + Math.max(1, session.plannedMinutes) * 60 * 1000);

    const summary = session.taskTitle
      ? `Deep Work: ${session.taskTitle}`
      : `Deep Work Block (${session.plannedMinutes}m)`;

    const event = calendar.createEvent({
      id: `focus-${session.id}@focusflow.app`,
      start,
      end,
      summary,
      description: `FocusFlow Pomodoro deep-work block (${session.plannedMinutes}m).`,
      url: `${resolveAppBaseUrl()}/focus`,
    });

    event.createAlarm({
      type: ICalAlarmType.display,
      triggerBefore: 900,
      description: `Deep-work block starting soon: ${summary}`,
    });
  }

  return calendar.toString();
}

export const getCalendarFeedByTokenService = async (
  rawToken: string,
): Promise<string> => {
  const token = rawToken.replace(/\.ics$/i, "").trim();
  if (!/^[a-f0-9]{48}$/i.test(token)) {
    throw Errors.notFound("Calendar feed not found");
  }

  const owner = await findUserByCalendarFeedToken(token);
  if (!owner) {
    throw Errors.notFound("Calendar feed not found");
  }

  const [pendingTasks, sessions] = await Promise.all([
    listCalendarTasksForUser(owner.userId),
    listCalendarFocusSessionsForUser(owner.userId),
  ]);

  return buildUserCalendarFeedIcs({
    userName: owner.userName,
    timezone: owner.timezone,
    tasks: pendingTasks,
    focusSessions: sessions,
  });
};

export const getTaskInviteIcsService = async (
  taskId: string,
  userId: string,
): Promise<{ fileName: string; icsContent: string }> => {
  const task = await findTaskByIdAndUser(taskId, userId);
  if (!task) {
    throw Errors.notFound("Task not found");
  }

  return {
    fileName: sanitizeIcsFileName(task.title),
    icsContent: buildTaskInviteIcs(task),
  };
};
