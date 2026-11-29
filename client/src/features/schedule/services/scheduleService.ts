import { apiClient } from "../../../lib/api";
import type { DailyCapacityDTO } from "../../../../../shared/types/calibration";
import type {
  CalendarConnectionStatusDTO,
  CalendarEventDTO,
  DayScheduleDTO,
  ProposedBlockDTO,
  RippleRebalanceChangeDTO,
  RippleRebalancePreviewDTO,
  TimeBlockDTO,
  TimeBlockStatus,
  TimeBlockWindowType,
} from "../../../../../shared/types/schedule";

export type {
  CalendarConnectionStatusDTO,
  CalendarEventDTO,
  DailyCapacityDTO,
  DayScheduleDTO,
  ProposedBlockDTO,
  RippleRebalanceChangeDTO,
  RippleRebalancePreviewDTO,
  TimeBlockDTO,
  TimeBlockStatus,
  TimeBlockWindowType,
};

export interface CalendarSyncResultDTO {
  synced: boolean;
  upsertedCount: number;
  deletedCount: number;
  usedIncrementalSync: boolean;
  lastSyncedAt: string | null;
}

export interface UnscheduledTaskDTO {
  id: string;
  title: string;
  priority: "HIGH" | "MEDIUM" | "LOW";
  estimatedMinutes: number;
  reason: string;
}

export interface ProposeScheduleResponseDTO {
  date: string;
  proposedBlocks: ProposedBlockDTO[];
  unscheduledTasks: UnscheduledTaskDTO[];
}

export interface LockBlockInput {
  taskId: string;
  title: string;
  startAt: string;
  endAt: string;
  windowType: TimeBlockWindowType;
}

export interface RebalanceCommitMoveInput {
  blockId: string;
  newStartAt?: string | null;
  newEndAt?: string | null;
  dismiss?: boolean;
}

export interface MorningOverdueTaskDTO {
  id: string;
  title: string;
  priority: "LOW" | "MEDIUM" | "HIGH";
  status: "TODO" | "IN_PROGRESS" | "COMPLETED";
  dueDate: string;
  daysOverdue: number;
  estimatedPomodoros: number;
  estimatedMinutes: number;
  categoryId: string | null;
  categoryName: string | null;
}

export interface MorningRitualDataDTO {
  date: string;
  timezone: string;
  overdueTasks: MorningOverdueTaskDTO[];
  todayCapacity: DailyCapacityDTO;
  todayEvents: CalendarEventDTO[];
  proposedBlocks: ProposedBlockDTO[];
  unscheduledTasks: UnscheduledTaskDTO[];
}

export type TriageAction = "today" | "tomorrow" | "archive";

export interface TriageDecisionInput {
  taskId: string;
  action: TriageAction;
}

export interface MorningTriageResultDTO {
  updatedCount: number;
  todayDate: string;
  tomorrowDate: string;
  decisions: TriageDecisionInput[];
}

export interface EveningRitualDataDTO {
  date: string;
  timezone: string;
  plannedPomodoros: number;
  completedPomodoros: number;
  focusMinutes: number;
  completedTasksCount: number;
  openTodayTasksCount: number;
  interruptionBreakdown: Record<string, number>;
  habitsCompletedCount: number;
  habitsTotalCount: number;
  markdownSummary: string;
}

