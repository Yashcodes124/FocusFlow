import crypto from "node:crypto";
import { and, asc, eq, isNotNull, isNull, lte, ne } from "drizzle-orm";
import { db } from "../../../src/db/index.js";
import {
  focusSessions,
  tasks,
  userNotificationPreferences,
  users,
} from "../../../src/db/schema.js";

export type NotificationPreferencesRow =
  typeof userNotificationPreferences.$inferSelect;

export interface PendingTaskReminderRecord {
  taskId: string;
  userId: string;
  userName: string;
  userEmail: string;
  timezone: string;
  title: string;
  description: string | null;
  priority: "LOW" | "MEDIUM" | "HIGH";
  dueDate: Date | null;
  reminderAt: Date;
  estimatedMinutes: number | null;
  pitfallsToAvoid: string[];
}

export interface DailyDigestCandidate {
  userId: string;
  userName: string;
  userEmail: string;
  dailyDigestHour: number;
  timezone: string;
  lastDigestSentDate: string | null;
}

export function generateCalendarFeedToken(): string {
  return crypto.randomBytes(24).toString("hex");
}

export const getOrCreateNotificationPreferences = async (
  userId: string,
  fallbackTimezone = "UTC",
): Promise<NotificationPreferencesRow> => {
  const existing = await db
    .select()
    .from(userNotificationPreferences)
    .where(eq(userNotificationPreferences.userId, userId))
    .limit(1);

  if (existing[0]) {
    return existing[0];
  }

  const inserted = await db
    .insert(userNotificationPreferences)
    .values({
      userId,
      calendarFeedToken: generateCalendarFeedToken(),
      emailRemindersEnabled: true,
      dailyDigestHour: 8,
      timezone: fallbackTimezone || "UTC",
    })
    .onConflictDoNothing()
    .returning();

  if (inserted[0]) {
    return inserted[0];
  }

  const retry = await db
    .select()
    .from(userNotificationPreferences)
    .where(eq(userNotificationPreferences.userId, userId))
    .limit(1);

  return retry[0]!;
};

export const updateNotificationPreferencesRepo = async (
  userId: string,
  data: {
    emailRemindersEnabled?: boolean;
    dailyDigestHour?: number;
    timezone?: string;
  },
): Promise<NotificationPreferencesRow> => {
  await getOrCreateNotificationPreferences(userId, data.timezone);
  const rows = await db
    .update(userNotificationPreferences)
    .set({
      ...data,
      updatedAt: new Date(),
    })
    .where(eq(userNotificationPreferences.userId, userId))
    .returning();
  return rows[0]!;
};

export const rotateCalendarFeedTokenRepo = async (
  userId: string,
): Promise<NotificationPreferencesRow> => {
  await getOrCreateNotificationPreferences(userId);
  const rows = await db
    .update(userNotificationPreferences)
    .set({
      calendarFeedToken: generateCalendarFeedToken(),
      updatedAt: new Date(),
    })
    .where(eq(userNotificationPreferences.userId, userId))
    .returning();
  return rows[0]!;
};

export const findUserByCalendarFeedToken = async (
  token: string,
): Promise<{
  userId: string;
  userName: string;
  timezone: string;
} | null> => {
  const rows = await db
    .select({
      userId: userNotificationPreferences.userId,
      userName: users.name,
      timezone: userNotificationPreferences.timezone,
    })
    .from(userNotificationPreferences)
    .innerJoin(users, eq(userNotificationPreferences.userId, users.id))
    .where(eq(userNotificationPreferences.calendarFeedToken, token))
    .limit(1);

  return rows[0] ?? null;
};

export const listCalendarTasksForUser = async (userId: string) => {
  return db
    .select()
    .from(tasks)
    .where(and(eq(tasks.userId, userId), ne(tasks.status, "COMPLETED")))
    .orderBy(asc(tasks.dueDate), asc(tasks.reminderAt));
};

