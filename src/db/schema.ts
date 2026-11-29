import { relations } from "drizzle-orm";
import {
  type AnyPgColumn,
  boolean,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";

export const priorityEnum = pgEnum("priority", ["LOW", "MEDIUM", "HIGH"]);
export const taskStatusEnum = pgEnum("task_status", [
  "TODO",
  "IN_PROGRESS",
  "COMPLETED",
]);
export const habitFrequencyEnum = pgEnum("habit_frequency", [
  "DAILY",
  "WEEKLY",
  "MONTHLY",
]);
export const focusSessionTypeEnum = pgEnum("focus_session_type", [
  "FOCUS",
  "SHORT_BREAK",
  "LONG_BREAK",
]);
export const focusSessionStatusEnum = pgEnum("focus_session_status", [
  "IN_PROGRESS",
  "COMPLETED",
  "CANCELLED",
]);
export const focusSessionStateEnum = pgEnum("focus_session_state", [
  "RUNNING",
  "PAUSED",
  "COMPLETED",
  "ABANDONED",
]);
export const interruptionSourceEnum = pgEnum("interruption_source", [
  "MEETING",
  "SLACK_OR_CHAT",
  "BLOCKER",
  "CONTEXT_SWITCH",
  "FATIGUE",
  "OTHER",
]);
export const notificationTypeEnum = pgEnum("notification_type", [
  "TASK",
  "HABIT",
  "REMINDER",
  "SYSTEM",
]);
export const automationTriggerTypeEnum = pgEnum("automation_trigger_type", [
  "focus.started",
  "focus.paused",
  "focus.completed",
  "focus.abandoned",
  "task.completed",
  "task.overdue_streak",
]);
export const automationActionTypeEnum = pgEnum("automation_action_type", [
  "habit.auto_checkin",
  "webhook.dispatch",
  "task.tag_needs_breakdown",
  "ui.fatigue_nudge",
]);
export const automationRunStatusEnum = pgEnum("automation_run_status", [
  "SUCCESS",
  "SKIPPED",
  "FAILED",
]);
export const timeBlockStatusEnum = pgEnum("time_block_status", [
  "PROPOSED",
  "LOCKED",
  "COMPLETED",
  "DISMISSED",
]);
export const timeBlockWindowTypeEnum = pgEnum("time_block_window_type", [
  "DEEP",
  "SHALLOW",
]);
export const calendarEventSourceEnum = pgEnum("calendar_event_source", [
  "GOOGLE",
  "MANUAL",
]);

export const users = pgTable(
  "users",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    firebaseUid: text("firebase_uid").unique(),
    name: text("name").notNull(),
    email: text("email").notNull().unique(),
    passwordHash: text("password_hash"),
    theme: text("theme").notNull().default("light"),
    language: text("language").notNull().default("en"),
    timezone: text("timezone").notNull().default("UTC"),
    focusDurationMinutes: integer("focus_duration_minutes").notNull().default(25),
    shortBreakMinutes: integer("short_break_minutes").notNull().default(5),
    longBreakMinutes: integer("long_break_minutes").notNull().default(15),
    dailyFocusBudgetMinutes: integer("daily_focus_budget_minutes")
      .notNull()
      .default(240),
    workdayStartHour: integer("workday_start_hour").notNull().default(9),
    workdayEndHour: integer("workday_end_hour").notNull().default(18),
    tokenVersion: integer("token_version").notNull().default(0),
    isEmailVerified: boolean("is_email_verified").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("users_email_idx").on(table.email),
    uniqueIndex("users_firebase_uid_idx").on(table.firebaseUid),
  ],
);

