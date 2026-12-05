import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { AnimatePresence, motion } from "framer-motion";
import {
  Activity,
  AlertTriangle,
  Box,
  Check,
  CheckCircle2,
  Pause,
  Play,
  QrCode,
  RotateCcw,
  Sparkles,
  Square,
} from "lucide-react";
import { useAuth } from "../context/AuthContext";
import {
  extractActiveSessionConflict,
  focusService,
  toApiFocusMode,
  type ActiveFocusSessionDTO,
  type FocusOverview,
  type FocusSseEvent,
  type TaskContextSnapshotDTO,
} from "../features/focus/services/focusService";
import {
  analyticsService,
  type EnergyProfile,
} from "../features/analytics/services/analyticsService";
import { taskService } from "../features/tasks/services/taskService";
import { habitService } from "../features/habits/services/habitService";
import type {
  AiUniversalBreakdownResponse,
  Task,
} from "../features/tasks/types";
import type { Habit } from "../features/habits/types";
import { extractApiErrorMessage, getActiveAuthToken } from "../lib/api";
import {
  subscribeToSse,
  type SseConnectionStatus,
} from "../lib/sseClient";
import { formatMinutesHuman } from "../utils/dates";
import {
  computeRemainingSeconds,
  createIdleTimerState,
  formatTimerClock,
  loadPersistedTimerState,
  savePersistedTimerState,
  type FocusMode,
  type PersistedTimerState,
} from "../utils/focusTimer";
import { getLocalTimerClientId } from "../hooks/useTimerSync";
import { Button } from "../components/ui/Button";
import { EmptyState, ErrorBanner } from "../components/ui/States";
import { AiUniversalBreakdownModal } from "../components/AiUniversalBreakdownModal";
import { FocusSanctuary3D } from "../components/focus/FocusSanctuary3D";
import {
  PauseContextModal,
  type PauseContextIntent,
  type PauseContextSubmission,
} from "../features/focus/components/PauseContextModal";
import { ResumeContextBanner } from "../features/focus/components/ResumeContextBanner";
import { CompanionQrModal } from "../features/focus/components/CompanionQrModal";
import { useToast } from "../context/toastContextValue";
import {
  AnimatedNumber,
  ScrollReveal,
  StaggerGroup,
  StaggerItem,
} from "../components/motion/MotionPrimitives";
import {
  FOCUS_EASE,
  SPRING_TAB,
  TACTILE_TAP,
} from "../components/motion/motionTokens";

const MODE_LABELS: Record<FocusMode, string> = {
  FOCUS: "Focus",
  SHORT_BREAK: "Short break",
  LONG_BREAK: "Long break",
};

function reconcileServerSessionToTimer(
  session: ActiveFocusSessionDTO,
  receivedAtMs: number = Date.now(),
): PersistedTimerState {
  const mode: FocusMode = session.sessionType;
  const plannedSeconds = Math.max(1, session.plannedDurationSec);
  const startedMs = new Date(session.startedAt).getTime();
  const safeStartedMs = Number.isNaN(startedMs) ? receivedAtMs : startedMs;
  const taskId = session.taskId ?? null;
  const taskTitle = session.task?.title ?? null;

  if (session.state === "RUNNING") {
    const remaining = Math.max(0, session.remainingSec);
    return {
      sessionId: session.id,
      mode,
      plannedSeconds,
      remainingSecondsWhenPaused: remaining,
      running: true,
      targetEndAt: receivedAtMs + remaining * 1000,
      sessionStartedAt: safeStartedMs,
      accumulatedSeconds: Math.max(0, session.elapsedSec),
      segmentStartedAt: receivedAtMs,
      taskId,
      taskTitle,
    };
  }

  if (session.state === "PAUSED") {
    const remaining = Math.max(0, session.remainingSec);
    return {
      sessionId: session.id,
      mode,
      plannedSeconds,
      remainingSecondsWhenPaused: remaining,
      running: false,
      targetEndAt: null,
      sessionStartedAt: safeStartedMs,
      accumulatedSeconds: Math.max(0, session.elapsedSec),
      segmentStartedAt: null,
      taskId,
      taskTitle,
    };
  }

  return createIdleTimerState(
    mode,
    Math.max(1, Math.round(plannedSeconds / 60)),
    taskId,
    taskTitle,
  );
}

