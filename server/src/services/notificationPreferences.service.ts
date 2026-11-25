import { z } from "zod";
import { findUserById } from "../repositories/user.repository.js";
import {
  getOrCreateNotificationPreferences,
  rotateCalendarFeedTokenRepo,
  updateNotificationPreferencesRepo,
} from "../repositories/notificationPreferences.repository.js";

export const updateNotificationPreferencesSchema = z.object({
  emailRemindersEnabled: z.boolean().optional(),
  dailyDigestHour: z.coerce.number().int().min(0).max(23).optional(),
  timezone: z.string().trim().min(1).max(64).optional(),
});

export type UpdateNotificationPreferencesInput = z.infer<
  typeof updateNotificationPreferencesSchema
>;

export const getNotificationPreferencesService = async (userId: string) => {
  const user = await findUserById(userId);
  const prefs = await getOrCreateNotificationPreferences(
    userId,
    user?.timezone ?? "UTC",
  );
  return {
    calendarFeedToken: prefs.calendarFeedToken,
    emailRemindersEnabled: prefs.emailRemindersEnabled,
    dailyDigestHour: prefs.dailyDigestHour,
    timezone: prefs.timezone,
    smtpConfigured: Boolean(
      process.env.SMTP_HOST?.trim() &&
        process.env.SMTP_USER?.trim() &&
        process.env.SMTP_PASS?.trim(),
    ),
  };
};

export const updateNotificationPreferencesService = async (
  userId: string,
  input: UpdateNotificationPreferencesInput,
) => {
  const updated = await updateNotificationPreferencesRepo(userId, input);
  return {
    calendarFeedToken: updated.calendarFeedToken,
    emailRemindersEnabled: updated.emailRemindersEnabled,
    dailyDigestHour: updated.dailyDigestHour,
    timezone: updated.timezone,
    smtpConfigured: Boolean(
      process.env.SMTP_HOST?.trim() &&
        process.env.SMTP_USER?.trim() &&
        process.env.SMTP_PASS?.trim(),
    ),
  };
};

export const rotateCalendarFeedTokenService = async (userId: string) => {
  const updated = await rotateCalendarFeedTokenRepo(userId);
  return {
    calendarFeedToken: updated.calendarFeedToken,
    emailRemindersEnabled: updated.emailRemindersEnabled,
    dailyDigestHour: updated.dailyDigestHour,
    timezone: updated.timezone,
    smtpConfigured: Boolean(
      process.env.SMTP_HOST?.trim() &&
        process.env.SMTP_USER?.trim() &&
        process.env.SMTP_PASS?.trim(),
    ),
  };
};