export const userNotificationPreferences = pgTable(
  "user_notification_preferences",
  {
    userId: uuid("user_id")
      .primaryKey()
      .references(() => users.id, { onDelete: "cascade" }),
    calendarFeedToken: text("calendar_feed_token").notNull().unique(),
    emailRemindersEnabled: boolean("email_reminders_enabled")
      .notNull()
      .default(true),
    dailyDigestHour: integer("daily_digest_hour").notNull().default(8),
    timezone: varchar("timezone", { length: 64 }).notNull().default("UTC"),
    lastDigestSentDate: text("last_digest_sent_date"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("user_notification_prefs_feed_token_idx").on(
      table.calendarFeedToken,
    ),
  ],
);

export const categories = pgTable(
  "categories",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    color: text("color").notNull().default("#2563EB"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("categories_user_id_idx").on(table.userId),
    uniqueIndex("categories_user_name_idx").on(table.userId, table.name),
  ],
);

export const tags = pgTable(
  "tags",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    color: text("color").notNull().default("#475569"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("tags_user_id_idx").on(table.userId),
    uniqueIndex("tags_user_name_idx").on(table.userId, table.name),
  ],
);

export const tasks = pgTable(
  "tasks",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    categoryId: uuid("category_id").references(() => categories.id, {
      onDelete: "set null",
    }),
    title: text("title").notNull(),
    description: text("description"),
    priority: priorityEnum("priority").notNull().default("MEDIUM"),
    status: taskStatusEnum("status").notNull().default("TODO"),
    color: text("color").notNull().default("#2563EB"),
    dueDate: timestamp("due_date", { withTimezone: true }),
    reminderTime: timestamp("reminder_time", { withTimezone: true }),
    reminderAt: timestamp("reminder_at", { withTimezone: true }),
    reminderSentAt: timestamp("reminder_sent_at", { withTimezone: true }),
    emailReminderOptIn: boolean("email_reminder_opt_in")
      .notNull()
      .default(false),
    calendarReminderOptIn: boolean("calendar_reminder_opt_in")
      .notNull()
      .default(false),
    pitfallsToAvoid: jsonb("pitfalls_to_avoid")
      .$type<string[]>()
      .notNull()
      .default([]),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    estimatedMinutes: integer("estimated_minutes"),
    estimatedPomodoros: integer("estimated_pomodoros"),
    isImportant: boolean("is_important").notNull().default(false),
    sourceNoteId: uuid("source_note_id").references((): AnyPgColumn => notes.id, {
      onDelete: "set null",
    }),
    externalSource: text("external_source"),
    externalId: text("external_id"),
    externalUrl: text("external_url"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("tasks_user_status_idx").on(table.userId, table.status),
    index("tasks_user_due_date_idx").on(table.userId, table.dueDate),
    index("tasks_user_priority_idx").on(table.userId, table.priority),
    index("tasks_user_category_idx").on(table.userId, table.categoryId),
    index("tasks_user_source_note_idx").on(table.userId, table.sourceNoteId),
    uniqueIndex("tasks_user_external_source_id_idx").on(
      table.userId,
      table.externalSource,
      table.externalId,
    ),
    index("tasks_reminder_pending_idx").on(
      table.reminderAt,
      table.reminderSentAt,
    ),
  ],
);

export const taskTags = pgTable(
  "task_tags",
  {
    taskId: uuid("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    tagId: uuid("tag_id")
      .notNull()
      .references(() => tags.id, { onDelete: "cascade" }),
  },
  (table) => [
    primaryKey({ columns: [table.taskId, table.tagId] }),
    index("task_tags_tag_id_idx").on(table.tagId),
  ],
);

export const taskAttachments = pgTable(
  "task_attachments",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    taskId: uuid("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    fileName: text("file_name").notNull(),
    mimeType: text("mime_type").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    dataBase64: text("data_base64"),
    storageProvider: text("storage_provider").notNull().default("postgres"),
    objectKey: text("object_key"),
    sha256: text("sha256"),
    uploadStatus: text("upload_status").notNull().default("READY"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("task_attachments_task_id_idx").on(table.taskId),
    index("task_attachments_user_id_idx").on(table.userId),
  ],
);

export const habits = pgTable(
  "habits",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    description: text("description"),
    frequency: habitFrequencyEnum("frequency").notNull().default("DAILY"),
    target: integer("target").notNull().default(1),
    estimatedMinutes: integer("estimated_minutes").notNull().default(15),
    currentStreak: integer("current_streak").notNull().default(0),
    bestStreak: integer("best_streak").notNull().default(0),
    lastCompletedDate: text("last_completed_date"),
    color: text("color").notNull().default("#2563EB"),
    pitfallsToAvoid: jsonb("pitfalls_to_avoid")
      .$type<string[]>()
      .notNull()
      .default([]),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [index("habits_user_id_idx").on(table.userId)],
);

export const habitCompletions = pgTable(
  "habit_completions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    habitId: uuid("habit_id")
      .notNull()
      .references(() => habits.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    completedDate: text("completed_date").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("habit_completions_habit_date_idx").on(
      table.habitId,
      table.completedDate,
    ),
    index("habit_completions_user_date_idx").on(
      table.userId,
      table.completedDate,
    ),
  ],
);

export const focusSessions = pgTable(
  "focus_sessions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    taskId: uuid("task_id").references(() => tasks.id, {
      onDelete: "set null",
    }),
    sessionType: focusSessionTypeEnum("session_type")
      .notNull()
      .default("FOCUS"),
    status: focusSessionStatusEnum("status").notNull().default("IN_PROGRESS"),
    state: focusSessionStateEnum("state").notNull().default("COMPLETED"),
    plannedMinutes: integer("planned_minutes").notNull().default(25),
    plannedDurationSec: integer("planned_duration_sec"),
    actualSeconds: integer("actual_seconds").notNull().default(0),
    elapsedSec: integer("elapsed_sec").notNull().default(0),
    remainingSeconds: integer("remaining_seconds"),
    pausedAt: timestamp("paused_at", { withTimezone: true }),
    lastResumedAt: timestamp("last_resumed_at", { withTimezone: true }),
    startedAt: timestamp("started_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    notes: text("notes"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("focus_sessions_user_started_idx").on(table.userId, table.startedAt),
    index("focus_sessions_user_status_idx").on(table.userId, table.status),
    index("focus_sessions_user_state_idx").on(table.userId, table.state),
  ],
);

export const focusInterruptions = pgTable(
  "focus_interruptions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => focusSessions.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    source: interruptionSourceEnum("source").notNull(),
    note: text("note"),
    resumedAt: timestamp("resumed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("focus_interruptions_session_id_idx").on(table.sessionId),
    index("focus_interruptions_user_created_idx").on(
      table.userId,
      table.createdAt,
    ),
  ],
);

export const taskContextSnapshots = pgTable(
  "task_context_snapshots",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    taskId: uuid("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    sessionId: uuid("session_id").references(() => focusSessions.id, {
      onDelete: "set null",
    }),
    stoppedAt: text("stopped_at").notNull(),
    nextMicroStep: text("next_micro_step").notNull(),
    referenceUrl: text("reference_url"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("task_context_snapshots_task_created_idx").on(
      table.taskId,
      table.createdAt,
    ),
  ],
);

