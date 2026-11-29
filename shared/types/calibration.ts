export type CalibrationConfidence = "COLD_START" | "LOW" | "MEDIUM" | "HIGH";

export interface CategoryVelocityDTO {
  categoryId: string | null;
  categoryName: string;
  multiplier: number;
  sampleCount: number;
  confidence: CalibrationConfidence;
  avgEstimatedPomodoros: number;
  avgActualPomodoros: number;
}

export interface ChronotypeHourDTO {
  hour: number;
  completedCount: number;
  abandonedCount: number;
  completionRate: number;
  totalFocusMinutes: number;
}

export interface VelocityProfileDTO {
  global: CategoryVelocityDTO;
  byCategory: CategoryVelocityDTO[];
  chronotype: ChronotypeHourDTO[];
  peakHours: number[];
  updatedAt: string;
}

export interface DailyCapacityDTO {
  date: string;
  timezone: string;
  dailyBudgetMinutes: number;
  habitReservedMinutes: number;
  calendarBusyMinutes: number;
  plannedTaskMinutes: number;
  completedTodayMinutes: number;
  availableForTasksMinutes: number;
  remainingMinutes: number;
  utilizationPct: number;
  isOvercommitted: boolean;
  overcommitMinutes: number;
  calibratedTaskCount: number;
}

export interface AutoDeferCandidateDTO {
  taskId: string;
  title: string;
  priority: "LOW" | "MEDIUM" | "HIGH";
  categoryId: string | null;
  categoryName: string | null;
  dueDate: string | null;
  estimatedMinutes: number;
  calibratedMinutes: number;
  recommendedDueDate: string;
  reason: string;
}

export interface AutoDeferResponseDTO {
  deferredCount: number;
  freedMinutes: number;
  targetDate: string;
  deferredTasks: AutoDeferCandidateDTO[];
  updatedCapacity: DailyCapacityDTO;
}