export function FocusPage() {
  const { user } = useAuth();
  const toast = useToast();
  const [searchParams, setSearchParams] = useSearchParams();
  const queryTaskId = searchParams.get("taskId");
  const queryHabitId = searchParams.get("habitId");
  const queryPresetParam = searchParams.get("preset");

  const [clientId] = useState<string>(() => getLocalTimerClientId());

  const defaultDurations: Record<FocusMode, number> = {
    FOCUS: user?.focusDurationMinutes ?? 25,
    SHORT_BREAK: user?.shortBreakMinutes ?? 5,
    LONG_BREAK: user?.longBreakMinutes ?? 15,
  };

  const initialPresetMinutes =
    queryPresetParam === "25" ? 25 : queryPresetParam === "50" ? 50 : null;

  // Optimistic initial paint from localStorage cache; reconciled immediately on mount via GET /api/focus/active
  const [timer, setTimer] = useState<PersistedTimerState>(() => {
    const saved = loadPersistedTimerState();
    if (saved && (saved.running || saved.sessionId)) return saved;
    if (initialPresetMinutes) {
      const next = createIdleTimerState(
        "FOCUS",
        initialPresetMinutes,
        saved?.taskId ?? null,
        saved?.taskTitle ?? null,
      );
      savePersistedTimerState(next);
      return next;
    }
    if (saved) return saved;
    return createIdleTimerState("FOCUS", defaultDurations.FOCUS);
  });

  const [customMinutes, setCustomMinutes] = useState<number>(() =>
    Math.max(1, Math.round(timer.plannedSeconds / 60)),
  );
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [openTasks, setOpenTasks] = useState<Task[]>([]);
  const [habits, setHabits] = useState<Habit[]>([]);
  const [selectedHabitId, setSelectedHabitId] = useState<string>(
    () => queryHabitId ?? "",
  );
  const [overview, setOverview] = useState<FocusOverview | null>(null);
  const [energyProfile, setEnergyProfile] = useState<EnergyProfile | null>(null);
  const [latestContextSnapshot, setLatestContextSnapshot] =
    useState<TaskContextSnapshotDTO | null>(null);
  const [sseStatus, setSseStatus] = useState<SseConnectionStatus>("connecting");
  const [error, setError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(() =>
    initialPresetMinutes
      ? `Applied adaptive ${initialPresetMinutes}m ${initialPresetMinutes === 50 ? "deep-work" : "micro-sprint"} preset.`
      : null,
  );
  const [submitting, setSubmitting] = useState(false);

  // Pause / Abandon interruption & context breadcrumb modal
  const [pauseModalOpen, setPauseModalOpen] = useState(false);
  const [pauseModalIntent, setPauseModalIntent] =
    useState<PauseContextIntent>("pause");

  // AI Session Sprint Breakdown, 3D Sanctuary & Phone Companion state
  const [aiBreakdownOpen, setAiBreakdownOpen] = useState(false);
  const [sanctuaryOpen, setSanctuaryOpen] = useState(false);
  const [companionQrOpen, setCompanionQrOpen] = useState(false);
  const [focusPlan, setFocusPlan] =
    useState<AiUniversalBreakdownResponse | null>(null);
  const [completedSprintIndexes, setCompletedSprintIndexes] = useState<number[]>(
    [],
  );

  const completingRef = useRef(false);
  const lastSseEventKeyRef = useRef<string>("");
  const toastRef = useRef(toast);
  useEffect(() => {
    toastRef.current = toast;
  }, [toast]);

  const applyServerSession = useCallback(
    (session: ActiveFocusSessionDTO | null) => {
      const now = Date.now();
      setNowMs(now);

      if (!session) {
        setTimer((prev) => {
          if (!prev.sessionId && !prev.running) return prev;
          const idle = createIdleTimerState(
            prev.mode,
            Math.max(1, Math.round(prev.plannedSeconds / 60)),
            prev.taskId,
            prev.taskTitle,
          );
          savePersistedTimerState(idle);
          return idle;
        });
        return;
      }

      const reconciled = reconcileServerSessionToTimer(session, now);
      setTimer(reconciled);
      setCustomMinutes(Math.max(1, Math.round(reconciled.plannedSeconds / 60)));
      savePersistedTimerState(reconciled);

      if (session.latestContextSnapshot !== undefined) {
        setLatestContextSnapshot(session.latestContextSnapshot ?? null);
      }
    },
    [],
  );

  const loadData = useCallback(async () => {
    try {
      const [focusData, tasksResult, habitList, energyData, activeSession] =
        await Promise.all([
          focusService.getOverview(),
          taskService.list({ limit: 50, sortBy: "dueDate", sortOrder: "asc" }),
          habitService.list().catch((): Habit[] => []),
          analyticsService.getEnergyProfile().catch(() => null),
          focusService.getActiveSession().catch(() => undefined),
        ]);
      setError(null);
      setOverview(focusData);
      setHabits(habitList);
      if (energyData) {
        setEnergyProfile(energyData);
      }
      const activeTasks = tasksResult.data.filter(
        (t: Task) => t.status !== "COMPLETED",
      );
      setOpenTasks(activeTasks);

      // Reconcile optimistic localStorage state against authoritative server session
      if (activeSession !== undefined) {
        applyServerSession(activeSession);
      }

      const hasServerActive = Boolean(activeSession);

      if (!hasServerActive && queryTaskId) {
        const matched = activeTasks.find((t: Task) => t.id === queryTaskId);
        if (matched) {
          setSelectedHabitId("");
          setTimer((prev) => {
            if (prev.running || prev.sessionId) return prev;
            const next = {
              ...prev,
              taskId: matched.id,
              taskTitle: matched.title,
            };
            savePersistedTimerState(next);
            return next;
          });
        }
      } else if (!hasServerActive && queryHabitId) {
        const matchedHabit = habitList.find((h: Habit) => h.id === queryHabitId);
        if (matchedHabit) {
          setSelectedHabitId(matchedHabit.id);
          setTimer((prev) => {
            if (prev.running || prev.sessionId) return prev;
            const next = {
              ...prev,
              taskId: null,
              taskTitle: `Habit: ${matchedHabit.name}`,
            };
            savePersistedTimerState(next);
            return next;
          });
        }
      }
    } catch (err) {
      setError(extractApiErrorMessage(err, "Failed to load focus data."));
    }
  }, [applyServerSession, queryTaskId, queryHabitId]);

  useEffect(() => {
    let active = true;
    const run = async () => {
      if (!active) return;
      await loadData();
    };
    void run();
    return () => {
      active = false;
    };
  }, [loadData]);

  // Fetch latest saved context breadcrumb whenever the linked task changes
  useEffect(() => {
    const taskId = timer.taskId;
    if (!taskId) {
      return;
    }

    let cancelled = false;
    focusService
      .getLatestTaskContext(taskId)
      .then((snapshot) => {
        if (!cancelled) {
          setLatestContextSnapshot(snapshot);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setLatestContextSnapshot(null);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [timer.taskId]);

  // Subscribe to authenticated /api/events/stream SSE via fetch + ReadableStream
  useEffect(() => {
    if (!user) {
      return;
    }

    const apiBase = (import.meta.env.VITE_API_URL || "/api").replace(/\/+$/, "");

    const unsubscribe = subscribeToSse({
      url: `${apiBase}/events/stream`,
      getToken: getActiveAuthToken,
      onStatusChange: (status) => {
        setSseStatus(status);
      },
      onEvent: ({ event, data }) => {
        if (
          event !== "focus.updated" &&
          event !== "focus.completed" &&
          event !== "focus.abandoned"
        ) {
          return;
        }

        let parsed: FocusSseEvent;
        try {
          parsed = JSON.parse(data) as FocusSseEvent;
        } catch {
          return;
        }

        if (!parsed?.session) return;

        const dedupeKey = `${parsed.type}:${parsed.session.id}:${parsed.session.state}:${parsed.emittedAt}`;
        if (lastSseEventKeyRef.current === dedupeKey) {
          return;
        }
        lastSseEventKeyRef.current = dedupeKey;

        const isFromAnotherTab =
          Boolean(parsed.clientId) && parsed.clientId !== clientId;

        if (parsed.type === "focus.updated") {
          applyServerSession(parsed.session);
          if (isFromAnotherTab) {
            if (parsed.session.state === "RUNNING") {
              toastRef.current.info("Timer synced from another tab", {
                description: parsed.session.task?.title
                  ? `Active on: ${parsed.session.task.title}`
                  : "Focus session active elsewhere.",
              });
            } else if (parsed.session.state === "PAUSED") {
              toastRef.current.info("Timer paused on another device", {
                description: "Synced pause state across your open tabs.",
              });
            }
          }
          return;
        }

        if (parsed.type === "focus.completed") {
          applyServerSession(parsed.session);
          setPauseModalOpen(false);
          void loadData();
          if (isFromAnotherTab) {
            toastRef.current.success("Focus session completed elsewhere", {
              description: "Progress synced to this device.",
            });
          }
          return;
        }

        if (parsed.type === "focus.abandoned") {
          applyServerSession(parsed.session);
          setPauseModalOpen(false);
          void loadData();
          if (isFromAnotherTab) {
            toastRef.current.info("Focus session ended on another device", {
              description: "Timer reconciled to idle state.",
            });
          }
        }
      },
    });

    return () => {
      unsubscribe();
    };
  }, [user, clientId, applyServerSession, loadData]);

  // Clean ?preset=25|50 from URL after lazy state initialization
  useEffect(() => {
    if (!queryPresetParam) return;
    const nextParams = new URLSearchParams(searchParams);
    nextParams.delete("preset");
    setSearchParams(nextParams, { replace: true });
  }, [queryPresetParam, searchParams, setSearchParams]);

  // Persist optimistic timer cache to localStorage
  useEffect(() => {
    savePersistedTimerState(timer);
  }, [timer]);

  const handleCompleteActiveSession = useCallback(
    async (currentState: PersistedTimerState) => {
      if (completingRef.current) return;
      completingRef.current = true;
      setSubmitting(true);
      setError(null);

      try {
        if (currentState.sessionId) {
          const result = await focusService.completeSession(
            currentState.sessionId,
            { clientId },
          );
          applyServerSession(result.session);
        } else {
          const created = await focusService.startSession({
            taskId: currentState.taskId,
            mode: toApiFocusMode(currentState.mode),
            plannedDurationSec: currentState.plannedSeconds,
            clientId,
          });
          const result = await focusService.completeSession(created.id, {
            clientId,
          });
          applyServerSession(result.session);
        }

        const msg = `${MODE_LABELS[currentState.mode]} session recorded.`;
        setStatusMessage(msg);
        toast.success(`${MODE_LABELS[currentState.mode]} session completed`, {
          description: currentState.taskTitle
            ? `Linked to: ${currentState.taskTitle}`
            : "Logged to your focus history.",
        });
        await loadData();
      } catch (err) {
        const msg = extractApiErrorMessage(err, "Could not save focus session.");
        setError(msg);
        toast.error("Could not save session", { description: msg });
      } finally {
        setSubmitting(false);
        completingRef.current = false;
      }
    },
    [applyServerSession, clientId, loadData, toast],
  );

  // Tick UI clock every 250ms while running (remaining always computed from Date.now())
  useEffect(() => {
    if (!timer.running) return;
    const interval = window.setInterval(() => {
      const currentNow = Date.now();
      setNowMs(currentNow);
      const rem = computeRemainingSeconds(timer, currentNow);
      if (rem <= 0) {
        window.clearInterval(interval);
        void handleCompleteActiveSession(timer);
      }
    }, 250);

    return () => window.clearInterval(interval);
  }, [timer, handleCompleteActiveSession]);

  const remainingSeconds = computeRemainingSeconds(timer, nowMs);
  const progressPct = Math.min(
    100,
    Math.max(
      0,
      Math.round(
        ((timer.plannedSeconds - remainingSeconds) /
          Math.max(1, timer.plannedSeconds)) *
          100,
      ),
    ),
  );

  // Sync browser document title while timer is active
  useEffect(() => {
    if (timer.running) {
      document.title = `${formatTimerClock(remainingSeconds)} · ${MODE_LABELS[timer.mode]} — FocusFlow`;
    } else {
      document.title = "FocusFlow — Tasks, Habits & Deep Work";
    }
    return () => {
      document.title = "FocusFlow — Tasks, Habits & Deep Work";
    };
  }, [timer.running, timer.mode, remainingSeconds]);

  const selectedTask = useMemo(
    () => openTasks.find((t) => t.id === timer.taskId) ?? null,
    [openTasks, timer.taskId],
  );

  const selectedHabit = useMemo(
    () => habits.find((h) => h.id === selectedHabitId) ?? null,
    [habits, selectedHabitId],
  );

  const activePitfalls = useMemo(() => {
    const merged: string[] = [];
    for (const item of selectedTask?.pitfallsToAvoid ?? []) {
      if (!merged.includes(item)) merged.push(item);
    }
    for (const item of selectedHabit?.pitfallsToAvoid ?? []) {
      if (!merged.includes(item)) merged.push(item);
    }
    for (const item of focusPlan?.suggestedPitfallsToAvoid ?? []) {
      if (!merged.includes(item)) merged.push(item);
    }
    return merged;
  }, [selectedTask, selectedHabit, focusPlan]);

  const handleSelectMode = (mode: FocusMode) => {
    if (timer.running || timer.sessionId) return;
    const mins = defaultDurations[mode];
    setCustomMinutes(mins);
    setStatusMessage(null);
    setTimer(createIdleTimerState(mode, mins, timer.taskId, timer.taskTitle));
  };

  const handleDurationChange = (minutes: number) => {
    if (timer.running || timer.sessionId) return;
    const clamped = Math.min(120, Math.max(1, minutes));
    setCustomMinutes(clamped);
    setTimer(
      createIdleTimerState(timer.mode, clamped, timer.taskId, timer.taskTitle),
    );
  };

  const handleTaskChange = (taskId: string) => {
    const matched = openTasks.find((t) => t.id === taskId) ?? null;
    if (matched) {
      setSelectedHabitId("");
    }
    setTimer((prev) => ({
      ...prev,
      taskId: matched?.id ?? null,
      taskTitle: matched?.title ?? null,
    }));
  };

  const handleHabitChange = (habitId: string) => {
    setSelectedHabitId(habitId);
    const matched = habits.find((h) => h.id === habitId) ?? null;
    if (matched) {
      setTimer((prev) => ({
        ...prev,
        taskId: null,
        taskTitle: `Habit: ${matched.name}`,
      }));
    } else if (!timer.taskId) {
      setTimer((prev) => ({
        ...prev,
        taskTitle: null,
      }));
    }
  };

  const handleStartOrResume = async () => {
    setError(null);
    setStatusMessage(null);
    setSubmitting(true);
    const isResuming = Boolean(timer.sessionId);

    try {
      if (!timer.sessionId) {
        const started = await focusService.startSession({
          taskId: timer.taskId,
          mode: toApiFocusMode(timer.mode),
          plannedDurationSec: timer.plannedSeconds,
          notes: selectedHabit ? `Habit: ${selectedHabit.name}` : undefined,
          clientId,
        });
        applyServerSession(started);
      } else {
        const resumed = await focusService.resumeSession(
          timer.sessionId,
          clientId,
        );
        applyServerSession(resumed);
      }

      toast.info(
        isResuming
          ? "Session resumed"
          : `${MODE_LABELS[timer.mode]} session started`,
        {
          description: timer.taskTitle
            ? timer.taskTitle
            : `${Math.round(timer.plannedSeconds / 60)}m block active.`,
        },
      );
    } catch (err) {
      // Gracefully reconcile to active session on 409 Conflict
      const conflictSession = extractActiveSessionConflict(err);
      if (conflictSession) {
        applyServerSession(conflictSession);
        toast.info("Synced to active focus session", {
          description: conflictSession.task?.title
            ? `Already running: ${conflictSession.task.title}`
            : "Restored your active session from the server.",
        });
        return;
      }

      const msg = extractApiErrorMessage(err, "Could not start focus session.");
      setError(msg);
      toast.error("Could not start session", { description: msg });
    } finally {
      setSubmitting(false);
    }
  };

  const openPauseContextModal = (intent: PauseContextIntent) => {
    setPauseModalIntent(intent);
    setPauseModalOpen(true);
  };

  const handlePauseOrAbandonSubmit = async (
    payload: PauseContextSubmission,
  ) => {
    if (!timer.sessionId) {
      setPauseModalOpen(false);
      return;
    }

    setSubmitting(true);
    setError(null);

    try {
      if (pauseModalIntent === "pause") {
        const result = await focusService.pauseSession(timer.sessionId, {
          ...payload,
          clientId,
        });
        applyServerSession(result.session);
        if (result.contextSnapshot) {
          setLatestContextSnapshot(result.contextSnapshot);
        }
        setPauseModalOpen(false);
        toast.info("Session paused", {
          description: result.contextSnapshot
            ? "Saved your context breadcrumb for quick recovery."
            : "Synced pause state across your open tabs.",
        });
      } else {
        const result = await focusService.abandonSession(timer.sessionId, {
          ...payload,
          clientId,
        });
        applyServerSession(result.session);
        if (result.contextSnapshot) {
          setLatestContextSnapshot(result.contextSnapshot);
        }
        setPauseModalOpen(false);
        setStatusMessage("Focus session ended early.");
        toast.info("Session ended early", {
          description: result.contextSnapshot
            ? "Context breadcrumb saved for your next block."
            : "Timer reset and ready for your next block.",
        });
        await loadData();
      }
    } catch (err) {
      const msg = extractApiErrorMessage(
        err,
        pauseModalIntent === "pause"
          ? "Could not pause focus session."
          : "Could not end focus session.",
      );
      setError(msg);
      toast.error("Action failed", { description: msg });
    } finally {
      setSubmitting(false);
    }
  };

  const handleIdleReset = () => {
    const idle = createIdleTimerState(
      timer.mode,
      customMinutes,
      timer.taskId,
      timer.taskTitle,
    );
    setTimer(idle);
    savePersistedTimerState(idle);
    setStatusMessage(null);
    toast.info("Timer reset");
  };

  const handleApplyAdaptivePreset = (minutes: 25 | 50) => {
    if (timer.running || timer.sessionId) return;
    setCustomMinutes(minutes);
    const next = createIdleTimerState(
      "FOCUS",
      minutes,
      timer.taskId,
      timer.taskTitle,
    );
    setTimer(next);
    savePersistedTimerState(next);
    const msg = `Preset switched to ${minutes}m ${minutes === 50 ? "deep-work block" : "micro-sprint"}.`;
    setStatusMessage(msg);
    toast.success("Adaptive preset applied", { description: msg });
  };

  const showSlumpOrRiskBanner = Boolean(
    energyProfile &&
      energyProfile.totalSessions30d > 0 &&
      (energyProfile.isInSlumpWindow || energyProfile.highAbandonmentRisk),
  );

  const showPeakBanner = Boolean(
    energyProfile &&
      !showSlumpOrRiskBanner &&
      energyProfile.hasEnoughData &&
      energyProfile.isInPeakWindow &&
      energyProfile.recommendedSessionLength === 50,
  );

  const adaptiveBanner = showSlumpOrRiskBanner
    ? {
        tone: "warning" as const,
        recommendedMinutes: 25 as const,
        headline: energyProfile!.isInSlumpWindow
          ? `Energy dip detected (${energyProfile!.slumpWindow?.label ?? "current window"}) — switch to a 25m micro-sprint`
          : `Higher session drop-off detected (${energyProfile!.recent7dAbandonedRate}% cancelled in 7d) — try a 25m micro-sprint`,
        subtext: energyProfile!.actionableInsight,
      }
    : showPeakBanner
      ? {
          tone: "peak" as const,
          recommendedMinutes: 50 as const,
          headline: `Peak focus window active (${energyProfile!.peakWindow?.label}) — ready for a 50m deep-work block`,
          subtext: energyProfile!.actionableInsight,
        }
      : null;

  const isPresetAlreadyApplied =
    adaptiveBanner !== null &&
    timer.mode === "FOCUS" &&
    Math.round(timer.plannedSeconds / 60) === adaptiveBanner.recommendedMinutes;

  const effectiveSseStatus: SseConnectionStatus = user
    ? sseStatus
    : "disconnected";

  const syncLabel =
    effectiveSseStatus === "connected"
      ? "Live Sync"
      : effectiveSseStatus === "reconnecting"
        ? "Reconnecting"
        : effectiveSseStatus === "connecting"
          ? "Connecting"
          : "Offline";

  const syncToneClass =
    effectiveSseStatus === "connected"
      ? "border-emerald-200/80 bg-emerald-50/70 text-emerald-700 dark:border-emerald-900/60 dark:bg-emerald-950/35 dark:text-emerald-300"
      : effectiveSseStatus === "reconnecting"
        ? "border-amber-200/80 bg-amber-50/70 text-amber-700 dark:border-amber-900/60 dark:bg-amber-950/35 dark:text-amber-300"
        : "border-zinc-200 bg-zinc-50 text-zinc-600 dark:border-zinc-800 dark:bg-zinc-800/60 dark:text-zinc-400";

  const syncDotClass =
    effectiveSseStatus === "connected"
      ? "bg-emerald-500"
      : effectiveSseStatus === "reconnecting"
        ? "bg-amber-500"
        : "bg-zinc-400";

  const activeContextSnapshot =
    timer.taskId && latestContextSnapshot?.taskId === timer.taskId
      ? latestContextSnapshot
      : null;

  const linkedTaskTitleForModal = timer.taskId
    ? (selectedTask?.title ?? timer.taskTitle ?? "Linked task")
    : null;

  return (
    <div className="space-y-8">
      <ScrollReveal immediate yOffset={10}>
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
              Focus mode
            </h1>
            <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
              Run distraction-free work blocks synced live across tabs and devices.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setAiBreakdownOpen(true)}
            >
              <Sparkles
                className="h-4 w-4 text-teal-700 dark:text-teal-400"
                aria-hidden="true"
              />
              AI Break Down Session
            </Button>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setCompanionQrOpen(true)}
              data-testid="open-companion-qr-btn"
            >
              <QrCode className="h-4 w-4" aria-hidden="true" />
              Mirror to Phone
            </Button>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setSanctuaryOpen(true)}
              data-testid="open-3d-sanctuary-btn"
            >
              <Box className="h-4 w-4" aria-hidden="true" />
              3D Sanctuary
            </Button>
          </div>
        </div>
      </ScrollReveal>

      {error && <ErrorBanner message={error} onRetry={loadData} />}

      {/* Contextual Adaptive Burnout & Energy Banner */}
      <AnimatePresence initial={false}>
        {adaptiveBanner && (
          <motion.div
            key={adaptiveBanner.headline}
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={{ duration: 0.26, ease: FOCUS_EASE }}
            role="region"
            aria-label="Adaptive energy recommendation"
            data-testid="focus-energy-banner"
            className={`flex flex-col gap-3 rounded-xl border px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between ${
              adaptiveBanner.tone === "warning"
                ? "border-amber-200 bg-amber-50/80 text-amber-950 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-100"
                : "border-teal-200 bg-teal-50/70 text-zinc-900 dark:border-teal-900/60 dark:bg-teal-950/30 dark:text-zinc-100"
            }`}
          >
            <div className="flex items-start gap-3">
              {adaptiveBanner.tone === "warning" ? (
                <AlertTriangle
                  className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400"
                  aria-hidden="true"
                />
              ) : (
                <Activity
                  className="mt-0.5 h-4 w-4 shrink-0 text-teal-700 dark:text-teal-400"
                  aria-hidden="true"
                />
              )}
              <div className="min-w-0">
                <p className="text-sm font-medium">{adaptiveBanner.headline}</p>
                <p className="mt-0.5 text-xs text-zinc-600 dark:text-zinc-300">
                  {adaptiveBanner.subtext}
                </p>
              </div>
            </div>

            <Button
              size="sm"
              variant={isPresetAlreadyApplied ? "ghost" : "secondary"}
              disabled={
                Boolean(timer.running || timer.sessionId) ||
                isPresetAlreadyApplied
              }
              onClick={() =>
                handleApplyAdaptivePreset(adaptiveBanner.recommendedMinutes)
              }
              data-testid="apply-recommended-preset"
              className="shrink-0 self-start sm:self-center"
            >
              {isPresetAlreadyApplied
                ? `${adaptiveBanner.recommendedMinutes}m preset active`
                : `Apply ${adaptiveBanner.recommendedMinutes}m preset`}
            </Button>
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {statusMessage && (
          <motion.div
            key={statusMessage}
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={{ duration: 0.2, ease: FOCUS_EASE }}
            role="status"
            className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm font-medium text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-200"
          >
            <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{statusMessage}</span>
          </motion.div>
        )}
      </AnimatePresence>

      <div className="grid grid-cols-1 gap-8 lg:grid-cols-12">
        {/* Main Timer Column */}
        <ScrollReveal immediate delay={0.04} className="space-y-6 lg:col-span-7">
          {/* Task Context Recovery Breadcrumb (above timer when linked task has a saved snapshot) */}
          <ResumeContextBanner
            snapshot={activeContextSnapshot}
            taskTitle={selectedTask?.title ?? timer.taskTitle}
          />

          <section
            aria-label="Focus timer"
            className="surface-card rounded-2xl p-6 sm:p-8"
          >
            {/* Timer Header: Mode Tabs + Live Sync Status */}
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div
                role="tablist"
                aria-label="Session mode"
                className="inline-flex w-full rounded-lg border border-line bg-subtle p-1 sm:w-auto"
              >
                {(["FOCUS", "SHORT_BREAK", "LONG_BREAK"] as FocusMode[]).map(
                  (mode) => {
                    const active = timer.mode === mode;
                    return (
                      <button
                        key={mode}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        disabled={timer.running || Boolean(timer.sessionId)}
                        onClick={() => handleSelectMode(mode)}
                        className={`relative min-h-[34px] flex-1 cursor-pointer rounded-md px-3.5 py-1.5 text-xs font-medium whitespace-nowrap transition-colors sm:flex-none disabled:cursor-not-allowed ${
                          active
                            ? "text-ink"
                            : "text-ink-muted hover:text-ink"
                        }`}
                      >
                        {active && (
                          <motion.span
                            layoutId="focus-mode-tab-indicator"
                            transition={SPRING_TAB}
                            aria-hidden="true"
                            className="absolute inset-0 rounded-md bg-surface shadow-2xs ring-1 ring-line"
                          />
                        )}
                        <span className="relative z-10">{MODE_LABELS[mode]}</span>
                      </button>
                    );
                  },
                )}
              </div>

              <span
                data-testid="timer-sync-indicator"
                data-sync-status={effectiveSseStatus}
                className={`inline-flex items-center gap-1.5 self-start rounded-full border px-2.5 py-1 text-xs font-medium whitespace-nowrap sm:self-center ${syncToneClass}`}
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${syncDotClass}`}
                  aria-hidden="true"
                />
                {syncLabel}
              </span>
            </div>

            {/* Precision Radial Chronometer Display */}
            <div className="my-8 flex flex-col items-center text-center">
              <div className="relative flex h-[236px] w-[236px] items-center justify-center sm:h-[260px] sm:w-[260px]">
                <svg
                  viewBox="0 0 240 240"
                  className="h-full w-full -rotate-90"
                  aria-hidden="true"
                >
                  {/* Subtle 12-interval architectural dial ticks */}
                  {Array.from({ length: 12 }).map((_, i) => {
                    const angle = (i * 30 * Math.PI) / 180;
                    const x1 = 120 + Math.cos(angle) * 112;
                    const y1 = 120 + Math.sin(angle) * 112;
                    const x2 = 120 + Math.cos(angle) * 117;
                    const y2 = 120 + Math.sin(angle) * 117;
                    return (
                      <line
                        key={i}
                        x1={x1}
                        y1={y1}
                        x2={x2}
                        y2={y2}
                        stroke="currentColor"
                        strokeWidth={i % 3 === 0 ? "1.6" : "1"}
                        className="text-line-strong/70"
                      />
                    );
                  })}
                  {/* Track */}
                  <circle
                    cx="120"
                    cy="120"
                    r="102"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="4.5"
                    className="text-subtle"
                  />
                  {/* Active Progress Arc */}
                  <circle
                    cx="120"
                    cy="120"
                    r="102"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="5"
                    strokeLinecap="round"
                    strokeDasharray={2 * Math.PI * 102}
                    strokeDashoffset={
                      2 * Math.PI * 102 * (1 - Math.min(100, Math.max(0, progressPct)) / 100)
                    }
                    className={`transition-[stroke-dashoffset] duration-300 ease-out ${
                      timer.mode === "FOCUS"
                        ? "text-brand"
                        : "text-indigo-500 dark:text-indigo-400"
                    }`}
                  />
                </svg>

                <div className="absolute inset-0 flex flex-col items-center justify-center px-6">
                  <span className="font-mono text-[11px] font-medium uppercase tracking-[0.12em] text-ink-muted">
                    {timer.running
                      ? MODE_LABELS[timer.mode]
                      : timer.sessionId
                        ? "Paused"
                        : "Ready"}
                  </span>
                  <p
                    data-testid="focus-clock"
                    className="mt-1.5 font-mono text-5xl font-semibold tracking-tight tabular-nums text-ink sm:text-[56px]"
                  >
                    {formatTimerClock(remainingSeconds)}
                  </p>
                  <span className="mt-1.5 font-mono text-[11px] tabular-nums text-ink-muted">
                    {progressPct > 0
                      ? `${Math.round(progressPct)}% elapsed`
                      : `${Math.round(timer.plannedSeconds / 60)}m block`}
                  </span>
                </div>
              </div>

              <p className="mt-4 max-w-md truncate text-sm text-ink-secondary">
                {timer.taskTitle
                  ? `Working on: ${timer.taskTitle}`
                  : "No task or habit linked — optional below"}
              </p>
            </div>

            {/* Primary Controls */}
            <div className="flex flex-wrap items-center justify-center gap-2.5">
              {!timer.running ? (
                <Button
                  size="lg"
                  variant="accent"
                  loading={submitting}
                  onClick={handleStartOrResume}
                  data-testid="focus-start-resume-btn"
                  className="min-w-[164px]"
                >
                  <Play className="h-4 w-4" aria-hidden="true" />
                  {timer.sessionId ? "Resume" : "Start session"}
                </Button>
              ) : (
                <Button
                  size="lg"
                  variant="secondary"
                  disabled={submitting}
                  onClick={() => openPauseContextModal("pause")}
                  data-testid="focus-pause-btn"
                  className="min-w-[140px]"
                >
                  <Pause className="h-4 w-4" aria-hidden="true" />
                  Pause
                </Button>
              )}

              {timer.sessionId && (
                <Button
                  size="lg"
                  variant="secondary"
                  disabled={submitting}
                  onClick={() => handleCompleteActiveSession(timer)}
                  data-testid="focus-complete-btn"
                >
                  <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                  Complete &amp; log
                </Button>
              )}

              {timer.sessionId ? (
                <Button
                  size="lg"
                  variant="ghost"
                  disabled={submitting}
                  onClick={() => openPauseContextModal("abandon")}
                  data-testid="focus-end-early-btn"
                >
                  <Square className="h-3.5 w-3.5" aria-hidden="true" />
                  End early
                </Button>
              ) : (
                <Button
                  size="lg"
                  variant="ghost"
                  disabled={submitting}
                  onClick={handleIdleReset}
                >
                  <RotateCcw className="h-4 w-4" aria-hidden="true" />
                  Reset
                </Button>
              )}
            </div>

            {/* Session Configuration */}
            <div className="mt-8 grid grid-cols-1 gap-4 border-t border-line pt-6 sm:grid-cols-3">
              <div className="space-y-1.5">
                <label
                  htmlFor="focus-task-select"
                  className="block text-xs font-medium text-ink-secondary"
                >
                  Linked task
                </label>
                <select
                  id="focus-task-select"
                  value={timer.taskId ?? ""}
                  onChange={(e) => handleTaskChange(e.target.value)}
                  disabled={timer.running || Boolean(timer.sessionId)}
                  className="min-h-[38px] w-full rounded-lg border border-line-strong bg-surface px-3 text-sm text-ink focus:border-brand focus:outline-none disabled:opacity-60"
                >
                  <option value="">No task linked</option>
                  {openTasks.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.title}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="focus-habit-select"
                  className="block text-xs font-medium text-ink-secondary"
                >
                  Linked habit
                </label>
                <select
                  id="focus-habit-select"
                  value={selectedHabitId}
                  onChange={(e) => handleHabitChange(e.target.value)}
                  disabled={timer.running || Boolean(timer.sessionId)}
                  className="min-h-[38px] w-full rounded-lg border border-line-strong bg-surface px-3 text-sm text-ink focus:border-brand focus:outline-none disabled:opacity-60"
                >
                  <option value="">No habit linked</option>
                  {habits.map((h) => (
                    <option key={h.id} value={h.id}>
                      {h.name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="focus-duration-input"
                  className="block text-xs font-medium text-ink-secondary"
                >
                  Duration (min)
                </label>
                <input
                  id="focus-duration-input"
                  type="number"
                  min={1}
                  max={120}
                  value={customMinutes}
                  disabled={timer.running || Boolean(timer.sessionId)}
                  onChange={(e) =>
                    handleDurationChange(
                      Number.parseInt(e.target.value, 10) || 25,
                    )
                  }
                  className="min-h-[38px] w-full rounded-lg border border-line-strong bg-surface px-3 font-mono text-sm tabular-nums text-ink focus:border-brand focus:outline-none disabled:opacity-60"
                />
              </div>
            </div>
          </section>

          {/* Guardrail Card: Previous Mistakes to Avoid */}
          <AnimatePresence>
            {activePitfalls.length > 0 && (
              <motion.section
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={{ duration: 0.2, ease: FOCUS_EASE }}
                aria-label="Previous mistakes to avoid"
                data-testid="focus-pitfalls-guardrail"
                className="rounded-xl border border-amber-200 bg-amber-50/70 p-5 dark:border-amber-900/60 dark:bg-amber-950/25"
              >
                <h2 className="flex items-center gap-2 text-sm font-semibold text-amber-950 dark:text-amber-100">
                  <AlertTriangle
                    className="h-4 w-4 text-amber-600 dark:text-amber-400"
                    aria-hidden="true"
                  />
                  Guardrails — Previous mistakes to avoid
                </h2>
                <p className="mt-1 text-xs text-amber-900/80 dark:text-amber-200/80">
                  Keep these front-of-mind during this block so they don&apos;t break your flow.
                </p>
                <ul className="mt-3 space-y-1.5 text-sm text-amber-950 dark:text-amber-100">
                  {activePitfalls.map((pitfall, idx) => (
                    <li key={idx} className="flex items-start gap-2">
                      <span
                        className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-amber-600"
                        aria-hidden="true"
                      />
                      <span>{pitfall}</span>
                    </li>
                  ))}
                </ul>
              </motion.section>
            )}
          </AnimatePresence>

          {/* Optional AI Sprint Checklist */}
          <AnimatePresence>
            {focusPlan && (
              <motion.section
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={{ duration: 0.2, ease: FOCUS_EASE }}
                aria-label="AI focus sprint checklist"
                className="rounded-xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900"
              >
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                      Session sprint plan
                    </h2>
                    <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
                      {focusPlan.strategySummary}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setFocusPlan(null);
                      setCompletedSprintIndexes([]);
                    }}
                    className="cursor-pointer text-xs text-zinc-400 hover:text-zinc-700"
                  >
                    Clear
                  </button>
                </div>

                <ul className="mt-3 divide-y divide-zinc-200 border-t border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
                  {focusPlan.steps.map((step, idx) => {
                    const done = completedSprintIndexes.includes(idx);
                    return (
                      <li
                        key={`${step.title}-${idx}`}
                        className="flex items-start gap-3 py-2.5"
                      >
                        <motion.button
                          type="button"
                          whileTap={TACTILE_TAP}
                          onClick={() =>
                            setCompletedSprintIndexes((prev) =>
                              prev.includes(idx)
                                ? prev.filter((item) => item !== idx)
                                : [...prev, idx],
                            )
                          }
                          aria-pressed={done}
                          className={`mt-0.5 flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded border transition-colors ${
                            done
                              ? "border-emerald-600 bg-emerald-600 text-white"
                              : "border-zinc-300 bg-white dark:border-zinc-600 dark:bg-zinc-900"
                          }`}
                        >
                          {done && (
                            <Check className="h-3.5 w-3.5" aria-hidden="true" />
                          )}
                        </motion.button>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-2">
                            <p
                              className={`text-sm font-medium ${
                                done
                                  ? "text-zinc-400 line-through"
                                  : "text-zinc-900 dark:text-zinc-100"
                              }`}
                            >
                              {step.title}
                            </p>
                            <span className="font-mono text-xs tabular-nums text-zinc-400">
                              {step.estimatedMinutes}m
                            </span>
                          </div>
                          {step.description && (
                            <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
                              {step.description}
                            </p>
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </motion.section>
            )}
          </AnimatePresence>
        </ScrollReveal>

        {/* Right Column: Real Stats & Recent Sessions */}
        <div className="space-y-6 lg:col-span-5">
          <ScrollReveal immediate delay={0.08}>
            <div className="surface-card grid grid-cols-3 divide-x divide-line overflow-hidden rounded-xl">
              <div className="p-4">
                <p className="text-xs text-ink-muted">Today</p>
                <p className="mt-1 font-mono text-xl font-semibold tabular-nums text-ink">
                  {overview ? (
                    <AnimatedNumber
                      value={overview.todayFocusMinutes}
                      format={(v) => formatMinutesHuman(Math.round(v))}
                    />
                  ) : (
                    "—"
                  )}
                </p>
              </div>
              <div className="p-4">
                <p className="text-xs text-ink-muted">Sessions</p>
                <p className="mt-1 font-mono text-xl font-semibold tabular-nums text-ink">
                  {overview ? (
                    <AnimatedNumber value={overview.todayCompletedSessions} />
                  ) : (
                    "—"
                  )}
                </p>
              </div>
              <div className="p-4">
                <p className="text-xs text-ink-muted">7 days</p>
                <p className="mt-1 font-mono text-xl font-semibold tabular-nums text-ink">
                  {overview ? (
                    <AnimatedNumber
                      value={overview.weeklyFocusMinutes}
                      format={(v) => formatMinutesHuman(Math.round(v))}
                    />
                  ) : (
                    "—"
                  )}
                </p>
              </div>
            </div>
          </ScrollReveal>

          <ScrollReveal delay={0.1}>
            <section
              aria-labelledby="recent-sessions-heading"
              className="space-y-3"
            >
              <div className="flex items-center justify-between gap-2">
                <h2
                  id="recent-sessions-heading"
                  className="text-sm font-semibold text-ink"
                >
                  Recent sessions
                </h2>
                {energyProfile && energyProfile.totalSessions30d > 0 && (
                  <span className="font-mono text-xs tabular-nums text-ink-muted">
                    Capacity {energyProfile.cognitiveCapacityScore}/100
                  </span>
                )}
              </div>

              {!overview || overview.recentSessions.length === 0 ? (
                <EmptyState
                  title="No focus sessions logged yet"
                  description="Start a timer and complete a session to see your real deep-work history here."
                />
              ) : (
                <StaggerGroup
                  immediate
                  className="surface-card divide-y divide-line overflow-hidden rounded-xl"
                >
                  {overview.recentSessions.slice(0, 8).map((s) => (
                    <StaggerItem
                      key={s.id}
                      className="flex items-center justify-between gap-3 px-4 py-3 text-sm transition-colors hover:bg-subtle/50"
                    >
                      <div className="min-w-0">
                        <p className="truncate font-medium text-ink">
                          {s.taskTitle || MODE_LABELS[s.sessionType]}
                        </p>
                        <p className="text-xs text-ink-muted">
                          {MODE_LABELS[s.sessionType]} ·{" "}
                          {s.state === "ABANDONED"
                            ? "Ended early"
                            : s.status === "COMPLETED"
                              ? "Completed"
                              : s.status === "CANCELLED"
                                ? "Cancelled"
                                : "In progress"}
                        </p>
                      </div>
                      <span className="shrink-0 font-mono text-xs font-medium tabular-nums text-ink-secondary">
                        {Math.max(1, Math.round(s.actualSeconds / 60))}m
                      </span>
                    </StaggerItem>
                  ))}
                </StaggerGroup>
              )}
            </section>
          </ScrollReveal>
        </div>
      </div>

      {/* Interruption Logger & Context Snapshot Modal */}
      <PauseContextModal
        open={pauseModalOpen}
        intent={pauseModalIntent}
        taskTitle={linkedTaskTitleForModal}
        submitting={submitting}
        onCancel={() => setPauseModalOpen(false)}
        onSubmit={handlePauseOrAbandonSubmit}
      />

      {/* AI Focus Session Breakdown Modal */}
      <AiUniversalBreakdownModal
        open={aiBreakdownOpen}
        onClose={() => setAiBreakdownOpen(false)}
        contextType="focus"
        initialPrompt={timer.taskTitle ?? ""}
        targetMinutes={customMinutes}
        onApplyFocusPlan={(plan) => {
          setFocusPlan(plan);
          setCompletedSprintIndexes([]);
          toast.success("Focus sprint plan ready", {
            description: `${plan.steps.length} mini-sprints loaded for this block.`,
          });
        }}
      />

      {/* Mobile QR Focus Companion Modal */}
      <CompanionQrModal
        open={companionQrOpen}
        onClose={() => setCompanionQrOpen(false)}
      />

      {/* Full-bleed 3D Ambient Focus Sanctuary */}
      <FocusSanctuary3D
        open={sanctuaryOpen}
        onClose={() => setSanctuaryOpen(false)}
        remainingSeconds={remainingSeconds}
        plannedSeconds={timer.plannedSeconds}
        running={timer.running}
        label={timer.taskTitle || `${MODE_LABELS[timer.mode]} session`}
        onToggleRun={() => {
          if (timer.running) {
            setSanctuaryOpen(false);
            openPauseContextModal("pause");
          } else {
            void handleStartOrResume();
          }
        }}
        onReset={() => {
          if (timer.sessionId) {
            setSanctuaryOpen(false);
            openPauseContextModal("abandon");
          } else {
            handleIdleReset();
          }
        }}
      />
    </div>
  );
}
