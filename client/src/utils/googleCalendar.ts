export interface GoogleCalendarTaskInput {
  title: string;
  description?: string | null;
  priority?: string;
  dueDate?: string | null;
  reminderAt?: string | null;
  reminderTime?: string | null;
  estimatedMinutes?: number | null;
  pitfallsToAvoid?: string[];
  taskId?: string;
}

function formatGoogleUtcStamp(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${date.getUTCFullYear()}` +
    `${pad(date.getUTCMonth() + 1)}` +
    `${pad(date.getUTCDate())}T` +
    `${pad(date.getUTCHours())}` +
    `${pad(date.getUTCMinutes())}` +
    `${pad(date.getUTCSeconds())}Z`
  );
}

function resolveStartDate(input: GoogleCalendarTaskInput, now: Date): Date {
  const reminderRaw = input.reminderAt || input.reminderTime;
  if (reminderRaw) {
    const parsed = new Date(reminderRaw);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed;
    }
  }

  if (input.dueDate) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(input.dueDate)) {
      const [y, m, d] = input.dueDate.split("-").map(Number);
      const localMorning = new Date(y!, (m ?? 1) - 1, d!, 9, 0, 0, 0);
      if (!Number.isNaN(localMorning.getTime())) {
        return localMorning;
      }
    } else {
      const parsed = new Date(input.dueDate);
      if (!Number.isNaN(parsed.getTime())) {
        return parsed;
      }
    }
  }

  // Default to the next clean 15-minute slot from now
  const ms = 15 * 60 * 1000;
  return new Date(Math.ceil(now.getTime() / ms) * ms);
}

function formatPriorityLabel(priority?: string): string | null {
  if (!priority) return null;
  switch (priority.toUpperCase()) {
    case "HIGH":
      return "High";
    case "MEDIUM":
      return "Medium";
    case "LOW":
      return "Low";
    default:
      return priority;
  }
}

/**
 * Builds a 1-click "Subscribe in Google Calendar" URL for a personal iCal feed.
 */
export function buildGoogleCalendarSubscribeUrl(feedUrl: string): string {
  const trimmed = feedUrl.trim();
  if (!trimmed) return "https://calendar.google.com/calendar/r";
  const normalized = trimmed.replace(/^https?:\/\//i, "webcal://");
  return `https://calendar.google.com/calendar/r?cid=${encodeURIComponent(normalized)}`;
}

/**
 * Builds a 1-click "Add to Google Calendar" event template URL for a FocusFlow task.
 */
export function buildGoogleCalendarEventUrl(
  input: GoogleCalendarTaskInput,
  options?: { appOrigin?: string; now?: Date },
): string {
  const now = options?.now ?? new Date();
  const start = resolveStartDate(input, now);
  const durationMinutes =
    input.estimatedMinutes && input.estimatedMinutes > 0
      ? Math.min(480, Math.round(input.estimatedMinutes))
      : 30;
  const end = new Date(start.getTime() + durationMinutes * 60 * 1000);

  const details: string[] = [];
  const priorityLabel = formatPriorityLabel(input.priority);
  if (priorityLabel) {
    details.push(`Priority: ${priorityLabel}`);
  }
  if (input.description?.trim()) {
    details.push(input.description.trim());
  }
  if (input.pitfallsToAvoid && input.pitfallsToAvoid.length > 0) {
    details.push(
      `Keep in mind:\n${input.pitfallsToAvoid.map((item) => `- ${item}`).join("\n")}`,
    );
  }
  if (input.taskId && options?.appOrigin) {
    const cleanOrigin = options.appOrigin.replace(/\/+$/, "");
    details.push(
      `Open Focus Session: ${cleanOrigin}/focus?taskId=${encodeURIComponent(input.taskId)}`,
    );
  }

  const params = new URLSearchParams({
    action: "TEMPLATE",
    text: input.title.trim() || "FocusFlow Session",
    dates: `${formatGoogleUtcStamp(start)}/${formatGoogleUtcStamp(end)}`,
  });

  if (details.length > 0) {
    params.set("details", details.join("\n\n"));
  }

  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}