export const scheduleService = {
  // --- Calendar ---
  async getCalendarStatus(): Promise<CalendarConnectionStatusDTO> {
    const res = await apiClient.get<{
      success: true;
      data: CalendarConnectionStatusDTO;
    }>("/calendar/status");
    return res.data.data;
  },

  async getGoogleAuthUrl(): Promise<{ url: string }> {
    const res = await apiClient.get<{
      success: true;
      data: { url: string };
    }>("/calendar/google/auth-url");
    return res.data.data;
  },

  async syncCalendar(): Promise<CalendarSyncResultDTO> {
    const res = await apiClient.post<{
      success: true;
      data: CalendarSyncResultDTO;
    }>("/calendar/sync");
    return res.data.data;
  },

  async updateCalendarSettings(
    writeBackEnabled: boolean,
  ): Promise<CalendarConnectionStatusDTO> {
    const res = await apiClient.patch<{
      success: true;
      data: CalendarConnectionStatusDTO;
    }>("/calendar/settings", { writeBackEnabled });
    return res.data.data;
  },

  async disconnectCalendar(): Promise<{ disconnected: boolean }> {
    const res = await apiClient.delete<{
      success: true;
      data: { disconnected: boolean };
    }>("/calendar/disconnect");
    return res.data.data;
  },

  async addManualEvent(payload: {
    title: string;
    startAt: string;
    endAt: string;
  }): Promise<CalendarEventDTO> {
    const res = await apiClient.post<{
      success: true;
      data: CalendarEventDTO;
    }>("/calendar/events/manual", payload);
    return res.data.data;
  },

  async deleteCalendarEvent(id: string): Promise<{ deleted: boolean; id: string }> {
    const res = await apiClient.delete<{
      success: true;
      data: { deleted: boolean; id: string };
    }>(`/calendar/events/${id}`);
    return res.data.data;
  },

  // --- Schedule ---
  async getDaySchedule(date?: string): Promise<DayScheduleDTO> {
    const query = date ? `?date=${encodeURIComponent(date)}` : "";
    const res = await apiClient.get<{
      success: true;
      data: DayScheduleDTO;
    }>(`/schedule/day${query}`);
    return res.data.data;
  },

  async proposeSchedule(
    date?: string,
    options?: { bufferMinutes?: number; taskIds?: string[] },
  ): Promise<ProposeScheduleResponseDTO> {
    const res = await apiClient.post<{
      success: true;
      data: ProposeScheduleResponseDTO;
    }>("/schedule/propose", {
      ...(date ? { date } : {}),
      ...(options?.bufferMinutes !== undefined
        ? { bufferMinutes: options.bufferMinutes }
        : {}),
      ...(options?.taskIds?.length ? { taskIds: options.taskIds } : {}),
    });
    return res.data.data;
  },

  async lockBlocks(
    blocks: LockBlockInput[],
    writeToGoogle?: boolean,
  ): Promise<TimeBlockDTO[]> {
    const res = await apiClient.post<{
      success: true;
      data: { blocks: TimeBlockDTO[] };
    }>("/schedule/lock", {
      blocks,
      ...(writeToGoogle !== undefined ? { writeToGoogle } : {}),
    });
    return res.data.data.blocks;
  },

  async previewRebalance(
    date?: string,
    bufferMinutes?: number,
  ): Promise<RippleRebalancePreviewDTO> {
    const res = await apiClient.post<{
      success: true;
      data: RippleRebalancePreviewDTO;
    }>("/schedule/rebalance/preview", {
      ...(date ? { date } : {}),
      ...(bufferMinutes !== undefined ? { bufferMinutes } : {}),
    });
    return res.data.data;
  },

  async commitRebalance(
    moves: RebalanceCommitMoveInput[],
  ): Promise<TimeBlockDTO[]> {
    const res = await apiClient.post<{
      success: true;
      data: { updatedBlocks: TimeBlockDTO[] };
    }>("/schedule/rebalance/commit", { moves });
    return res.data.data.updatedBlocks;
  },

  async updateBlock(
    id: string,
    payload: {
      title?: string;
      startAt?: string;
      endAt?: string;
      status?: TimeBlockStatus;
      windowType?: TimeBlockWindowType;
    },
  ): Promise<TimeBlockDTO> {
    const res = await apiClient.patch<{
      success: true;
      data: TimeBlockDTO;
    }>(`/schedule/blocks/${id}`, payload);
    return res.data.data;
  },

  async deleteBlock(id: string): Promise<{ deleted: boolean; id: string }> {
    const res = await apiClient.delete<{
      success: true;
      data: { deleted: boolean; id: string };
    }>(`/schedule/blocks/${id}`);
    return res.data.data;
  },

  // --- Rituals ---
  async getMorningRitual(): Promise<MorningRitualDataDTO> {
    const res = await apiClient.get<{
      success: true;
      data: MorningRitualDataDTO;
    }>("/rituals/morning");
    return res.data.data;
  },

  async submitMorningTriage(
    decisions: TriageDecisionInput[],
  ): Promise<MorningTriageResultDTO> {
    const res = await apiClient.post<{
      success: true;
      data: MorningTriageResultDTO;
    }>("/rituals/morning/triage", { decisions });
    return res.data.data;
  },

  async getEveningRitual(): Promise<EveningRitualDataDTO> {
    const res = await apiClient.get<{
      success: true;
      data: EveningRitualDataDTO;
    }>("/rituals/evening");
    return res.data.data;
  },
};
