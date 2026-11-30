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
