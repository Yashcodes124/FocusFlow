import { isAxiosError } from "axios";
import { apiClient } from "../../../lib/api";
import { getBrowserTimezone } from "../../../utils/dates";
import type { FocusMode } from "../../../utils/focusTimer";
import type {
  ActiveFocusSessionDTO,
  FocusInterruptionDTO,
  FocusSessionState,
  FocusSseEvent,
  InterruptionSource,
  TaskContextSnapshotDTO,
} from "../../../../../shared/types/focus";

export type {
  ActiveFocusSessionDTO,
  FocusInterruptionDTO,
  FocusSessionState,
  FocusSseEvent,
  InterruptionSource,
  TaskContextSnapshotDTO,
};

export type ApiFocusMode = "focus" | "short_break" | "long_break";

export function toApiFocusMode(mode: FocusMode): ApiFocusMode {
  switch (mode) {
    case "SHORT_BREAK":
      return "short_break";
    case "LONG_BREAK":
      return "long_break";
    case "FOCUS":
    default:
      return "focus";
  }
}

export interface FocusSessionRecord {
  id: string;
  userId: string;
  taskId: string | null;
  taskTitle: string | null;
  sessionType: FocusMode;
  status: "IN_PROGRESS" | "COMPLETED" | "CANCELLED";
  state?: FocusSessionState;
  plannedMinutes: number;
  actualSeconds: number;
  startedAt: string;
  endedAt: string | null;
  notes: string | null;
}

export interface FocusOverview {
  todayFocusMinutes: number;
  todayFocusSeconds: number;
  todayCompletedSessions: number;
  weeklyFocusMinutes: number;
  dailyHistory: Array<{ date: string; focusMinutes: number; sessions: number }>;
  recentSessions: FocusSessionRecord[];
}

export type TimerSyncStatus =
  | "IDLE"
  | "RUNNING"
  | "PAUSED"
  | "COMPLETED"
  | "CANCELLED";

export interface TimerSnapshot {
  sessionId: string | null;
  taskId: string | null;
  taskTitle?: string | null;
  sessionType?: FocusMode;
  status: TimerSyncStatus;
  endTime: string | null;
  remainingSeconds: number;
  plannedSeconds?: number;
  updatedAt: string;
  clientId?: string | null;
}

export interface StartSessionPayload {
  taskId?: string | null;
  mode: ApiFocusMode;
  plannedDurationSec: number;
  notes?: string | null;
  clientId?: string | null;
}

export interface InterruptionPayload {
  source: InterruptionSource;
  note?: string | null;
}

export interface ContextSnapshotPayload {
  stoppedAt: string;
  nextMicroStep: string;
  referenceUrl?: string | null;
}

export interface PauseSessionPayload {
  interruption?: InterruptionPayload;
  contextSnapshot?: ContextSnapshotPayload;
  clientId?: string | null;
}

export interface CompleteSessionPayload {
  contextSnapshot?: ContextSnapshotPayload;
  notes?: string | null;
  clientId?: string | null;
}

export interface AbandonSessionPayload {
  interruption?: InterruptionPayload;
  contextSnapshot?: ContextSnapshotPayload;
  notes?: string | null;
  clientId?: string | null;
}

export interface PauseSessionResult {
  session: ActiveFocusSessionDTO;
  interruption: FocusInterruptionDTO | null;
  contextSnapshot: TaskContextSnapshotDTO | null;
}

export interface CompleteSessionResult {
  session: ActiveFocusSessionDTO;
  contextSnapshot: TaskContextSnapshotDTO | null;
}

export interface AbandonSessionResult {
  session: ActiveFocusSessionDTO;
  interruption: FocusInterruptionDTO | null;
  contextSnapshot: TaskContextSnapshotDTO | null;
}

export interface CompanionSessionQr {
  companionUrl: string;
  qrDataUrl: string;
  expiresAt: string;
}

export function extractActiveSessionConflict(
  error: unknown,
): ActiveFocusSessionDTO | null {
  if (
    isAxiosError<{ activeSession?: ActiveFocusSessionDTO }>(error) &&
    error.response?.status === 409 &&
    error.response.data?.activeSession
  ) {
    return error.response.data.activeSession;
  }
  return null;
}

export const focusService = {
  async getOverview(): Promise<FocusOverview> {
    const res = await apiClient.get<{ success: true; data: FocusOverview }>(
      "/focus/overview",
      { params: { timezone: getBrowserTimezone() } },
    );
    return res.data.data;
  },

  async issueStreamTicket(): Promise<{
    ticket: string;
    expiresInSeconds: number;
  }> {
    const res = await apiClient.post<{
      success: true;
      data: { ticket: string; expiresInSeconds: number };
    }>("/focus/stream-ticket");
    return res.data.data;
  },

  async getActiveSession(): Promise<ActiveFocusSessionDTO | null> {
    const res = await apiClient.get<{
      success: true;
      data: { session: ActiveFocusSessionDTO | null };
      session: ActiveFocusSessionDTO | null;
    }>("/focus/active");
    return res.data.data?.session ?? res.data.session ?? null;
  },

  async startSession(
    payload: StartSessionPayload,
  ): Promise<ActiveFocusSessionDTO> {
    const res = await apiClient.post<{
      success: true;
      data: { session: ActiveFocusSessionDTO };
      session: ActiveFocusSessionDTO;
    }>("/focus/sessions/start", payload);
    return res.data.data?.session ?? res.data.session;
  },

  async pauseSession(
    id: string,
    payload: PauseSessionPayload = {},
  ): Promise<PauseSessionResult> {
    const res = await apiClient.post<{
      success: true;
      data: PauseSessionResult;
    }>(`/focus/sessions/${id}/pause`, payload);
    return res.data.data;
  },

  async resumeSession(
    id: string,
    clientId?: string | null,
  ): Promise<ActiveFocusSessionDTO> {
    const res = await apiClient.post<{
      success: true;
      data: { session: ActiveFocusSessionDTO };
      session: ActiveFocusSessionDTO;
    }>(`/focus/sessions/${id}/resume`, clientId ? { clientId } : {});
    return res.data.data?.session ?? res.data.session;
  },

  async completeSession(
    id: string,
    payload: CompleteSessionPayload = {},
  ): Promise<CompleteSessionResult> {
    const res = await apiClient.post<{
      success: true;
      data: CompleteSessionResult;
    }>(`/focus/sessions/${id}/complete`, payload);
    return res.data.data;
  },

  async abandonSession(
    id: string,
    payload: AbandonSessionPayload = {},
  ): Promise<AbandonSessionResult> {
    const res = await apiClient.post<{
      success: true;
      data: AbandonSessionResult;
    }>(`/focus/sessions/${id}/abandon`, payload);
    return res.data.data;
  },

  async getLatestTaskContext(
    taskId: string,
  ): Promise<TaskContextSnapshotDTO | null> {
    const res = await apiClient.get<{
      success: true;
      data: { snapshot: TaskContextSnapshotDTO | null };
      snapshot: TaskContextSnapshotDTO | null;
    }>(`/focus/tasks/${taskId}/latest-context`);
    return res.data.data?.snapshot ?? res.data.snapshot ?? null;
  },

  async createCompanionSessionQr(): Promise<CompanionSessionQr> {
    const res = await apiClient.post<{
      success: true;
      data: CompanionSessionQr;
    }>("/companion/session-qr");
    return res.data.data;
  },
};
