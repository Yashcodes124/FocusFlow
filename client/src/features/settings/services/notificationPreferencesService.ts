import { apiClient } from "../../../lib/api";

export interface NotificationPreferences {
  calendarFeedToken: string;
  emailRemindersEnabled: boolean;
  dailyDigestHour: number;
  timezone: string;
  smtpConfigured: boolean;
}

export interface UpdateNotificationPreferencesPayload {
  emailRemindersEnabled?: boolean;
  dailyDigestHour?: number;
  timezone?: string;
}

export const notificationPreferencesService = {
  async get(): Promise<NotificationPreferences> {
    const res = await apiClient.get<{
      success: true;
      data: NotificationPreferences;
    }>("/users/me/notifications");
    return res.data.data;
  },

  async update(
    payload: UpdateNotificationPreferencesPayload,
  ): Promise<NotificationPreferences> {
    const res = await apiClient.patch<{
      success: true;
      data: NotificationPreferences;
    }>("/users/me/notifications", payload);
    return res.data.data;
  },

  async rotateFeedToken(): Promise<NotificationPreferences> {
    const res = await apiClient.post<{
      success: true;
      data: NotificationPreferences;
    }>("/users/me/notifications/rotate-token");
    return res.data.data;
  },
};