export const userVelocityProfiles = pgTable(
  "user_velocity_profiles",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    categoryId: uuid("category_id").references(() => categories.id, {
      onDelete: "cascade",
    }),
    multiplier: doublePrecision("multiplier").notNull().default(1.0),
    sampleCount: integer("sample_count").notNull().default(0),
    avgEstimatedPomodoros: doublePrecision("avg_estimated_pomodoros")
      .notNull()
      .default(0),
    avgActualPomodoros: doublePrecision("avg_actual_pomodoros")
      .notNull()
      .default(0),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("user_velocity_profiles_user_category_idx").on(
      table.userId,
      table.categoryId,
    ),
  ],
);

export const notes = pgTable(
  "notes",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    categoryId: uuid("category_id").references(() => categories.id, {
      onDelete: "set null",
    }),
    title: text("title").notNull(),
    content: text("content").notNull().default(""),
    isPinned: boolean("is_pinned").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("notes_user_updated_idx").on(table.userId, table.updatedAt),
    index("notes_user_pinned_idx").on(table.userId, table.isPinned),
  ],
);

export const notifications = pgTable(
  "notifications",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    taskId: uuid("task_id").references(() => tasks.id, {
      onDelete: "set null",
    }),
    habitId: uuid("habit_id").references(() => habits.id, {
      onDelete: "set null",
    }),
    title: text("title").notNull(),
    message: text("message").notNull(),
    type: notificationTypeEnum("type").notNull().default("SYSTEM"),
    isRead: boolean("is_read").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [index("notifications_user_read_idx").on(table.userId, table.isRead)],
);

