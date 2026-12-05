import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useParams } from "react-router-dom";
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Inbox,
  Loader2,
  Pause,
  Play,
  Plus,
  QrCode,
  RefreshCw,
  Wifi,
  WifiOff,
  X,
} from "lucide-react";
import type {
  ActiveFocusSessionDTO,
  InterruptionSource,
} from "../../../shared/types/focus";
import {
  CompanionApiError,
  integrationsService,
  type CompanionState,
} from "../features/integrations/services/integrationsService";
import {
  subscribeToSse,
  type SseConnectionStatus,
} from "../lib/sseClient";
import { formatTimerClock } from "../utils/focusTimer";
import { useToast } from "../context/toastContextValue";
import { BrandMark } from "../components/ui/BrandMark";

const INTERRUPTION_CHIPS: Array<{
  source: InterruptionSource;
  label: string;
}> = [
  { source: "MEETING", label: "Meeting" },
  { source: "SLACK_OR_CHAT", label: "Chat Ping" },
  { source: "BLOCKER", label: "Blocker" },
  { source: "FATIGUE", label: "Fatigue" },
];

const API_BASE = (import.meta.env.VITE_API_URL || "/api").replace(/\/+$/, "");

function computeLiveRemainingSeconds(
  session: ActiveFocusSessionDTO | null,
  nowMs: number,
  syncedAtMs: number,
): number {
  if (!session) return 0;
  const planned = Math.max(1, session.plannedDurationSec);
  if (session.state === "RUNNING") {
    const anchorMs = session.lastResumedAt
      ? Date.parse(session.lastResumedAt)
      : Date.parse(session.startedAt);
    if (!Number.isNaN(anchorMs)) {
      const liveDeltaSec = Math.max(0, Math.floor((nowMs - anchorMs) / 1000));
      return Math.max(0, planned - (session.elapsedSec + liveDeltaSec));
    }
    const elapsedSinceSync = Math.max(0, Math.floor((nowMs - syncedAtMs) / 1000));
    return Math.max(0, session.remainingSec - elapsedSinceSync);
  }
  return Math.max(0, session.remainingSec);
}

function getSessionModeLabel(session: ActiveFocusSessionDTO | null): string {
  if (!session) return "Idle";
  if (session.state === "PAUSED") return "Paused";
  if (session.sessionType === "SHORT_BREAK") return "Short Break";
  if (session.sessionType === "LONG_BREAK") return "Long Break";
  return "Deep Focus";
}

