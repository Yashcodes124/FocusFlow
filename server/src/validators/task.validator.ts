import { z } from "zod";

const uuidSchema = z.string().uuid("Invalid ID format");

const nullableDateSchema = z
  .union([
    z.string().datetime({ offset: true }),
    z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    z.date(),
    z.null(),
  ])
  .optional();

const statusInputSchema = z.enum([
  "TODO",
  "IN_PROGRESS",
  "COMPLETED",
  "Todo",
  "In Progress",
  "Completed",
]);

const priorityInputSchema = z.enum([
  "LOW",
  "MEDIUM",
  "HIGH",
  "Low",
  "Medium",
  "High",
  "low",
  "medium",
  "high",
]);

const colorHexSchema = z
  .string()
  .regex(/^#[0-9A-Fa-f]{6}$/, "Invalid color hex");

const pitfallsListSchema = z
  .array(
    z
      .string()
      .trim()
      .min(1, "Mistake note cannot be empty")
      .max(160, "Each mistake note must be 160 characters or fewer"),
  )
  .max(10, "You can list up to 10 mistakes to avoid");

export const createTaskSchema = z.object({
  title: z
    .string({ error: "Title is required" })
    .trim()
    .min(1, "Title is required")
    .max(140, "Title must be 140 characters or fewer"),
  description: z
    .string()
    .trim()
    .max(2000, "Description must be 2000 characters or fewer")
    .optional()
    .nullable(),
  status: statusInputSchema.optional().default("TODO"),
  priority: priorityInputSchema.optional().default("MEDIUM"),
  color: colorHexSchema.optional().default("#2563EB"),
  categoryId: uuidSchema.optional().nullable(),
  dueDate: nullableDateSchema,
  reminderTime: nullableDateSchema,
  reminderAt: nullableDateSchema,
  emailReminderOptIn: z.boolean().optional().default(false),
  calendarReminderOptIn: z.boolean().optional().default(false),
  pitfallsToAvoid: pitfallsListSchema.optional().default([]),
  estimatedMinutes: z.number().int().min(1).max(1440).optional().nullable(),
  estimatedPomodoros: z.number().int().min(1).max(20).optional().nullable(),
  isImportant: z.boolean().optional().default(false),
  tagIds: z.array(uuidSchema).max(20).optional().default([]),
});

export const updateTaskSchema = z.object({
  title: z
    .string()
    .trim()
    .min(1, "Title cannot be empty")
    .max(140, "Title must be 140 characters or fewer")
    .optional(),
  description: z.string().trim().max(2000).optional().nullable(),
  status: statusInputSchema.optional(),
  priority: priorityInputSchema.optional(),
  color: colorHexSchema.optional(),
  categoryId: uuidSchema.optional().nullable(),
  dueDate: nullableDateSchema,
  reminderTime: nullableDateSchema,
  reminderAt: nullableDateSchema,
  emailReminderOptIn: z.boolean().optional(),
  calendarReminderOptIn: z.boolean().optional(),
  pitfallsToAvoid: pitfallsListSchema.optional(),
  estimatedMinutes: z.number().int().min(1).max(1440).optional().nullable(),
  estimatedPomodoros: z.number().int().min(1).max(20).optional().nullable(),
  isImportant: z.boolean().optional(),
  tagIds: z.array(uuidSchema).max(20).optional(),
});

export const listTasksQuerySchema = z.object({
  status: z.enum(["TODO", "IN_PROGRESS", "COMPLETED"]).optional(),
  priority: z.enum(["LOW", "MEDIUM", "HIGH"]).optional(),
  categoryId: uuidSchema.optional(),
  tagId: uuidSchema.optional(),
  dueFilter: z
    .enum(["all", "today", "overdue", "upcoming", "no_date"])
    .optional()
    .default("all"),
  search: z.string().trim().max(120).optional(),
  sortBy: z
    .enum(["createdAt", "dueDate", "priority", "updatedAt", "title"])
    .optional()
    .default("createdAt"),
  sortOrder: z.enum(["asc", "desc"]).optional().default("desc"),
  page: z.coerce.number().int().min(1).optional().default(1),
  limit: z.coerce.number().int().min(1).max(100).optional().default(50),
  timezone: z.string().trim().max(64).optional(),
});

export const bulkCreateTasksSchema = z.object({
  tasks: z
    .array(createTaskSchema)
    .min(1, "At least one task is required")
    .max(20, "You can create up to 20 tasks in a single batch"),
});

export type CreateTaskInput = z.infer<typeof createTaskSchema>;
export type BulkCreateTasksInput = z.infer<typeof bulkCreateTasksSchema>;
export type UpdateTaskInput = z.infer<typeof updateTaskSchema>;
export type ListTasksQuery = z.infer<typeof listTasksQuerySchema>;
