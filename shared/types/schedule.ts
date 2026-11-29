import { z } from "zod";

export const TIME_BLOCK_STATUSES = [
  "PROPOSED",
  "LOCKED",
  "COMPLETED",
  "DISMISSED",
] as const;

export const TIME_BLOCK_WINDOW_TYPES = ["DEEP", "SHALLOW"] as const;

export const CALENDAR_EVENT_SOURCES = ["GOOGLE", "MANUAL"] as const;

export const RIPPLE_REBALANCE_OUTCOMES = [
  "UNCHANGED",
  "MOVED",
  "UNSCHEDULED",
] as const;

export const MORNING_TRIAGE_ACTIONS = [
  "KEEP_TODAY",
  "DEFER_TOMORROW",
  "COMPLETE",
  "DISMISS",
] as const;

export const timeBlockStatusSchema = z.enum(TIME_BLOCK_STATUSES);
export const timeBlockWindowTypeSchema = z.enum(TIME_BLOCK_WINDOW_TYPES);
export const calendarEventSourceSchema = z.enum(CALENDAR_EVENT_SOURCES);
export const rippleRebalanceOutcomeSchema = z.enum(RIPPLE_REBALANCE_OUTCOMES);
export const morningTriageActionSchema = z.enum(MORNING_TRIAGE_ACTIONS);

export type TimeBlockStatus = z.infer<typeof timeBlockStatusSchema>;
export type TimeBlockWindowType = z.infer<typeof timeBlockWindowTypeSchema>;
export type CalendarEventSource = z.infer<typeof calendarEventSourceSchema>;
export type RippleRebalanceOutcome = z.infer<
  typeof rippleRebalanceOutcomeSchema
>;
export type MorningTriageAction = z.infer<typeof morningTriageActionSchema>;

// --- Calendar Connection ---

export interface CalendarConnectionStatusDTO {
  connected: boolean;
  googleOAuthConfigured: boolean;
  accountEmail: string | null;
  writeBackEnabled: boolean;
  lastSyncedAt: string | null;
}

export const calendarConnectionStatusDTOSchema: z.ZodType<CalendarConnectionStatusDTO> =
  z.object({
    connected: z.boolean(),
    googleOAuthConfigured: z.boolean(),
    accountEmail: z.string().nullable(),
    writeBackEnabled: z.boolean(),
    lastSyncedAt: z.string().nullable(),
  });

// --- Calendar Events & Time Blocks ---

export interface CalendarEventDTO {
  id: string;
  userId: string;
  source: CalendarEventSource;
  externalEventId: string | null;
  title: string;
  startAt: string;
  endAt: string;
  isAllDay: boolean;
  isFocusFlowManaged: boolean;
  updatedAt: string;
}

export const calendarEventDTOSchema: z.ZodType<CalendarEventDTO> = z.object({
  id: z.string().uuid(),
  userId: z.string().uuid(),
  source: calendarEventSourceSchema,
  externalEventId: z.string().nullable(),
  title: z.string().min(1),
  startAt: z.string(),
  endAt: z.string(),
  isAllDay: z.boolean(),
  isFocusFlowManaged: z.boolean(),
  updatedAt: z.string(),
});

export interface TimeBlockDTO {
  id: string;
  userId: string;
  taskId: string;
  title: string;
  startAt: string;
  endAt: string;
  status: TimeBlockStatus;
  windowType: TimeBlockWindowType;
  externalEventId: string | null;
  createdAt: string;
  updatedAt: string;
}

export const timeBlockDTOSchema: z.ZodType<TimeBlockDTO> = z.object({
  id: z.string().uuid(),
  userId: z.string().uuid(),
  taskId: z.string().uuid(),
  title: z.string().min(1),
  startAt: z.string(),
  endAt: z.string(),
  status: timeBlockStatusSchema,
  windowType: timeBlockWindowTypeSchema,
  externalEventId: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export interface ProposedBlockDTO {
  taskId: string;
  title: string;
  startAt: string;
  endAt: string;
  durationMinutes: number;
  windowType: TimeBlockWindowType;
  isPeakHourMatch: boolean;
  score: number;
  reason: string;
}

export const proposedBlockDTOSchema: z.ZodType<ProposedBlockDTO> = z.object({
  taskId: z.string().min(1),
  title: z.string().min(1),
  startAt: z.string(),
  endAt: z.string(),
  durationMinutes: z.number().int().positive(),
  windowType: timeBlockWindowTypeSchema,
  isPeakHourMatch: z.boolean(),
  score: z.number(),
  reason: z.string(),
});

export interface DayScheduleDTO {
  date: string;
  timezone: string;
  workdayStartHour: number;
  workdayEndHour: number;
  events: CalendarEventDTO[];
  blocks: TimeBlockDTO[];
  conflicts: string[];
}

export const dayScheduleDTOSchema: z.ZodType<DayScheduleDTO> = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  timezone: z.string().min(1),
  workdayStartHour: z.number().int().min(0).max(23),
  workdayEndHour: z.number().int().min(1).max(24),
  events: z.array(calendarEventDTOSchema),
  blocks: z.array(timeBlockDTOSchema),
  conflicts: z.array(z.string()),
});