export const listCalendarFocusSessionsForUser = async (userId: string) => {
  return db
    .select({
      id: focusSessions.id,
      sessionType: focusSessions.sessionType,
      status: focusSessions.status,
      plannedMinutes: focusSessions.plannedMinutes,
      startedAt: focusSessions.startedAt,
      endedAt: focusSessions.endedAt,
      taskTitle: tasks.title,
    })
    .from(focusSessions)
    .leftJoin(tasks, eq(focusSessions.taskId, tasks.id))
    .where(eq(focusSessions.userId, userId))
    .orderBy(asc(focusSessions.startedAt))
    .limit(40);
};

export const listPendingTaskReminders = async (
  now = new Date(),
): Promise<PendingTaskReminderRecord[]> => {
  const rows = await db
    .select({
      taskId: tasks.id,
      userId: tasks.userId,
      userName: users.name,
      userEmail: users.email,
      prefTimezone: userNotificationPreferences.timezone,
      userTimezone: users.timezone,
      emailRemindersEnabled: userNotificationPreferences.emailRemindersEnabled,
      title: tasks.title,
      description: tasks.description,
      priority: tasks.priority,
      dueDate: tasks.dueDate,
      reminderAt: tasks.reminderAt,
      estimatedMinutes: tasks.estimatedMinutes,
      pitfallsToAvoid: tasks.pitfallsToAvoid,
      emailReminderOptIn: tasks.emailReminderOptIn,
    })
    .from(tasks)
    .innerJoin(users, eq(tasks.userId, users.id))
    .leftJoin(
      userNotificationPreferences,
      eq(userNotificationPreferences.userId, users.id),
    )
    .where(
      and(
        isNotNull(tasks.reminderAt),
        lte(tasks.reminderAt, now),
        isNull(tasks.reminderSentAt),
        ne(tasks.status, "COMPLETED"),
        eq(tasks.emailReminderOptIn, true),
      ),
    )
    .limit(50);

  return rows
    .filter((row) => row.emailRemindersEnabled !== false && row.reminderAt)
    .map((row) => ({
      taskId: row.taskId,
      userId: row.userId,
      userName: row.userName,
      userEmail: row.userEmail,
      timezone: row.prefTimezone || row.userTimezone || "UTC",
      title: row.title,
      description: row.description,
      priority: row.priority,
      dueDate: row.dueDate,
      reminderAt: row.reminderAt!,
      estimatedMinutes: row.estimatedMinutes,
      pitfallsToAvoid: Array.isArray(row.pitfallsToAvoid)
        ? row.pitfallsToAvoid
        : [],
    }));
};

export const markTaskReminderSentRepo = async (
  taskId: string,
  sentAt = new Date(),
): Promise<void> => {
  await db
    .update(tasks)
    .set({
      reminderSentAt: sentAt,
      updatedAt: sentAt,
    })
    .where(eq(tasks.id, taskId));
};

export const listUsersForDailyDigest = async (): Promise<
  DailyDigestCandidate[]
> => {
  const rows = await db
    .select({
      userId: userNotificationPreferences.userId,
      userName: users.name,
      userEmail: users.email,
      dailyDigestHour: userNotificationPreferences.dailyDigestHour,
      timezone: userNotificationPreferences.timezone,
      lastDigestSentDate: userNotificationPreferences.lastDigestSentDate,
    })
    .from(userNotificationPreferences)
    .innerJoin(users, eq(userNotificationPreferences.userId, users.id))
    .where(eq(userNotificationPreferences.emailRemindersEnabled, true));

  return rows;
};

export const markDailyDigestSentRepo = async (
  userId: string,
  dateKey: string,
): Promise<void> => {
  await db
    .update(userNotificationPreferences)
    .set({
      lastDigestSentDate: dateKey,
      updatedAt: new Date(),
    })
    .where(eq(userNotificationPreferences.userId, userId));
};
