export type TaskPriority = "LOW" | "MEDIUM" | "HIGH";
export type TaskStatus = "TODO" | "IN_PROGRESS" | "COMPLETED";

export interface Category {
  id: string;
  userId?: string;
  name: string;
  color: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface Tag {
  id: string;
  userId?: string;
  name: string;
  color: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface TaskAttachment {
  id: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  createdAt: string;
}

export interface Task {
  id: string;
  userId: string;
  title: string;
  description: string | null;
  status: TaskStatus;
  priority: TaskPriority;
  color: string;
  categoryId: string | null;
  category: { id: string; name: string; color: string } | null;
  tags: Array<{ id: string; name: string; color: string }>;
  attachments?: TaskAttachment[];
  dueDate: string | null;
  reminderTime: string | null;
  reminderAt: string | null;
  reminderSentAt: string | null;
  emailReminderOptIn: boolean;
  calendarReminderOptIn: boolean;
  pitfallsToAvoid: string[];
  completedAt: string | null;
  estimatedMinutes: number | null;
  estimatedPomodoros?: number | null;
  isImportant: boolean;
  sourceNoteId?: string | null;
  externalSource?: string | null;
  externalId?: string | null;
  externalUrl?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface TaskListFilters {
  status?: TaskStatus | "";
  priority?: TaskPriority | "";
  categoryId?: string;
  tagId?: string;
  dueFilter?: "all" | "today" | "overdue" | "upcoming" | "no_date";
  search?: string;
  sortBy?: "createdAt" | "dueDate" | "priority" | "updatedAt" | "title";
  sortOrder?: "asc" | "desc";
  page?: number;
  limit?: number;
}

export interface CreateTaskPayload {
  title: string;
  description?: string | null;
  priority?: TaskPriority;
  status?: TaskStatus;
  color?: string;
  categoryId?: string | null;
  dueDate?: string | null;
  reminderAt?: string | null;
  emailReminderOptIn?: boolean;
  calendarReminderOptIn?: boolean;
  pitfallsToAvoid?: string[];
  estimatedMinutes?: number | null;
  estimatedPomodoros?: number | null;
  isImportant?: boolean;
  tagIds?: string[];
}

export type UpdateTaskPayload = Partial<CreateTaskPayload>;

export type AiSubtaskPriority = "low" | "medium" | "high";

export interface AiDecomposeSubtask {
  title: string;
  description: string;
  estimatedPomodoros: number;
  calibratedPomodoros?: number;
  appliedMultiplier?: number;
  calibrationNote?: string | null;
  priority: AiSubtaskPriority;
  suggestedCategoryId: string | null;
  suggestedDueDate: string;
}

export interface AiDecomposeRequest {
  goal: string;
  targetDate?: string | null;
  autoCreate?: boolean;
}

export interface AiDecomposeVelocitySummary {
  globalMultiplier: number;
  globalConfidence: "COLD_START" | "LOW" | "MEDIUM" | "HIGH";
  globalSampleCount: number;
  peakHours: number[];
  calibratedSubtaskCount: number;
}

export interface AiDecomposeResponse {
  strategySummary: string;
  subtasks: AiDecomposeSubtask[];
  workspaceContext: {
    pendingTaskCount: number;
    categoriesCount: number;
    tagsCount: number;
  };
  velocitySummary?: AiDecomposeVelocitySummary;
  createdTasks?: Task[];
}

export type AiBreakdownContextType = "task" | "habit" | "note" | "focus";

export interface AiUniversalBreakdownStep {
  title: string;
  description: string;
  estimatedMinutes: number;
  priority: AiSubtaskPriority;
}

export interface AiUniversalBreakdownRequest {
  contextType: AiBreakdownContextType;
  prompt: string;
  targetMinutes?: number;
}

export interface AiUniversalBreakdownResponse {
  strategySummary: string;
  steps: AiUniversalBreakdownStep[];
  suggestedPitfallsToAvoid: string[];
}