// --- Ripple Rebalance ---

export interface RippleRebalanceChangeDTO {
  blockId: string;
  taskId: string;
  title: string;
  oldStartAt: string;
  oldEndAt: string;
  newStartAt: string | null;
  newEndAt: string | null;
  outcome: RippleRebalanceOutcome;
}

export const rippleRebalanceChangeDTOSchema: z.ZodType<RippleRebalanceChangeDTO> =
  z.object({
    blockId: z.string().min(1),
    taskId: z.string().min(1),
    title: z.string().min(1),
    oldStartAt: z.string(),
    oldEndAt: z.string(),
    newStartAt: z.string().nullable(),
    newEndAt: z.string().nullable(),
    outcome: rippleRebalanceOutcomeSchema,
  });

export interface RippleRebalancePreviewDTO {
  changes: RippleRebalanceChangeDTO[];
  movedCount: number;
  unscheduledCount: number;
}

export const rippleRebalancePreviewDTOSchema: z.ZodType<RippleRebalancePreviewDTO> =
  z.object({
    changes: z.array(rippleRebalanceChangeDTOSchema),
    movedCount: z.number().int().min(0),
    unscheduledCount: z.number().int().min(0),
  });

// --- Morning Planning & Evening Shutdown Rituals ---

export interface RitualTaskSummaryDTO {
  id: string;
  title: string;
  priority: "LOW" | "MEDIUM" | "HIGH";
  status: "TODO" | "IN_PROGRESS" | "COMPLETED";
  dueDate: string | null;
  estimatedMinutes: number;
  isOverdue: boolean;
  categoryId: string | null;
  categoryName: string | null;
}

export const ritualTaskSummaryDTOSchema: z.ZodType<RitualTaskSummaryDTO> =
  z.object({
    id: z.string().uuid(),
    title: z.string().min(1),
    priority: z.enum(["LOW", "MEDIUM", "HIGH"]),
    status: z.enum(["TODO", "IN_PROGRESS", "COMPLETED"]),
    dueDate: z.string().nullable(),
    estimatedMinutes: z.number().int().min(1),
    isOverdue: z.boolean(),
    categoryId: z.string().uuid().nullable(),
    categoryName: z.string().nullable(),
  });

export interface MorningTriageDecision {
  taskId: string;
  action: MorningTriageAction;
  deferToDate?: string | null;
}

export const morningTriageDecisionSchema: z.ZodType<MorningTriageDecision> =
  z.object({
    taskId: z.string().uuid(),
    action: morningTriageActionSchema,
    deferToDate: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .nullable()
      .optional(),
  });

export interface MorningRitualDTO {
  date: string;
  timezone: string;
  overdueTasks: RitualTaskSummaryDTO[];
  todayTasks: RitualTaskSummaryDTO[];
  schedule: DayScheduleDTO;
  proposedBlocks: ProposedBlockDTO[];
  unscheduledTaskIds: string[];
  peakHours: number[];
  dailyBudgetMinutes: number;
  plannedTaskMinutes: number;
  availableFreeMinutes: number;
}

export const morningRitualDTOSchema: z.ZodType<MorningRitualDTO> = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  timezone: z.string().min(1),
  overdueTasks: z.array(ritualTaskSummaryDTOSchema),
  todayTasks: z.array(ritualTaskSummaryDTOSchema),
  schedule: dayScheduleDTOSchema,
  proposedBlocks: z.array(proposedBlockDTOSchema),
  unscheduledTaskIds: z.array(z.string()),
  peakHours: z.array(z.number().int().min(0).max(23)),
  dailyBudgetMinutes: z.number().int().min(0),
  plannedTaskMinutes: z.number().int().min(0),
  availableFreeMinutes: z.number().int().min(0),
});

export interface TomorrowCalendarPreviewDTO {
  date: string;
  meetingCount: number;
  meetingMinutes: number;
  firstMeetingAt: string | null;
}

export const tomorrowCalendarPreviewDTOSchema: z.ZodType<TomorrowCalendarPreviewDTO> =
  z.object({
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    meetingCount: z.number().int().min(0),
    meetingMinutes: z.number().int().min(0),
    firstMeetingAt: z.string().nullable(),
  });

export interface EveningShutdownDTO {
  date: string;
  timezone: string;
  completedTasksCount: number;
  completedFocusMinutes: number;
  completedBlocksCount: number;
  incompleteTasks: RitualTaskSummaryDTO[];
  incompleteBlocks: TimeBlockDTO[];
  carryoverSuggestedDate: string;
  tomorrowPreview: TomorrowCalendarPreviewDTO;
}

export const eveningShutdownDTOSchema: z.ZodType<EveningShutdownDTO> =
  z.object({
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    timezone: z.string().min(1),
    completedTasksCount: z.number().int().min(0),
    completedFocusMinutes: z.number().int().min(0),
    completedBlocksCount: z.number().int().min(0),
    incompleteTasks: z.array(ritualTaskSummaryDTOSchema),
    incompleteBlocks: z.array(timeBlockDTOSchema),
    carryoverSuggestedDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    tomorrowPreview: tomorrowCalendarPreviewDTOSchema,
  });
