import { apiClient } from "../../../lib/api";
import type {
  ActiveFocusSessionDTO,
  InterruptionSource,
} from "../../../../../shared/types/focus";

export interface ApiKeySummary {
  id: string;
  name: string;
  keyPrefix: string;
  scopes: string[];
  hasWebhookSecret: boolean;
  lastUsedAt: string | null;
  createdAt: string;
}

export interface CreatedApiKey extends ApiKeySummary {
  rawKey: string;
  webhookSecret: string | null;
}

export interface CompanionQrData {
  companionUrl: string;
  qrDataUrl: string;
  expiresAt: string;
}

export interface CompanionCapacitySummary {
  utilizationPct: number;
  completedTodayMinutes: number;
  dailyBudgetMinutes: number;
}

export interface CompanionTaskSummary {
  id: string;
  title: string;
}

export interface CompanionState {
  activeSession: ActiveFocusSessionDTO | null;
  todayCapacity: CompanionCapacitySummary;
  openTodayTasks: CompanionTaskSummary[];
}

export interface CompanionPausePayload {
  source?: InterruptionSource;
  note?: string | null;
  stoppedAt?: string;
  nextMicroStep?: string;
  referenceUrl?: string | null;
}

export interface CompanionQuickCapturePayload {
  title: string;
  priority?: "LOW" | "MEDIUM" | "HIGH";
}

export interface CompanionQuickCaptureResult {
  id: string;
  title: string;
  priority: "LOW" | "MEDIUM" | "HIGH";
  status: string;
  dueDate: string | null;
}

export class CompanionApiError extends Error {
  status: number;
  code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = "CompanionApiError";
    this.status = status;
    this.code = code;
  }
}

const API_BASE = (import.meta.env.VITE_API_URL || "/api").replace(/\/+$/, "");

/**
 * Standalone fetch helper for scoped Mobile Focus Companion endpoints.
 * Sends ONLY `X-Companion-Token` and never touches workspace JWT state or
 * global 401 logout interceptors.
 */
async function companionRequest<T>(
  path: string,
  token: string,
  init?: RequestInit,
): Promise<T> {
  const headers = new Headers(init?.headers);
  headers.set("X-Companion-Token", token);
  headers.set("Accept", "application/json");
  if (init?.body !== undefined && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  const response = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers,
  });

  let payload:
    | { success?: boolean; data?: T; message?: string; code?: string }
    | null;
  try {
    payload = (await response.json()) as {
      success?: boolean;
      data?: T;
      message?: string;
      code?: string;
    };
  } catch {
    payload = null;
  }

  if (!response.ok || !payload?.success) {
    throw new CompanionApiError(
      payload?.message ||
        (response.status === 401
          ? "Companion link is invalid or expired."
          : "Request failed."),
      response.status,
      payload?.code,
    );
  }

  return payload.data as T;
}

export const integrationsService = {
  // ── API Keys (Authenticated User JWT) ────────────────────────────────────
  async listApiKeys(): Promise<ApiKeySummary[]> {
    const res = await apiClient.get<{ success: true; data: ApiKeySummary[] }>(
      "/api-keys",
    );
    return res.data.data;
  },

  async createApiKey(
    name: string,
    options?: { scopes?: string[]; generateWebhookSecret?: boolean },
  ): Promise<CreatedApiKey> {
    const res = await apiClient.post<{ success: true; data: CreatedApiKey }>(
      "/api-keys",
      {
        name,
        ...(options?.scopes ? { scopes: options.scopes } : {}),
        generateWebhookSecret: options?.generateWebhookSecret ?? true,
      },
    );
    return res.data.data;
  },

  async revokeApiKey(id: string): Promise<{ id: string; revoked: boolean }> {
    const res = await apiClient.delete<{
      success: true;
      data: { id: string; revoked: boolean };
    }>(`/api-keys/${id}`);
    return res.data.data;
  },

  // ── Mobile Focus Companion QR (Authenticated User JWT) ───────────────────
  async createCompanionQr(): Promise<CompanionQrData> {
    const res = await apiClient.post<{ success: true; data: CompanionQrData }>(
      "/companion/session-qr",
    );
    return res.data.data;
  },

  // ── Mobile Focus Companion Actions (Scoped X-Companion-Token Only) ───────
  async getCompanionState(token: string): Promise<CompanionState> {
    return companionRequest<CompanionState>("/companion/state", token, {
      method: "GET",
    });
  },

  async companionPause(
    token: string,
    payload?: CompanionPausePayload,
  ): Promise<{ session: ActiveFocusSessionDTO }> {
    return companionRequest<{ session: ActiveFocusSessionDTO }>(
      "/companion/focus/pause",
      token,
      {
        method: "POST",
        body: JSON.stringify(payload ?? {}),
      },
    );
  },

  async companionResume(
    token: string,
  ): Promise<{ session: ActiveFocusSessionDTO }> {
    return companionRequest<{ session: ActiveFocusSessionDTO }>(
      "/companion/focus/resume",
      token,
      {
        method: "POST",
        body: JSON.stringify({}),
      },
    );
  },

  async companionComplete(
    token: string,
    payload?: { notes?: string | null },
  ): Promise<{ session: ActiveFocusSessionDTO }> {
    return companionRequest<{ session: ActiveFocusSessionDTO }>(
      "/companion/focus/complete",
      token,
      {
        method: "POST",
        body: JSON.stringify(payload ?? {}),
      },
    );
  },

  async companionQuickCapture(
    token: string,
    payload: CompanionQuickCapturePayload,
  ): Promise<CompanionQuickCaptureResult> {
    return companionRequest<CompanionQuickCaptureResult>(
      "/companion/quick-capture",
      token,
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
    );
  },
};