export const automationRules = pgTable(
  "automation_rules",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    recipeKey: text("recipe_key"),
    enabled: boolean("enabled").notNull().default(true),
    triggerType: automationTriggerTypeEnum("trigger_type").notNull(),
    conditionsJson: jsonb("conditions_json")
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    actionType: automationActionTypeEnum("action_type").notNull(),
    actionConfigJson: jsonb("action_config_json")
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("automation_rules_user_trigger_enabled_idx").on(
      table.userId,
      table.triggerType,
      table.enabled,
    ),
  ],
);

export const automationRuns = pgTable(
  "automation_runs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    ruleId: uuid("rule_id")
      .notNull()
      .references(() => automationRules.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    eventId: text("event_id").notNull(),
    triggerType: automationTriggerTypeEnum("trigger_type").notNull(),
    status: automationRunStatusEnum("status").notNull(),
    summary: text("summary").notNull(),
    metadataJson: jsonb("metadata_json").$type<Record<string, unknown> | null>(),
    executedAt: timestamp("executed_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("automation_runs_rule_event_idx").on(
      table.ruleId,
      table.eventId,
    ),
    index("automation_runs_user_executed_idx").on(
      table.userId,
      table.executedAt,
    ),
  ],
);

export const calendarConnections = pgTable(
  "calendar_connections",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    provider: text("provider").notNull().default("google"),
    accountEmail: text("account_email"),
    calendarId: text("calendar_id").notNull().default("primary"),
    encryptedAccessToken: text("encrypted_access_token"),
    encryptedRefreshToken: text("encrypted_refresh_token"),
    tokenExpiresAt: timestamp("token_expires_at", { withTimezone: true }),
    syncToken: text("sync_token"),
    writeBackEnabled: boolean("write_back_enabled").notNull().default(false),
    lastSyncedAt: timestamp("last_synced_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("calendar_connections_user_provider_idx").on(
      table.userId,
      table.provider,
    ),
  ],
);

export const calendarEvents = pgTable(
  "calendar_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    source: calendarEventSourceEnum("source").notNull().default("MANUAL"),
    externalEventId: text("external_event_id"),
    title: text("title").notNull(),
    startAt: timestamp("start_at", { withTimezone: true }).notNull(),
    endAt: timestamp("end_at", { withTimezone: true }).notNull(),
    isAllDay: boolean("is_all_day").notNull().default(false),
    isFocusFlowManaged: boolean("is_focus_flow_managed")
      .notNull()
      .default(false),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("calendar_events_user_window_idx").on(
      table.userId,
      table.startAt,
      table.endAt,
    ),
    uniqueIndex("calendar_events_user_external_id_idx").on(
      table.userId,
      table.externalEventId,
    ),
  ],
);

