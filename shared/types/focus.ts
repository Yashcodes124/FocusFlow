export type FocusSessionState =
  | "RUNNING"
  | "PAUSED"
  | "COMPLETED"
  | "ABANDONED";

export type InterruptionSource =
  | "MEETING"
  | "SLACK_OR_CHAT"
  | "BLOCKER"
  | "CONTEXT_SWITCH"
  | "FATIGUE"
  | "OTHER";

export interface FocusInterruptionDTO {
  id: string;
  sessionId: string;
  userId: string;
  source: InterruptionSource;
  note: string | null;
  resumedAt: string | null;
  createdAt: string;
}

export interface TaskContextSnapshotDTO {
  id: string;
  taskId: string;
  userId: string;
  sessionId: string | null;
  stoppedAt: string;
  nextMicroStep: string;
  referenceUrl: string | null;
  createdAt: string;
}

export interface ActiveFocusSessionTaskDTO {
  id: string;
  title: string;
  priority: "LOW" | "MEDIUM" | "HIGH";
  status: "TODO" | "IN_PROGRESS" | "COMPLETED";
  pitfallsToAvoid?: string[];
}

export interface ActiveFocusSessionDTO {
  id: string;
  userId: string;
  taskId: string | null;
  sessionType: "FOCUS" | "SHORT_BREAK" | "LONG_BREAK";
  state: FocusSessionState;
  plannedDurationSec: number;
  elapsedSec: number;
  remainingSec: number;
  startedAt: string;
  pausedAt: string | null;
  lastResumedAt: string | null;
  endedAt: string | null;
  notes: string | null;
  task: ActiveFocusSessionTaskDTO | null;
  latestContextSnapshot?: TaskContextSnapshotDTO | null;
  interruptions?: FocusInterruptionDTO[];
  serverTime: string;
}

export type FocusSseEvent =
  | {
      type: "focus.updated";
      session: ActiveFocusSessionDTO;
      clientId?: string | null;
      emittedAt: string;
    }
  | {
      type: "focus.completed";
      session: ActiveFocusSessionDTO;
      clientId?: string | null;
      emittedAt: string;
    }
  | {
      type: "focus.abandoned";
      session: ActiveFocusSessionDTO;
      clientId?: string | null;
      emittedAt: string;
    };
