import { apiClient } from "../../../lib/api";

export type AssistantEntityType =
  | "tasks"
  | "habits"
  | "notes"
  | "categories"
  | "tags"
  | "focus"
  | "dashboard";

export interface AssistantHistoryMessage {
  role: "user" | "assistant";
  text: string;
}

export interface AssistantActionRecord {
  tool: string;
  entity: AssistantEntityType;
  mutated: boolean;
  status: "ok" | "error";
  summary: string;
}

export interface AssistantRequestPayload {
  message: string;
  history?: AssistantHistoryMessage[];
  timezone?: string;
  currentRoute?: string;
}

export interface AssistantResponsePayload {
  reply: string;
  model: string;
  actions: AssistantActionRecord[];
  mutatedEntities: AssistantEntityType[];
}

function getBrowserTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

export const assistantService = {
  async sendCommand(
    payload: Omit<AssistantRequestPayload, "timezone"> & { timezone?: string },
  ): Promise<AssistantResponsePayload> {
    const res = await apiClient.post<{
      success: boolean;
      data: AssistantResponsePayload;
    }>(
      "/ai/assistant",
      {
        message: payload.message,
        history: payload.history ?? [],
        timezone: payload.timezone || getBrowserTimezone(),
        currentRoute: payload.currentRoute,
      },
      { timeout: 35000 },
    );

    return res.data.data;
  },
};
