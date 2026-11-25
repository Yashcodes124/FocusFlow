import { useEffect, useRef, useState } from "react";
import {
  focusService,
  type TimerSnapshot,
} from "../features/focus/services/focusService";
import { useToast } from "../context/toastContextValue";

const TAB_CLIENT_ID_KEY = "focusflow_tab_client_id";

export function getLocalTimerClientId(): string {
  try {
    const existing = sessionStorage.getItem(TAB_CLIENT_ID_KEY);
    if (existing) return existing;
    const generated =
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `tab-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    sessionStorage.setItem(TAB_CLIENT_ID_KEY, generated);
    return generated;
  } catch {
    return `tab-${Date.now()}`;
  }
}

export type TimerSyncConnectionState = "connecting" | "connected" | "reconnecting";

interface UseTimerSyncOptions {
  enabled?: boolean;
  onRemoteSnapshot: (snapshot: TimerSnapshot, isFromAnotherTab: boolean) => void;
}

/**
 * Connects to GET /api/focus/stream using native EventSource with short-lived
 * single-use stream tickets and exponential reconnect backoff.
 */
export function useTimerSync({
  enabled = true,
  onRemoteSnapshot,
}: UseTimerSyncOptions): {
  clientId: string;
  connectionState: TimerSyncConnectionState;
} {
  const toast = useToast();
  const [clientId] = useState<string>(() => getLocalTimerClientId());
  const [connectionState, setConnectionState] =
    useState<TimerSyncConnectionState>("connecting");

  const onRemoteSnapshotRef = useRef(onRemoteSnapshot);
  useEffect(() => {
    onRemoteSnapshotRef.current = onRemoteSnapshot;
  }, [onRemoteSnapshot]);

  const toastRef = useRef(toast);
  useEffect(() => {
    toastRef.current = toast;
  }, [toast]);

  const lastSnapshotKeyRef = useRef<string>("");

  useEffect(() => {
    if (!enabled || typeof EventSource === "undefined") {
      return;
    }

    let cancelled = false;
    let eventSource: EventSource | null = null;
    let reconnectTimer: number | null = null;
    let attempt = 0;

    const apiBase = (import.meta.env.VITE_API_URL || "/api").replace(/\/+$/, "");

    const scheduleReconnect = () => {
      if (cancelled) return;
      setConnectionState("reconnecting");
      const delayMs = Math.min(15_000, 1000 * Math.pow(2, attempt));
      attempt = Math.min(attempt + 1, 5);
      reconnectTimer = window.setTimeout(() => {
        void connect();
      }, delayMs);
    };

    const connect = async () => {
      if (cancelled) return;
      try {
        const { ticket } = await focusService.issueStreamTicket();
        if (cancelled) return;

        const streamUrl = `${apiBase}/focus/stream?ticket=${encodeURIComponent(ticket)}`;
        const source = new EventSource(streamUrl);
        eventSource = source;

        source.addEventListener("connected", () => {
          if (cancelled) return;
          attempt = 0;
          setConnectionState("connected");
        });

        source.onopen = () => {
          if (cancelled) return;
          attempt = 0;
          setConnectionState("connected");
        };

        source.addEventListener("timer", (event) => {
          if (cancelled) return;
          try {
            const snapshot = JSON.parse((event as MessageEvent).data) as TimerSnapshot;
            const dedupeKey = `${snapshot.sessionId ?? "none"}:${snapshot.status}:${snapshot.updatedAt}`;
            if (lastSnapshotKeyRef.current === dedupeKey) {
              return;
            }
            lastSnapshotKeyRef.current = dedupeKey;

            const isFromAnotherTab =
              Boolean(snapshot.clientId) && snapshot.clientId !== clientId;

            onRemoteSnapshotRef.current(snapshot, isFromAnotherTab);

            if (isFromAnotherTab) {
              if (snapshot.status === "RUNNING") {
                toastRef.current.info("Timer synced from another tab", {
                  description: snapshot.taskTitle
                    ? `Active on: ${snapshot.taskTitle}`
                    : "Focus session started or resumed elsewhere.",
                });
              } else if (snapshot.status === "PAUSED") {
                toastRef.current.info("Timer paused on another device", {
                  description: "Synced pause state across your open tabs.",
                });
              } else if (snapshot.status === "COMPLETED") {
                toastRef.current.success("Focus session completed elsewhere", {
                  description: "Progress synced to this device.",
                });
              } else if (snapshot.status === "CANCELLED") {
                toastRef.current.info("Timer reset on another device", {
                  description: "Session state cleared.",
                });
              }
            }
          } catch {
            // Ignore malformed SSE payload
          }
        });

        source.onerror = () => {
          source.close();
          if (eventSource === source) {
            eventSource = null;
          }
          scheduleReconnect();
        };
      } catch {
        scheduleReconnect();
      }
    };

    void connect();

    return () => {
      cancelled = true;
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
      }
      if (eventSource) {
        eventSource.close();
        eventSource = null;
      }
    };
  }, [enabled, clientId]);

  return { clientId, connectionState };
}