export function CompanionPage() {
  const { token } = useParams<{ token: string }>();
  const toast = useToast();

  const [state, setState] = useState<CompanionState | null>(null);
  const [syncedAtMs, setSyncedAtMs] = useState<number>(() => Date.now());
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [loading, setLoading] = useState(true);
  const [expired, setExpired] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sseStatus, setSseStatus] =
    useState<SseConnectionStatus>("connecting");

  const [actionBusy, setActionBusy] = useState(false);
  const [pauseDrawerOpen, setPauseDrawerOpen] = useState(false);
  const [selectedSource, setSelectedSource] =
    useState<InterruptionSource | null>(null);
  const [pauseNote, setPauseNote] = useState("");

  // Quick Capture to Inbox
  const [captureTitle, setCaptureTitle] = useState("");
  const [capturePriority, setCapturePriority] = useState<"MEDIUM" | "HIGH">(
    "MEDIUM",
  );
  const [capturing, setCapturing] = useState(false);
  const [captureBanner, setCaptureBanner] = useState<string | null>(null);

  const tokenRef = useRef(token ?? "");
  useEffect(() => {
    tokenRef.current = token ?? "";
  }, [token]);

  const refreshState = useCallback(async (rawToken: string) => {
    if (!rawToken) {
      setExpired(true);
      setLoading(false);
      return;
    }
    try {
      const next = await integrationsService.getCompanionState(rawToken);
      setState(next);
      setSyncedAtMs(Date.now());
      setNowMs(Date.now());
      setExpired(false);
      setError(null);
    } catch (err) {
      if (err instanceof CompanionApiError && err.status === 401) {
        setExpired(true);
        setError(null);
      } else {
        setError(
          err instanceof Error
            ? err.message
            : "Unable to sync with desktop FocusFlow.",
        );
      }
    } finally {
      setLoading(false);
    }
  }, []);

  // Initial hydration
  useEffect(() => {
    if (!token) {
      return;
    }
    let cancelled = false;
    void integrationsService
      .getCompanionState(token)
      .then((next) => {
        if (!cancelled) {
          setState(next);
          setSyncedAtMs(Date.now());
          setNowMs(Date.now());
          setExpired(false);
          setError(null);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          if (err instanceof CompanionApiError && err.status === 401) {
            setExpired(true);
            setError(null);
          } else {
            setError(
              err instanceof Error
                ? err.message
                : "Unable to connect to desktop FocusFlow.",
            );
          }
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [token]);

  // Live SSE sync using scoped X-Companion-Token header (never Authorization Bearer)
  useEffect(() => {
    if (!token || expired) return;

    const unsubscribe = subscribeToSse({
      url: `${API_BASE}/companion/stream`,
      getToken: () => tokenRef.current || null,
      authHeaderName: "X-Companion-Token",
      authScheme: null,
      onStatusChange: (status) => {
        setSseStatus(status);
      },
      onEvent: (evt) => {
        if (
          evt.event === "focus.updated" ||
          evt.event === "focus.completed" ||
          evt.event === "focus.abandoned"
        ) {
          try {
            const parsed = JSON.parse(evt.data) as {
              session?: ActiveFocusSessionDTO;
            };
            if (parsed.session) {
              const incoming = parsed.session;
              const isTerminal =
                incoming.state === "COMPLETED" ||
                incoming.state === "ABANDONED";
              setState((prev) =>
                prev
                  ? {
                      ...prev,
                      activeSession: isTerminal ? null : incoming,
                    }
                  : prev,
              );
              setSyncedAtMs(Date.now());
              setNowMs(Date.now());
              if (isTerminal) {
                setPauseDrawerOpen(false);
                void refreshState(tokenRef.current);
              }
              return;
            }
          } catch {
            // Fall through to full state refresh
          }
          void refreshState(tokenRef.current);
        }
      },
    });

    return unsubscribe;
  }, [token, expired, refreshState]);

  const activeSession = state?.activeSession ?? null;

  // Live 1s ticking clock when session is running
  useEffect(() => {
    if (!activeSession || activeSession.state !== "RUNNING") return;
    const interval = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(interval);
  }, [activeSession]);

  const remainingSec = useMemo(
    () => computeLiveRemainingSeconds(activeSession, nowMs, syncedAtMs),
    [activeSession, nowMs, syncedAtMs],
  );

  const progressPct = useMemo(() => {
    if (!activeSession) return 0;
    const planned = Math.max(1, activeSession.plannedDurationSec);
    return Math.min(
      100,
      Math.max(0, Math.round(((planned - remainingSec) / planned) * 100)),
    );
  }, [activeSession, remainingSec]);

  const handleConfirmPause = async (overrideSource?: InterruptionSource) => {
    if (!token || !activeSession) return;
    setActionBusy(true);
    setError(null);
    try {
      const sourceToLog = overrideSource ?? selectedSource ?? undefined;
      const result = await integrationsService.companionPause(token, {
        ...(sourceToLog ? { source: sourceToLog } : {}),
        ...(pauseNote.trim() ? { note: pauseNote.trim() } : {}),
      });
      setState((prev) =>
        prev ? { ...prev, activeSession: result.session } : prev,
      );
      setSyncedAtMs(Date.now());
      setNowMs(Date.now());
      setPauseDrawerOpen(false);
      setSelectedSource(null);
      setPauseNote("");
      toast.info("Focus paused", {
        description: sourceToLog
          ? `Logged interruption (${sourceToLog.replace(/_/g, " ").toLowerCase()})`
          : "Timer paused across devices.",
      });
    } catch (err) {
      if (err instanceof CompanionApiError && err.status === 401) {
        setExpired(true);
      } else {
        setError(
          err instanceof Error ? err.message : "Could not pause focus session.",
        );
      }
    } finally {
      setActionBusy(false);
    }
  };

  const handleResume = async () => {
    if (!token || !activeSession) return;
    setActionBusy(true);
    setError(null);
    try {
      const result = await integrationsService.companionResume(token);
      setState((prev) =>
        prev ? { ...prev, activeSession: result.session } : prev,
      );
      setSyncedAtMs(Date.now());
      setNowMs(Date.now());
      toast.success("Focus resumed");
    } catch (err) {
      if (err instanceof CompanionApiError && err.status === 401) {
        setExpired(true);
      } else {
        setError(
          err instanceof Error
            ? err.message
            : "Could not resume focus session.",
        );
      }
    } finally {
      setActionBusy(false);
    }
  };

  const handleComplete = async () => {
    if (!token || !activeSession) return;
    setActionBusy(true);
    setError(null);
    try {
      await integrationsService.companionComplete(token);
      setPauseDrawerOpen(false);
      toast.success("Focus block completed", {
        description: "Synced back to your FocusFlow workspace.",
      });
      await refreshState(token);
    } catch (err) {
      if (err instanceof CompanionApiError && err.status === 401) {
        setExpired(true);
      } else {
        setError(
          err instanceof Error
            ? err.message
            : "Could not complete focus session.",
        );
      }
    } finally {
      setActionBusy(false);
    }
  };

  const handleQuickCapture = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token) return;
    const trimmed = captureTitle.trim();
    if (!trimmed) return;

    setCapturing(true);
    setError(null);
    setCaptureBanner(null);
    try {
      const created = await integrationsService.companionQuickCapture(token, {
        title: trimmed,
        priority: capturePriority,
      });
      setCaptureTitle("");
      setCapturePriority("MEDIUM");
      const confirmation = `Captured "${created.title}" to Today's Inbox`;
      setCaptureBanner(confirmation);
      toast.success("Captured to Inbox", { description: created.title });
      setState((prev) =>
        prev
          ? {
              ...prev,
              openTodayTasks: [
                { id: created.id, title: created.title },
                ...prev.openTodayTasks,
              ].slice(0, 8),
            }
          : prev,
      );
      window.setTimeout(() => {
        setCaptureBanner((prev) => (prev === confirmation ? null : prev));
      }, 3500);
    } catch (err) {
      if (err instanceof CompanionApiError && err.status === 401) {
        setExpired(true);
      } else {
        setError(
          err instanceof Error ? err.message : "Could not capture task.",
        );
      }
    } finally {
      setCapturing(false);
    }
  };

  const isInvalidOrExpired = !token || expired;

  // Graceful Expired / Invalid Token Screen
  if (isInvalidOrExpired) {
    return (
      <main
        data-testid="companion-expired-screen"
        className="flex min-h-dvh flex-col items-center justify-center bg-[#0B0E12] px-5 py-10 text-slate-100"
      >
        <div className="w-full max-w-md space-y-5 rounded-2xl border border-[#232B37] bg-[#131820] p-7 text-center shadow-2xl">
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-amber-500/15 text-amber-400">
            <QrCode className="h-7 w-7" aria-hidden="true" />
          </div>
          <div className="space-y-2">
            <h1 className="text-xl font-bold tracking-tight text-white">
              Companion Link Expired
            </h1>
            <p className="text-sm leading-relaxed text-slate-400">
              For your security, Focus Companion QR links expire after 2 hours
              and are scoped only to your active focus timer.
            </p>
          </div>
          <div className="rounded-xl border border-[#232B37] bg-[#0B0E12]/80 p-4 text-left text-xs leading-5 text-slate-300">
            Open <strong className="text-white">FocusFlow → Focus</strong> on
            your desktop and click{" "}
            <strong className="text-teal-400">Mirror to Phone</strong> to scan a
            fresh QR code.
          </div>
        </div>
      </main>
    );
  }

  const stateLabel = getSessionModeLabel(activeSession);
  const isRunning = activeSession?.state === "RUNNING";
  const isPaused = activeSession?.state === "PAUSED";
  const capacity = state?.todayCapacity;

  const ringRadius = 96;
  const ringCircumference = 2 * Math.PI * ringRadius;
  const ringOffset =
    ringCircumference - (progressPct / 100) * ringCircumference;

  return (
    <div
      data-testid="companion-page"
      className="flex min-h-dvh flex-col bg-[#0B0E12] text-slate-100 selection:bg-teal-500/30"
    >
      {/* Compact Top Bar (<= 56px) */}
      <header className="sticky top-0 z-20 flex h-14 items-center justify-between border-b border-[#232B37] bg-[#0E1217]/95 px-4 backdrop-blur-md">
        <div className="flex items-center gap-2.5">
          <BrandMark size="sm" showWordmark={false} />
          <span className="font-display text-sm font-semibold tracking-tight text-white">
            Focus Companion
          </span>
        </div>

        <div className="flex items-center gap-3">
          <span
            data-testid="companion-sync-status"
            className={`inline-flex items-center gap-1.5 text-xs font-medium ${
              sseStatus === "connected" ? "text-teal-400" : "text-slate-400"
            }`}
          >
            {sseStatus === "connected" ? (
              <Wifi className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <WifiOff className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            {sseStatus === "connected"
              ? "Live"
              : sseStatus === "reconnecting"
                ? "Reconnecting"
                : "Syncing"}
          </span>

          <button
            type="button"
            onClick={() => void refreshState(token)}
            aria-label="Refresh companion state"
            className="flex h-10 w-10 cursor-pointer items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-[#181E28] hover:text-white"
          >
            <RefreshCw className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </header>

      {/* Main Content Area — Responsive Desktop Desk Clock + Mobile Touch Ergonomics */}
      <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col justify-between gap-6 px-4 py-6 sm:px-6 sm:py-8">
        {error && (
          <div
            role="alert"
            className="flex items-center gap-2.5 rounded-xl border border-rose-800/70 bg-rose-950/50 px-4 py-3 text-xs font-medium text-rose-200"
          >
            <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span className="flex-1">{error}</span>
          </div>
        )}

        {loading ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 py-16 text-slate-400">
            <Loader2
              className="h-7 w-7 animate-spin text-teal-400"
              aria-hidden="true"
            />
            <p className="text-sm">Syncing focus timer…</p>
          </div>
        ) : (
          <div className="flex flex-1 flex-col justify-center gap-5">
            {/* Desk Timer Display */}
            <section
              aria-label="Active focus timer"
              className="rounded-2xl border border-[#232B37] bg-[#131820] p-6 text-center shadow-2xl sm:p-8"
            >
              {/* Active State Label */}
              <div className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-widest text-teal-400">
                <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                <span data-testid="companion-state-label">{stateLabel}</span>
              </div>

              {/* Precision Radial Chronometer Ring + Tabular Clock */}
              <div className="relative mx-auto mt-5 flex h-[220px] w-[220px] items-center justify-center">
                <svg
                  viewBox="0 0 220 220"
                  className="h-full w-full -rotate-90"
                  aria-hidden="true"
                >
                  <circle
                    cx="110"
                    cy="110"
                    r={ringRadius}
                    fill="none"
                    stroke="#1E2633"
                    strokeWidth="6"
                  />
                  {Array.from({ length: 12 }, (_, idx) => {
                    const angle = (idx * 30 * Math.PI) / 180;
                    const x1 = 110 + Math.cos(angle) * 82;
                    const y1 = 110 + Math.sin(angle) * 82;
                    const x2 = 110 + Math.cos(angle) * 86;
                    const y2 = 110 + Math.sin(angle) * 86;
                    return (
                      <line
                        key={idx}
                        x1={x1}
                        y1={y1}
                        x2={x2}
                        y2={y2}
                        stroke="#2C3646"
                        strokeWidth={idx % 3 === 0 ? "2" : "1"}
                        strokeLinecap="round"
                      />
                    );
                  })}
                  <circle
                    cx="110"
                    cy="110"
                    r={ringRadius}
                    fill="none"
                    stroke={
                      isPaused
                        ? "#F59E0B"
                        : activeSession
                          ? "#14B8A6"
                          : "#2C3646"
                    }
                    strokeWidth="6"
                    strokeLinecap="round"
                    strokeDasharray={ringCircumference}
                    strokeDashoffset={activeSession ? ringOffset : ringCircumference}
                    className="transition-[stroke-dashoffset] duration-500 ease-out"
                  />
                </svg>

                <div className="absolute inset-0 flex flex-col items-center justify-center">
                  <div
                    data-testid="companion-timer-readout"
                    className={`font-mono text-5xl font-bold tracking-tight tabular-nums ${
                      isPaused
                        ? "text-amber-300"
                        : isRunning
                          ? "text-white"
                          : "text-slate-500"
                    }`}
                  >
                    {activeSession ? formatTimerClock(remainingSec) : "00:00"}
                  </div>
                  {activeSession && (
                    <span className="mt-1.5 font-mono text-[11px] tabular-nums text-slate-400">
                      {progressPct}% ·{" "}
                      {Math.round(activeSession.plannedDurationSec / 60)}m block
                    </span>
                  )}
                </div>
              </div>

              {/* Linked Task Title */}
              <p
                data-testid="companion-task-title"
                className="mt-4 text-base font-medium text-slate-100 sm:text-lg"
              >
                {activeSession
                  ? activeSession.task?.title || "Unlinked Deep Work Session"
                  : "No active focus block"}
              </p>

              {!activeSession && (
                <p className="mt-2 text-xs leading-5 text-slate-400">
                  Start a Pomodoro session on desktop FocusFlow and it will
                  appear here instantly.
                </p>
              )}

              {/* Thumb-Friendly Primary Controls (min-h-[52px]) */}
              {activeSession && (
                <div className="mt-6 space-y-3">
                  <div className="grid grid-cols-2 gap-3">
                    {isRunning ? (
                      <button
                        type="button"
                        disabled={actionBusy}
                        onClick={() => setPauseDrawerOpen((open) => !open)}
                        data-testid="companion-pause-btn"
                        className="flex min-h-[52px] cursor-pointer items-center justify-center gap-2 rounded-xl bg-amber-500 px-4 text-sm font-semibold text-slate-950 transition-transform active:scale-[0.98] disabled:opacity-50"
                      >
                        <Pause className="h-4 w-4" aria-hidden="true" />
                        Pause
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={actionBusy}
                        onClick={() => void handleResume()}
                        data-testid="companion-resume-btn"
                        className="flex min-h-[52px] cursor-pointer items-center justify-center gap-2 rounded-xl bg-teal-500 px-4 text-sm font-semibold text-slate-950 transition-transform active:scale-[0.98] disabled:opacity-50"
                      >
                        <Play className="h-4 w-4" aria-hidden="true" />
                        Resume
                      </button>
                    )}

                    <button
                      type="button"
                      disabled={actionBusy}
                      onClick={() => void handleComplete()}
                      data-testid="companion-complete-btn"
                      className="flex min-h-[52px] cursor-pointer items-center justify-center gap-2 rounded-xl border border-emerald-700/70 bg-emerald-600/20 px-4 text-sm font-semibold text-emerald-200 transition-colors hover:bg-emerald-600/30 active:scale-[0.98] disabled:opacity-50"
                    >
                      <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                      Complete
                    </button>
                  </div>

                  {/* Quick One-Tap Interruption Logger Drawer */}
                  {pauseDrawerOpen && isRunning && (
                    <div
                      data-testid="companion-interruption-drawer"
                      className="space-y-3 rounded-xl border border-[#232B37] bg-[#0B0E12]/90 p-4 text-left"
                    >
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-semibold text-slate-200">
                          Log Interruption &amp; Pause
                        </span>
                        <button
                          type="button"
                          onClick={() => setPauseDrawerOpen(false)}
                          aria-label="Close pause options"
                          className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-slate-400 hover:bg-[#181E28] hover:text-white"
                        >
                          <X className="h-4 w-4" aria-hidden="true" />
                        </button>
                      </div>

                      <div className="grid grid-cols-2 gap-2">
                        {INTERRUPTION_CHIPS.map((chip) => {
                          const active = selectedSource === chip.source;
                          return (
                            <button
                              key={chip.source}
                              type="button"
                              onClick={() =>
                                setSelectedSource(active ? null : chip.source)
                              }
                              data-testid={`interruption-chip-${chip.source}`}
                              className={`min-h-[44px] cursor-pointer rounded-lg border px-3 text-xs font-medium transition-colors ${
                                active
                                  ? "border-amber-400 bg-amber-500/20 text-amber-200"
                                  : "border-[#232B37] bg-[#131820] text-slate-300 hover:border-slate-600"
                              }`}
                            >
                              {chip.label}
                            </button>
                          );
                        })}
                      </div>

                      <input
                        type="text"
                        value={pauseNote}
                        onChange={(e) => setPauseNote(e.target.value)}
                        placeholder="Optional note (e.g. standup sync)…"
                        maxLength={200}
                        className="min-h-[44px] w-full rounded-lg border border-[#232B37] bg-[#131820] px-3 text-sm text-white placeholder:text-slate-500 focus:border-amber-400 focus:outline-none"
                      />

                      <div className="flex gap-2">
                        <button
                          type="button"
                          disabled={actionBusy}
                          onClick={() => void handleConfirmPause()}
                          data-testid="companion-confirm-pause-btn"
                          className="flex min-h-[46px] flex-1 cursor-pointer items-center justify-center rounded-lg bg-amber-500 px-4 text-xs font-semibold text-slate-950 disabled:opacity-50"
                        >
                          {selectedSource
                            ? "Log & Pause Timer"
                            : "Pause Without Reason"}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </section>

            {/* Compact Today Capacity Summary */}
            {capacity && (
              <section
                aria-label="Today's focus capacity"
                className="flex items-center justify-between gap-4 rounded-xl border border-[#232B37] bg-[#131820]/80 px-4 py-3.5 text-xs"
              >
                <div>
                  <p className="font-medium text-slate-200">Today&apos;s Focus</p>
                  <p className="mt-0.5 font-mono tabular-nums text-slate-400">
                    {capacity.completedTodayMinutes}m /{" "}
                    {capacity.dailyBudgetMinutes}m budget
                  </p>
                </div>
                <div className="text-right">
                  <span className="font-mono text-sm font-semibold tabular-nums text-teal-400">
                    {Math.round(capacity.utilizationPct)}%
                  </span>
                  <p className="text-[11px] text-slate-500">planned load</p>
                </div>
              </section>
            )}

            {/* Open Today Tasks (shown cleanly when idle) */}
            {!activeSession &&
              state &&
              state.openTodayTasks.length > 0 && (
                <section
                  aria-label="Open tasks due today"
                  className="rounded-xl border border-[#232B37] bg-[#131820]/70 p-4"
                >
                  <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                    Today&apos;s Queue ({state.openTodayTasks.length})
                  </h2>
                  <ul className="mt-2.5 divide-y divide-[#232B37]">
                    {state.openTodayTasks.slice(0, 4).map((t) => (
                      <li
                        key={t.id}
                        className="truncate py-2 text-sm text-slate-200"
                      >
                        {t.title}
                      </li>
                    ))}
                  </ul>
                </section>
              )}
          </div>
        )}

        {/* Quick Capture to Inbox (Thumb Zone Anchor) */}
        <section
          aria-label="Quick capture to inbox"
          className="rounded-2xl border border-[#232B37] bg-[#131820] p-4 shadow-lg"
        >
          <div className="mb-2.5 flex items-center justify-between">
            <div className="flex items-center gap-2 text-xs font-semibold text-slate-300">
              <Inbox className="h-3.5 w-3.5 text-teal-400" aria-hidden="true" />
              <span>Quick Capture to Inbox</span>
            </div>
            <button
              type="button"
              onClick={() =>
                setCapturePriority((prev) =>
                  prev === "HIGH" ? "MEDIUM" : "HIGH",
                )
              }
              className={`min-h-[32px] cursor-pointer rounded-lg border px-2.5 text-[11px] font-medium transition-colors ${
                capturePriority === "HIGH"
                  ? "border-rose-500/70 bg-rose-500/20 text-rose-200"
                  : "border-[#232B37] bg-[#0B0E12] text-slate-400"
              }`}
            >
              {capturePriority === "HIGH" ? "High priority" : "Normal"}
            </button>
          </div>

          {captureBanner && (
            <div
              role="status"
              data-testid="companion-capture-confirmation"
              className="mb-2.5 flex items-center gap-2 rounded-lg border border-emerald-800/70 bg-emerald-950/60 px-3 py-2 text-xs font-medium text-emerald-300"
            >
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span className="truncate">{captureBanner}</span>
            </div>
          )}

          <form onSubmit={handleQuickCapture} className="flex gap-2">
            <label htmlFor="companion-quick-capture" className="sr-only">
              Capture a thought to Today&apos;s inbox
            </label>
            <input
              id="companion-quick-capture"
              type="text"
              value={captureTitle}
              onChange={(e) => setCaptureTitle(e.target.value)}
              placeholder="Offload a stray thought without breaking focus…"
              maxLength={140}
              data-testid="companion-capture-input"
              className="min-h-[48px] flex-1 rounded-xl border border-[#232B37] bg-[#0B0E12] px-3.5 text-sm text-white placeholder:text-slate-500 focus:border-teal-500 focus:outline-none"
            />
            <button
              type="submit"
              disabled={capturing || !captureTitle.trim()}
              aria-label="Capture task to inbox"
              data-testid="companion-capture-submit"
              className="flex min-h-[48px] min-w-[48px] shrink-0 cursor-pointer items-center justify-center rounded-xl bg-teal-500 px-4 text-sm font-semibold text-slate-950 transition-colors hover:bg-teal-400 disabled:opacity-45"
            >
              {capturing ? (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              ) : (
                <Plus className="h-5 w-5" aria-hidden="true" />
              )}
            </button>
          </form>
        </section>
      </main>
    </div>
  );
}