export const timeBlocks = pgTable(
  "time_blocks",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    taskId: uuid("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    startAt: timestamp("start_at", { withTimezone: true }).notNull(),
    endAt: timestamp("end_at", { withTimezone: true }).notNull(),
    status: timeBlockStatusEnum("status").notNull().default("LOCKED"),
    windowType: timeBlockWindowTypeEnum("window_type")
      .notNull()
      .default("DEEP"),
    externalEventId: text("external_event_id"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("time_blocks_user_window_idx").on(
      table.userId,
      table.startAt,
      table.endAt,
    ),
    index("time_blocks_task_id_idx").on(table.taskId),
  ],
);

export const apiKeys = pgTable(
  "api_keys",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    keyPrefix: text("key_prefix").notNull(),
    keyHash: text("key_hash").notNull(),
    scopes: jsonb("scopes")
      .$type<string[]>()
      .notNull()
      .default(["ingest:write", "mcp:read", "mcp:write"]),
    webhookSecret: text("webhook_secret"),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("api_keys_key_hash_idx").on(table.keyHash),
    index("api_keys_user_revoked_idx").on(table.userId, table.revokedAt),
  ],
);

// Relations
export const usersRelations = relations(users, ({ one, many }) => ({
  notificationPreferences: one(userNotificationPreferences, {
    fields: [users.id],
    references: [userNotificationPreferences.userId],
  }),
  categories: many(categories),
  tags: many(tags),
  tasks: many(tasks),
  taskAttachments: many(taskAttachments),
  habits: many(habits),
  habitCompletions: many(habitCompletions),
  focusSessions: many(focusSessions),
  focusInterruptions: many(focusInterruptions),
  taskContextSnapshots: many(taskContextSnapshots),
  velocityProfiles: many(userVelocityProfiles),
  notes: many(notes),
  notifications: many(notifications),
  automationRules: many(automationRules),
  automationRuns: many(automationRuns),
  calendarConnections: many(calendarConnections),
  calendarEvents: many(calendarEvents),
  timeBlocks: many(timeBlocks),
  apiKeys: many(apiKeys),
}));

export const userNotificationPreferencesRelations = relations(
  userNotificationPreferences,
  ({ one }) => ({
    user: one(users, {
      fields: [userNotificationPreferences.userId],
      references: [users.id],
    }),
  }),
);

export const categoriesRelations = relations(categories, ({ one, many }) => ({
  user: one(users, { fields: [categories.userId], references: [users.id] }),
  tasks: many(tasks),
  notes: many(notes),
  velocityProfiles: many(userVelocityProfiles),
}));

export const userVelocityProfilesRelations = relations(
  userVelocityProfiles,
  ({ one }) => ({
    user: one(users, {
      fields: [userVelocityProfiles.userId],
      references: [users.id],
    }),
    category: one(categories, {
      fields: [userVelocityProfiles.categoryId],
      references: [categories.id],
    }),
  }),
);

export const tagsRelations = relations(tags, ({ one, many }) => ({
  user: one(users, { fields: [tags.userId], references: [users.id] }),
  taskTags: many(taskTags),
}));

export const tasksRelations = relations(tasks, ({ one, many }) => ({
  user: one(users, { fields: [tasks.userId], references: [users.id] }),
  category: one(categories, {
    fields: [tasks.categoryId],
    references: [categories.id],
  }),
  sourceNote: one(notes, {
    fields: [tasks.sourceNoteId],
    references: [notes.id],
  }),
  taskTags: many(taskTags),
  attachments: many(taskAttachments),
  focusSessions: many(focusSessions),
  contextSnapshots: many(taskContextSnapshots),
  notifications: many(notifications),
  timeBlocks: many(timeBlocks),
}));

export const taskTagsRelations = relations(taskTags, ({ one }) => ({
  task: one(tasks, { fields: [taskTags.taskId], references: [tasks.id] }),
  tag: one(tags, { fields: [taskTags.tagId], references: [tags.id] }),
}));

export const taskAttachmentsRelations = relations(
  taskAttachments,
  ({ one }) => ({
    task: one(tasks, {
      fields: [taskAttachments.taskId],
      references: [tasks.id],
    }),
    user: one(users, {
      fields: [taskAttachments.userId],
      references: [users.id],
    }),
  }),
);

export const habitsRelations = relations(habits, ({ one, many }) => ({
  user: one(users, { fields: [habits.userId], references: [users.id] }),
  completions: many(habitCompletions),
  notifications: many(notifications),
}));

export const habitCompletionsRelations = relations(
  habitCompletions,
  ({ one }) => ({
    habit: one(habits, {
      fields: [habitCompletions.habitId],
      references: [habits.id],
    }),
    user: one(users, {
      fields: [habitCompletions.userId],
      references: [users.id],
    }),
  }),
);

export const focusSessionsRelations = relations(
  focusSessions,
  ({ one, many }) => ({
    user: one(users, { fields: [focusSessions.userId], references: [users.id] }),
    task: one(tasks, { fields: [focusSessions.taskId], references: [tasks.id] }),
    interruptions: many(focusInterruptions),
    contextSnapshots: many(taskContextSnapshots),
  }),
);

export const focusInterruptionsRelations = relations(
  focusInterruptions,
  ({ one }) => ({
    session: one(focusSessions, {
      fields: [focusInterruptions.sessionId],
      references: [focusSessions.id],
    }),
    user: one(users, {
      fields: [focusInterruptions.userId],
      references: [users.id],
    }),
  }),
);

export const taskContextSnapshotsRelations = relations(
  taskContextSnapshots,
  ({ one }) => ({
    task: one(tasks, {
      fields: [taskContextSnapshots.taskId],
      references: [tasks.id],
    }),
    user: one(users, {
      fields: [taskContextSnapshots.userId],
      references: [users.id],
    }),
    session: one(focusSessions, {
      fields: [taskContextSnapshots.sessionId],
      references: [focusSessions.id],
    }),
  }),
);

export const notesRelations = relations(notes, ({ one, many }) => ({
  user: one(users, { fields: [notes.userId], references: [users.id] }),
  category: one(categories, {
    fields: [notes.categoryId],
    references: [categories.id],
  }),
  linkedTasks: many(tasks),
}));

export const notificationsRelations = relations(notifications, ({ one }) => ({
  user: one(users, { fields: [notifications.userId], references: [users.id] }),
  task: one(tasks, { fields: [notifications.taskId], references: [tasks.id] }),
  habit: one(habits, {
    fields: [notifications.habitId],
    references: [habits.id],
  }),
}));

export const automationRulesRelations = relations(
  automationRules,
  ({ one, many }) => ({
    user: one(users, {
      fields: [automationRules.userId],
      references: [users.id],
    }),
    runs: many(automationRuns),
  }),
);

export const automationRunsRelations = relations(automationRuns, ({ one }) => ({
  rule: one(automationRules, {
    fields: [automationRuns.ruleId],
    references: [automationRules.id],
  }),
  user: one(users, {
    fields: [automationRuns.userId],
    references: [users.id],
  }),
}));

export const calendarConnectionsRelations = relations(
  calendarConnections,
  ({ one }) => ({
    user: one(users, {
      fields: [calendarConnections.userId],
      references: [users.id],
    }),
  }),
);

export const calendarEventsRelations = relations(calendarEvents, ({ one }) => ({
  user: one(users, {
    fields: [calendarEvents.userId],
    references: [users.id],
  }),
}));

export const timeBlocksRelations = relations(timeBlocks, ({ one }) => ({
  user: one(users, {
    fields: [timeBlocks.userId],
    references: [users.id],
  }),
  task: one(tasks, {
    fields: [timeBlocks.taskId],
    references: [tasks.id],
  }),
}));

export const apiKeysRelations = relations(apiKeys, ({ one }) => ({
  user: one(users, {
    fields: [apiKeys.userId],
    references: [users.id],
  }),
}));
