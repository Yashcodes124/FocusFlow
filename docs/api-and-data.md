# API & Data Reference

All API endpoints are mounted under `/api` in `server/src/app.ts` and exchange JSON (`application/json`, `1mb` body limit). All data is persisted in PostgreSQL via Drizzle ORM (`src/db/schema.ts`).

## Database Schema

### Entity Relationship Diagram

```mermaid
erDiagram
  users ||--o| user_notification_preferences : configures
  users ||--o{ categories : owns
  users ||--o{ tags : owns
  users ||--o{ tasks : owns
  users ||--o{ task_attachments : uploads
  users ||--o{ habits : owns
  users ||--o{ habit_completions : logs
  users ||--o{ focus_sessions : records
  users ||--o{ focus_interruptions : logs
  users ||--o{ task_context_snapshots : saves
  users ||--o{ user_velocity_profiles : calibrates
  users ||--o{ automation_rules : configures
  users ||--o{ automation_runs : logs
  users ||--o{ calendar_connections : connects
  users ||--o{ calendar_events : syncs
  users ||--o{ time_blocks : schedules
  users ||--o{ notes : writes
  users ||--o{ notifications : receives
  users ||--o{ api_keys : manages
  automation_rules ||--o{ automation_runs : records
  tasks ||--o{ time_blocks : "scheduled in (CASCADE)"
  notes ||--o{ tasks : "syncs (SET NULL)"

  categories ||--o{ tasks : "categorizes (SET NULL)"
  categories ||--o{ notes : "categorizes (SET NULL)"
  categories ||--o{ user_velocity_profiles : "scopes (CASCADE)"
  tasks ||--o{ task_tags : has
  tasks ||--o{ task_attachments : stores
  tasks ||--o{ task_context_snapshots : "preserves breadcrumbs"
  tags ||--o{ task_tags : labels
  tasks ||--o{ focus_sessions : "linked to (SET NULL)"
  focus_sessions ||--o{ focus_interruptions : records
  focus_sessions ||--o{ task_context_snapshots : "captured during (SET NULL)"
  tasks ||--o{ notifications : "triggers (SET NULL)"
  habits ||--o{ habit_completions : tracks
  habits ||--o{ notifications : "triggers (SET NULL)"

  users {
    uuid id PK
    text firebase_uid UK
    text name
    text email UK
    text password_hash
    text theme
    text language
    text timezone
    int focus_duration_minutes
    int short_break_minutes
    int long_break_minutes
    int daily_focus_budget_minutes
    int workday_start_hour
    int workday_end_hour
    int token_version
    boolean is_email_verified
  }

  tasks {
    uuid id PK
    uuid user_id FK
    uuid category_id FK
    text title
    text description
    priority priority
    task_status status
    text color
    timestamptz due_date
    timestamptz reminder_time
    timestamptz reminder_at
    timestamptz reminder_sent_at
    boolean email_reminder_opt_in
    boolean calendar_reminder_opt_in
    jsonb pitfalls_to_avoid
    timestamptz completed_at
    int estimated_minutes
    int estimated_pomodoros
    boolean is_important
    uuid source_note_id FK
    text external_source
    text external_id
    text external_url
  }

  user_notification_preferences {
    uuid user_id PK,FK
    text calendar_feed_token UK
    boolean email_reminders_enabled
    int daily_digest_hour
    varchar timezone
    text last_digest_sent_date
  }

  categories {
    uuid id PK
    uuid user_id FK
    text name
    text color
  }

  tags {
    uuid id PK
    uuid user_id FK
    text name
    text color
  }

  task_tags {
    uuid task_id PK,FK
    uuid tag_id PK,FK
  }

  task_attachments {
    uuid id PK
    uuid task_id FK
    uuid user_id FK
    text file_name
    text mime_type
    int size_bytes
    text data_base64
    text storage_provider
    text object_key
    text sha256
    text upload_status
    timestamptz created_at
  }

  habits {
    uuid id PK
    uuid user_id FK
    text name
    text description
    habit_frequency frequency
    int target
    int estimated_minutes
    int current_streak
    int best_streak
    text last_completed_date
    text color
    jsonb pitfalls_to_avoid
  }

  habit_completions {
    uuid id PK
    uuid habit_id FK
    uuid user_id FK
    text completed_date
  }

  focus_sessions {
    uuid id PK
    uuid user_id FK
    uuid task_id FK
    focus_session_type session_type
    focus_session_status status
    focus_session_state state
    int planned_minutes
    int planned_duration_sec
    int actual_seconds
    int elapsed_sec
    int remaining_seconds
    timestamptz started_at
    timestamptz paused_at
    timestamptz last_resumed_at
    timestamptz ended_at
    text notes
  }

  focus_interruptions {
    uuid id PK
    uuid session_id FK
    uuid user_id FK
    interruption_source source
    text note
    timestamptz resumed_at
    timestamptz created_at
  }

  task_context_snapshots {
    uuid id PK
    uuid task_id FK
    uuid user_id FK
    uuid session_id FK
    text stopped_at
    text next_micro_step
    text reference_url
    timestamptz created_at
  }

  user_velocity_profiles {
    uuid id PK
    uuid user_id FK
    uuid category_id FK
    real multiplier
    int sample_count
    real avg_estimated_pomodoros
    real avg_actual_pomodoros
    timestamptz updated_at
  }

  notes {
    uuid id PK
    uuid user_id FK
    uuid category_id FK
    text title
    text content
    boolean is_pinned
  }

  automation_rules {
    uuid id PK
    uuid user_id FK
    text name
    text recipe_key
    boolean enabled
    automation_trigger_type trigger_type
    jsonb conditions_json
    automation_action_type action_type
    jsonb action_config_json
    timestamptz created_at
    timestamptz updated_at
  }

  automation_runs {
    uuid id PK
    uuid rule_id FK
    uuid user_id FK
    text event_id
    automation_trigger_type trigger_type
    automation_run_status status
    text summary
    jsonb metadata_json
    timestamptz executed_at
  }

  calendar_connections {
    uuid id PK
    uuid user_id FK
    text provider
    text account_email
    text calendar_id
    text encrypted_access_token
    text encrypted_refresh_token
    timestamptz token_expires_at
    text sync_token
    boolean write_back_enabled
    timestamptz last_synced_at
    timestamptz created_at
    timestamptz updated_at
  }

  calendar_events {
    uuid id PK
    uuid user_id FK
    calendar_event_source source
    text external_id
    text title
    timestamptz start_at
    timestamptz end_at
    boolean is_all_day
    boolean is_focusflow_managed
    text status
    timestamptz updated_at
  }

  time_blocks {
    uuid id PK
    uuid user_id FK
    uuid task_id FK
    text title
    timestamptz start_at
    timestamptz end_at
    time_block_status status
    time_block_window_type window_type
    text google_event_id
    timestamptz created_at
    timestamptz updated_at
  }

  notifications {
    uuid id PK
    uuid user_id FK
    uuid task_id FK
    uuid habit_id FK
    text title
    text message
    notification_type type
    boolean is_read
  }

  api_keys {
    uuid id PK
    uuid user_id FK
    text name
    text key_prefix
    text key_hash UK
    jsonb scopes
    text webhook_secret
    timestamptz last_used_at
    timestamptz revoked_at
    timestamptz created_at
  }
```

### PostgreSQL Enums (`src/db/schema.ts`)

| Enum Name | Values |
| --- | --- |
| `priority` | `LOW`, `MEDIUM`, `HIGH` |
| `task_status` | `TODO`, `IN_PROGRESS`, `COMPLETED` |
| `habit_frequency` | `DAILY`, `WEEKLY`, `MONTHLY` |
| `focus_session_type` | `FOCUS`, `SHORT_BREAK`, `LONG_BREAK` |
| `focus_session_status` | `IN_PROGRESS`, `COMPLETED`, `CANCELLED` |
| `focus_session_state` | `RUNNING`, `PAUSED`, `COMPLETED`, `ABANDONED` |
| `interruption_source` | `MEETING`, `SLACK_OR_CHAT`, `BLOCKER`, `CONTEXT_SWITCH`, `FATIGUE`, `OTHER` |
| `notification_type` | `TASK`, `HABIT`, `REMINDER`, `SYSTEM` |
| `automation_trigger_type` | `focus.started`, `focus.paused`, `focus.completed`, `focus.abandoned`, `task.completed`, `task.overdue_streak` |
| `automation_action_type` | `habit.auto_checkin`, `webhook.dispatch`, `task.tag_needs_breakdown`, `ui.fatigue_nudge` |
| `automation_run_status` | `SUCCESS`, `SKIPPED`, `FAILED` |
| `time_block_status` | `PROPOSED`, `LOCKED`, `COMPLETED`, `DISMISSED` |
| `time_block_window_type` | `DEEP`, `SHALLOW` |
| `calendar_event_source` | `GOOGLE`, `MANUAL` |

### Constraints & Indexes

- Deleting a row in `users` cascades to all owned tables (`onDelete: "cascade"`), including `user_velocity_profiles`, `automation_rules`, `automation_runs`, `calendar_connections`, `calendar_events`, and `time_blocks`. Deleting an `automation_rule` cascades its `automation_runs`. Deleting a `category` cascades its category-scoped `user_velocity_profiles` row while setting `tasks.category_id` and `notes.category_id` to `NULL`. Deleting a `task` cascades to `task_tags`, `task_attachments`, `task_context_snapshots`, and `time_blocks`. Deleting a `focus_session` cascades to `focus_interruptions` and sets `task_context_snapshots.session_id` to `NULL`.
- Deleting a `task` or `habit` sets optional foreign keys (`task_id`, `habit_id`) to `NULL` on dependent records (`onDelete: "set null"`).
- Unique indexes enforce uniqueness on `users(email)`, `users(firebase_uid)`, `categories(user_id, name)`, `tags(user_id, name)`, `habit_completions(habit_id, completed_date)`, `user_velocity_profiles(user_id, category_id)` (where `category_id IS NOT NULL`), `user_velocity_profiles(user_id)` (partial unique index where `category_id IS NULL`), `automation_runs(rule_id, event_id)` (idempotency guard against duplicate rule execution), `calendar_connections(user_id, provider)`, and `calendar_events(user_id, external_id)`.
- Performance indexes cover `focus_interruptions(session_id)`, `focus_interruptions(user_id, created_at)`, `task_context_snapshots(task_id, created_at)`, `user_velocity_profiles(user_id)`, `automation_rules(user_id, trigger_type, enabled)`, `automation_runs(user_id, executed_at)`, `calendar_events(user_id, start_at, end_at)`, and `time_blocks(user_id, start_at, end_at)`.
- `task_tags` uses a composite primary key `(task_id, tag_id)`.
- `task_attachments` supports two storage modes:
  - **Object Storage (`local` / `r2` / `s3`)**: Up to **5 files per task**, **15 MB (`15,728,640` bytes) per file**, safe MIME allowlist (`image/png`, `image/jpeg`, `image/webp`, `image/gif`, `application/pdf`, `text/plain`, `text/markdown`, `text/csv`, `application/json`, `.docx`, `.xlsx`, `.zip`) with blocked dangerous extensions (`.exe`, `.sh`, `.html`, `.svg`, `.js`, etc.). Pending rows (`upload_status = "PENDING"`) are excluded from task listings until confirmed (`upload_status = "READY"`).
  - **Legacy PostgreSQL Base64 (`storage_provider = "postgres"`)**: Preserved for backward compatibility (max 2 files/task, max 512 KB decoded). Task listing queries hydrate attachment metadata only and omit `data_base64`.
- Note: The `notifications` table is provisioned in `src/db/schema.ts` for future reminders; no `/api/notifications` route is mounted yet.

---

## API Conventions

### Authentication & Rate Limiting

- Protected routes require `Authorization: Bearer <token>` (either a FocusFlow 7-day JWT or, when Firebase is configured, a Firebase ID token).
- General `/api` rate limit (`server/src/middlewares/rateLimit.middleware.ts`): **300 requests / 1 minute** (`2000` when `NODE_ENV=test`).
- Auth rate limit on `POST /api/users/register` and `POST /api/users/login`: **30 requests / 15 minutes** (`500` when `NODE_ENV=test`).
- AI rate limit on `POST /api/ai/decompose-task` and `POST /api/ai/assistant`: **15 requests / 1 minute** (`500` when `NODE_ENV=test`).

### Standard Response Envelopes

**Success:**

```json
{
  "success": true,
  "message": "Optional status message",
  "data": {}
}
```

*(For `POST /api/users/register` and `POST /api/users/login`, `user` and `token` are returned both inside `data` and at the top level for backward compatibility.)*

**Error (`server/src/middlewares/error.middleware.ts`):**

```json
{
  "success": false,
  "code": "VALIDATION_ERROR",
  "message": "Validation failed",
  "errors": {
    "title": ["Title is required"]
  }
}
```

Common error codes: `VALIDATION_ERROR` (`400`), `INVALID_ID` (`400`), `INVALID_REFERENCE` (`400`), `UNAUTHORIZED` (`401`), `SESSION_EXPIRED` (`401`), `FORBIDDEN` (`403`), `NOT_FOUND` (`404`), `CONFLICT` (`409`), `RATE_LIMITED` / `AI_RATE_LIMITED` (`429`), `INTERNAL_ERROR` (`500`), `AI_INVALID_RESPONSE` / `AI_UPSTREAM_ERROR` (`502`), `AI_SERVICE_UNAVAILABLE` / `DATABASE_UNAVAILABLE` (`503`).

---

## Endpoints

### Health

| Method | Path | Auth | Response |
| --- | --- | --- | --- |
| `GET` | `/api/health` | Public | `200` `{ success: true, data: { status: "ok" } }` |

### Users & Auth (`/api/users`)

Defined in `server/src/routes/user.routes.ts` and validated by `server/src/validators/user.validator.ts`.

| Method | Path | Auth | Request Body | Response |
| --- | --- | --- | --- | --- |
| `POST` | `/api/users/register` | Public (auth rate limit) | `{ name, email, password (min 8), timezone? }` | `201` `{ success, message, data: { user, token }, user, token }` |
| `POST` | `/api/users/login` | Public (auth rate limit) | `{ email, password }` | `200` `{ success, message, data: { user, token }, user, token }` |
| `POST` | `/api/users/logout` | Bearer | — | `200` `{ success, message }` (increments `token_version`) |
| `GET` | `/api/users/me` | Bearer | — | `200` `{ success, data: UserProfile }` (includes `dailyFocusBudgetMinutes`, `workdayStartHour`, `workdayEndHour`) |
| `PATCH` / `PUT` | `/api/users/me` | Bearer | `{ name?, theme? ("light"\|"dark"), language? ("en"\|"es"\|"fr"\|"de"), timezone?, focusDurationMinutes? (5–120), shortBreakMinutes? (1–30), longBreakMinutes? (5–60), dailyFocusBudgetMinutes? (30–720), workdayStartHour? (0–22), workdayEndHour? (1–23, must be > start) }` | `200` `{ success, message, data: UserProfile }` |
| `GET` | `/api/users/me/notifications` | Bearer | — | `200` `{ success, data: { calendarFeedToken, emailRemindersEnabled, dailyDigestHour, timezone, smtpConfigured } }` |
| `PATCH` | `/api/users/me/notifications` | Bearer | `{ emailRemindersEnabled?, dailyDigestHour? (0–23), timezone? }` | `200` `{ success, data: NotificationPreferences }` |
| `POST` | `/api/users/me/notifications/rotate-token` | Bearer | — | `200` `{ success, data: NotificationPreferences }` (rotates private iCal feed token) |
| `GET` | `/api/users/:id` | Bearer (own ID only) | — | `200` `{ success, data: UserProfile }` (`403` for other user IDs) |

### Dashboard (`/api/dashboard`)

Defined in `server/src/routes/dashboard.routes.ts`.

| Method | Path | Auth | Query Params | Response |
| --- | --- | --- | --- | --- |
| `GET` | `/api/dashboard` | Bearer | `timezone?` (IANA string, default `"UTC"`) | `200` `{ success, data: { dateKey, overview, todayTasks, overdueTasks, upcomingTasks, unscheduledOpenTasks, habits, focusDailyHistory } }` |

`overview` contains: `openTasksCount`, `completedTodayCount`, `completedTasksTotal`, `overdueCount`, `dueTodayCount`, `habitsCompletedToday`, `habitsTotal`, `todayFocusMinutes`, `todayFocusSessions`, `weeklyFocusMinutes`.

### Tasks (`/api/tasks`)

Defined in `server/src/routes/task.routes.ts` and validated by `server/src/validators/task.validator.ts`.

![Tasks Management View](./images/tasks.png)

| Method | Path | Auth | Request / Query | Response |
| --- | --- | --- | --- | --- |
| `GET` | `/api/tasks` | Bearer | Query: `status?` (`TODO`\|`IN_PROGRESS`\|`COMPLETED`), `priority?` (`LOW`\|`MEDIUM`\|`HIGH`), `categoryId?`, `tagId?`, `dueFilter?` (`all`\|`today`\|`overdue`\|`upcoming`\|`no_date`), `search?`, `sortBy?` (`createdAt`\|`dueDate`\|`priority`\|`updatedAt`\|`title`), `sortOrder?` (`asc`\|`desc`), `page?` (default `1`), `limit?` (1–100, default `50`), `timezone?` | `200` `{ success, data: Task[], pagination: { page, limit, total, totalPages } }` |
| `POST` | `/api/tasks` | Bearer | Body: `{ title, description?, status?, priority?, categoryId?, dueDate?, reminderTime?, estimatedMinutes? (1–1440), estimatedPomodoros? (1–20), isImportant?, tagIds?: uuid[] }` | `201` `{ success, message, data: Task }` |
| `POST` | `/api/tasks/bulk` | Bearer | Body: `{ tasks: CreateTaskInput[] }` (1–20 tasks inserted atomically in one PostgreSQL transaction; supports `estimatedPomodoros`) | `201` `{ success, message, data: Task[] }` |
| `GET` | `/api/tasks/:id/invite.ics` | Bearer | — | `200` `text/calendar` `.ics` invite download for the task |
| `GET` | `/api/tasks/:id` | Bearer | — | `200` `{ success, data: Task }` |
| `PATCH` | `/api/tasks/:id` | Bearer | Body: partial fields from `POST /api/tasks` (transitioning to `COMPLETED` enqueues `calibration:recompute`) | `200` `{ success, message, data: Task }` |
| `PATCH` | `/api/tasks/:id/toggle` | Bearer | — | `200` `{ success, message, data: Task }` (toggles `COMPLETED` ↔ `TODO`, updates `completedAt`, and enqueues `calibration:recompute` on completion) |
| `DELETE` | `/api/tasks/:id` | Bearer | — | `200` `{ success, message }` |
| `POST` | `/api/tasks/:id/attachments/presign` | Bearer | Body: `{ fileName, mimeType, sizeBytes }` (up to 5 files/task, max 15 MB, safe MIME + extension allowlist) | `201` `{ success, data: { attachmentId, uploadUrl, method: "PUT", headers, expiresAt }, ... }` |
| `POST` | `/api/tasks/:id/attachments/:attachmentId/confirm` | Bearer | Body (optional): `{ sha256? }` (verifies object exists in storage and marks `uploadStatus = "READY"`) | `200` `{ success, message, data: TaskAttachmentMeta }` |
| `POST` | `/api/tasks/:id/attachments` *(legacy)* | Bearer | Body: `{ fileName (max 200), mimeType, dataBase64 }` (max 2 files/task, max 512 KB decoded, safe MIME allowlist) | `201` `{ success, message, data: TaskAttachmentMeta }` |
| `GET` | `/api/tasks/:id/attachments/:attachmentId/download` | Bearer | Query (optional): `redirect=1` | For object storage: `200` `{ success, data: { downloadUrl, expiresAt }, downloadUrl, expiresAt }` (or `302` redirect with `?redirect=1`). For legacy `postgres` blobs: `200` binary stream with `Content-Disposition: attachment` |
| `DELETE` | `/api/tasks/:id/attachments/:attachmentId` | Bearer | — | `200` `{ success, message }` (deletes object from R2/S3 or Local Disk + removes DB row) |
| `PUT` | `/api/attachments/local-upload/:token` | Signed HMAC token | Raw binary body (up to 15 MB; mounted before `express.json`) | `200` `{ success, data: { sizeBytes, sha256 } }` (Local Disk driver only) |
| `GET` | `/api/attachments/local-download/:token` | Signed HMAC token | — | `200` binary stream with `Content-Disposition: attachment` and `Cache-Control: private, no-store` (Local Disk driver only) |

### Habits (`/api/habits`)

Defined in `server/src/routes/habit.routes.ts` and validated by `server/src/validators/habit.validator.ts`.

![Habits & Streak Tracker](./images/habits.png)

| Method | Path | Auth | Request / Query | Response |
| --- | --- | --- | --- | --- |
| `GET` | `/api/habits` | Bearer | Query: `timezone?` (default `"UTC"`) | `200` `{ success, data: HabitWithHistory[] }` (includes `completedToday`, `currentStreak`, `bestStreak`, `recentDays`) |
| `POST` | `/api/habits` | Bearer | Body: `{ name, description?, frequency? ("DAILY"\|"WEEKLY"\|"MONTHLY"), target? (1–31), estimatedMinutes? (1–240, default 15), color? (#RRGGBB) }`; Query: `timezone?` | `201` `{ success, message, data: HabitWithHistory }` |
| `PATCH` | `/api/habits/:id` | Bearer | Body: partial fields from `POST /api/habits`; Query: `timezone?` | `200` `{ success, message, data: HabitWithHistory }` |
| `DELETE` | `/api/habits/:id` | Bearer | — | `200` `{ success, message }` |
| `POST` | `/api/habits/:id/check-in` | Bearer | Body: `{ date? ("YYYY-MM-DD"), timezone?, completed?: boolean }` | `200` `{ success, message, data: HabitWithHistory }` |

### Categories & Tags (`/api/categories`, `/api/tags`)

Defined in `server/src/routes/taxonomy.routes.ts` and validated by `server/src/validators/taxonomy.validator.ts`.

| Method | Path | Auth | Request Body | Response |
| --- | --- | --- | --- | --- |
| `GET` | `/api/categories` | Bearer | — | `200` `{ success, data: Category[] }` |
| `POST` | `/api/categories` | Bearer | `{ name (max 50), color? (#RRGGBB) }` | `201` `{ success, message, data: Category }` |
| `PATCH` | `/api/categories/:id` | Bearer | `{ name?, color? }` | `200` `{ success, message, data: Category }` |
| `DELETE` | `/api/categories/:id` | Bearer | — | `200` `{ success, message }` |
| `GET` | `/api/tags` | Bearer | — | `200` `{ success, data: Tag[] }` |
| `POST` | `/api/tags` | Bearer | `{ name (max 40), color? (#RRGGBB) }` | `201` `{ success, message, data: Tag }` |
| `PATCH` | `/api/tags/:id` | Bearer | `{ name?, color? }` | `200` `{ success, message, data: Tag }` |
| `DELETE` | `/api/tags/:id` | Bearer | — | `200` `{ success, message }` |

### Focus Sessions & Context Recovery (`/api/focus`)

Defined in `server/src/routes/focus.routes.ts` and validated by `server/src/validators/focus.validator.ts`.

| Method | Path | Auth | Request / Query | Response |
| --- | --- | --- | --- | --- |
| `GET` | `/api/focus/overview` | Bearer | Query: `timezone?` (default `"UTC"`) | `200` `{ success, data: { todayFocusMinutes, todayFocusSeconds, todayCompletedSessions, weeklyFocusMinutes, dailyHistory, recentSessions } }` |
| `GET` | `/api/focus/active` | Bearer | — | `200` `{ success, data: { session: ActiveFocusSessionDTO \| null }, session }` (with live server-computed `elapsedSec`, `remainingSec`, and `latestContextSnapshot`) |
| `POST` | `/api/focus/sessions/start` | Bearer | Body: `{ taskId?, mode ("focus"\|"short_break"\|"long_break"), plannedDurationSec, notes?, clientId? }` | `201` `{ success, data: { session }, session }`; returns `409` `{ error, activeSession }` if another active session exists |
| `POST` | `/api/focus/sessions/:id/pause` | Bearer | Body (optional): `{ interruption?: { source, note? }, contextSnapshot?: { stoppedAt, nextMicroStep, referenceUrl? }, clientId? }` | `200` `{ success, data: { session, interruption, contextSnapshot } }` (broadcasts `focus.updated`) |
| `POST` | `/api/focus/sessions/:id/resume` | Bearer | Body (optional): `{ clientId? }` | `200` `{ success, data: { session }, session }` (closes open interruption `resumed_at`, broadcasts `focus.updated`) |
| `POST` | `/api/focus/sessions/:id/complete` | Bearer | Body (optional): `{ contextSnapshot?, notes?, clientId? }` | `200` `{ success, data: { session, contextSnapshot } }` (broadcasts `focus.completed`) |
| `POST` | `/api/focus/sessions/:id/abandon` | Bearer | Body (optional): `{ interruption?, contextSnapshot?, notes?, clientId? }` | `200` `{ success, data: { session, interruption, contextSnapshot } }` (broadcasts `focus.abandoned`) |
| `GET` | `/api/focus/tasks/:taskId/latest-context` | Bearer | — | `200` `{ success, data: { snapshot: TaskContextSnapshotDTO \| null }, snapshot }` |
| `POST` | `/api/focus/sessions` *(legacy)* | Bearer | Body: `{ taskId?, sessionType? ("FOCUS"\|"SHORT_BREAK"\|"LONG_BREAK"), plannedMinutes? (1–180), notes? }` | `201` `{ success, message, data: FocusSession }` |
| `PATCH` | `/api/focus/sessions/:id/pause` *(legacy)* | Bearer | — | `200` `{ success, message, data: FocusSession }` |
| `PATCH` | `/api/focus/sessions/:id/resume` *(legacy)* | Bearer | — | `200` `{ success, message, data: FocusSession }` |
| `PATCH` | `/api/focus/sessions/:id/complete` *(legacy)* | Bearer | Body: `{ actualSeconds (0–86400), status? ("COMPLETED"\|"CANCELLED"), notes? }` | `200` `{ success, message, data: FocusSession }` |
| `POST` | `/api/focus/stream-ticket` | Bearer | — | `200` `{ success, data: { ticket, expiresAt } }` (short-lived ticket for legacy timer SSE stream) |
| `GET` | `/api/focus/stream` | Bearer or `?ticket=` | — | `text/event-stream` legacy per-user timer sync stream |

### Real-Time Events Stream (`/api/events`)

Defined in `server/src/routes/events.routes.ts` and backed by `server/src/events/sseHub.ts`.

| Method | Path | Auth | Stream Frames |
| --- | --- | --- | --- |
| `GET` | `/api/events/stream` | Bearer header only (rejects `?token=`) | `text/event-stream` emitting `event: connected`, 25s `: ping` keepalives, per-user `focus.updated`, `focus.completed`, `focus.abandoned` (`FocusSseEvent`), and `automation.triggered` notification payloads |

### Notes (`/api/notes`)

Defined in `server/src/routes/note.routes.ts` and validated by `server/src/validators/note.validator.ts`.

![Notes & Action Item Extraction](./images/notes.png)

| Method | Path | Auth | Request / Query | Response |
| --- | --- | --- | --- | --- |
| `GET` | `/api/notes` | Bearer | Query: `search?`, `categoryId?` | `200` `{ success, data: Note[] }` (pinned first, then newest updated) |
| `POST` | `/api/notes` | Bearer | Body: `{ title (max 140), content? (max 25000), categoryId?, isPinned? }` | `201` `{ success, message, data: Note }` |
| `GET` | `/api/notes/:id` | Bearer | — | `200` `{ success, data: Note & { detectedActions } }` |
| `PATCH` / `PUT` | `/api/notes/:id` | Bearer | Body: partial fields from `POST /api/notes` | `200` `{ success, message, data: Note }` |
| `DELETE` | `/api/notes/:id` | Bearer | — | `200` `{ success, message }` |
| `POST` | `/api/notes/:id/extract-tasks` | Bearer | Body: `{ selectedTitles?: string[], categoryId? }` | `201` `{ success, message, data: { extractedCount, tasks } }` |

### Velocity Calibration & Daily Capacity (`/api/calibration`, `/api/capacity`)

Defined in `server/src/routes/calibration.routes.ts` and backed by `server/src/services/calibration/velocityService.ts` and `server/src/services/capacity/capacityService.ts`. Shared DTOs live in `shared/types/calibration.ts`.

| Method | Path | Auth | Request Body | Response |
| --- | --- | --- | --- | --- |
| `GET` | `/api/calibration/profile` | Bearer | — | `200` `{ success, data: VelocityProfileDTO }` (`global`, `byCategory`, `chronotype`, `peakHours`, `updatedAt`) |
| `POST` | `/api/calibration/recompute` | Bearer | — | `200` `{ success, message, data: VelocityProfileDTO }` (synchronously recomputes and persists `user_velocity_profiles`) |
| `GET` | `/api/capacity/today` | Bearer | — | `200` `{ success, data: DailyCapacityDTO }` (`dailyBudgetMinutes`, `habitReservedMinutes`, `calendarBusyMinutes`, `plannedTaskMinutes`, `completedTodayMinutes`, `availableForTasksMinutes`, `remainingMinutes`, `utilizationPct`, `isOvercommitted`, `overcommitMinutes`, `calibratedTaskCount`) |
| `POST` | `/api/capacity/auto-defer` | Bearer | `{ dryRun?: boolean (default false), taskIds?: uuid[] }` | `200` `{ success, message, data: { committed, deferredCount, freedMinutes, targetDate, deferredTasks, newCapacityPreview?, updatedCapacity } }` (`dryRun: true` previews candidates without mutating; `dryRun: false` moves proposed/selected tasks to tomorrow in user's timezone) |

### AI Task Decomposer, Universal Breakdown & Voice/Text Assistant (`/api/ai`)

Defined in `server/src/routes/ai.routes.ts`, validated by `server/src/validators/ai.validator.ts` and `server/src/validators/assistant.validator.ts`, and backed by `@google/genai` (`server/src/lib/gemini.ts`, `server/src/services/ai.service.ts`, `server/src/services/assistant.service.ts`, `server/src/services/assistantTools.ts`).

| Method | Path | Auth | Request Body | Response |
| --- | --- | --- | --- | --- |
| `POST` | `/api/ai/decompose-task` | Bearer (AI rate limit) | `{ goal (5–300 chars), targetDate? ("YYYY-MM-DD" \| ISO datetime), autoCreate? (boolean, default false) }` | `200` (preview) or `201` (`autoCreate: true`) `{ success, data: { strategySummary, subtasks: [...], workspaceContext, velocitySummary, createdTasks? } }` (default `gemini-4-hydrogen`, overridable via `GEMINI_MODEL`) |
| `POST` | `/api/ai/breakdown` | Bearer (AI rate limit) | `{ prompt, contextType ("task" \| "habit" \| "note" \| "focus"), targetMinutes? }` | `200` `{ success, data: { strategySummary, steps, suggestedPitfallsToAvoid } }` (default `gemini-4-hydrogen`, overridable via `GEMINI_MODEL`) |
| `POST` | `/api/ai/assistant` | Bearer (AI rate limit) | `{ message (1–2000 chars), history?: [{ role ("user"\|"assistant"), text }], timezone? (IANA string, default "UTC"), currentRoute? }` | `200` `{ success, data: { reply, model ("gemini-3.8-flash"), actions: [{ tool, entity, mutated, status ("ok"\|"error"), summary }], mutatedEntities: [...] } }` (22 dynamic CRUD/workflow tools across up to 5 tool rounds) |

### Analytics & Energy Profile (`/api/analytics`)

Defined in `server/src/routes/analytics.routes.ts` and backed by `server/src/services/analytics.service.ts` and `server/src/utils/energyEngine.ts`.

| Method | Path | Auth | Request Body | Response |
| --- | --- | --- | --- | --- |
| `GET` | `/api/analytics/energy-profile` | Bearer | — | `200` `{ success, data: EnergyProfileResult }` (`cognitiveCapacityScore`, `capacityBand`, `burnoutRisk`, `hourlyPerformance`, `peakWindow`, `slumpWindow`, `recommendedSessionLength`, `focusStreakDays`, `weeklyFocusSeries`, `consistencyHeatmap28d`, `actionableInsight`) |
| `POST` | `/api/analytics/daily-briefing` | Bearer | `{}` | `200` `{ success, data: { briefing, source ("gemini" \| "deterministic"), model ("gemini-3.5-flash-lite" \| null), generatedAt, cognitiveCapacityScore, recommendedSessionLength } }` |

### Automations (`/api/automations`)

Defined in `server/src/routes/automation.routes.ts` and backed by `server/src/services/automations/automationEngine.ts` and `shared/types/automations.ts`.

| Method | Path | Auth | Request Body | Response |
| --- | --- | --- | --- | --- |
| `GET` | `/api/automations/recipes` | Bearer | — | `200` `{ success, data: AutomationRecipeDefinition[] }` (metadata & defaults for `focus_to_habit`, `deep_work_webhook`, `procrastination_breaker`, `fatigue_circuit_breaker`) |
| `GET` | `/api/automations/rules` | Bearer | — | `200` `{ success, data: AutomationRuleDTO[] }` (ordered by `createdAt desc`) |
| `POST` | `/api/automations/rules` | Bearer | `{ name, recipeKey?, enabled?, triggerType, conditionsJson?, actionType, actionConfigJson? }` (validates recipe schemas and blocks non-HTTPS / private-network webhook URLs) | `201` `{ success, message, data: AutomationRuleDTO }` |
| `PATCH` | `/api/automations/rules/:id` | Bearer | `{ name?, enabled?, conditionsJson?, actionConfigJson? }` (verifies ownership & re-validates config) | `200` `{ success, message, data: AutomationRuleDTO }` |
| `DELETE` | `/api/automations/rules/:id` | Bearer | — | `200` `{ success, message }` (verifies ownership) |
| `POST` | `/api/automations/rules/:id/test` | Bearer | — | `200` `{ success, data: { ok, statusCode?, latencyMs?, summary?, error? } }` (dispatches signed test ping for webhooks or verifies non-webhook config, and records a test row in `automation_runs`) |
| `GET` | `/api/automations/runs` | Bearer | — | `200` `{ success, data: Array<AutomationRunDTO & { ruleName }> }` (latest 30 executions ordered by `executedAt desc`) |

### Calendar Sync & Manual Meetings (`/api/calendar`)

Defined in `server/src/routes/schedule.routes.ts` and backed by `server/src/integrations/googleCalendar/googleCalendarService.ts` and `shared/types/schedule.ts`.

| Method | Path | Auth | Request / Query | Response |
| --- | --- | --- | --- | --- |
| `GET` | `/api/calendar/feed/:token` | Private feed token | Optional `.ics` suffix | `200` `text/calendar` subscribable iCal feed with 15m `VALARM` reminders (`server/src/routes/calendar.routes.ts`) |
| `GET` | `/api/calendar/status` | Bearer | — | `200` `{ success, data: { connected, googleOAuthConfigured, accountEmail, writeBackEnabled, lastSyncedAt } }` |
| `GET` | `/api/calendar/google/auth-url` | Bearer | — | `200` `{ success, data: { url } }` (HMAC-signed `state` token) or `503` if Google OAuth env vars are not configured |
| `GET` | `/api/calendar/google/callback` | Signed `state` | Query: `code`, `state` | Exchanges OAuth code, encrypts tokens with AES-256-GCM, runs initial sync, and redirects to relative `/schedule?calendar=connected` (or `error`) |
| `POST` | `/api/calendar/sync` | Bearer | — | `200` `{ success, data: { synced, upsertedCount, deletedCount, usedIncrementalSync, lastSyncedAt } }` |
| `PATCH` | `/api/calendar/settings` | Bearer | Body: `{ writeBackEnabled: boolean }` | `200` `{ success, data: CalendarConnectionStatusDTO }` |
| `DELETE` | `/api/calendar/disconnect` | Bearer | — | `200` `{ success, data: { disconnected: true } }` (removes connection & synced `GOOGLE` events; preserves `MANUAL` events) |
| `POST` | `/api/calendar/events/manual` | Bearer | Body: `{ title, startAt (ISO datetime), endAt (ISO datetime > startAt) }` | `201` `{ success, data: CalendarEventDTO }` |
| `DELETE` | `/api/calendar/events/:id` | Bearer | — | `200` `{ success, data: { deleted: true, id } }` (verifies ownership) |

### Glass-Box Day Schedule & Ripple Rebalance (`/api/schedule`)

Defined in `server/src/routes/schedule.routes.ts` and backed by `server/src/services/scheduler/slotPacker.ts`.

| Method | Path | Auth | Request / Query | Response |
| --- | --- | --- | --- | --- |
| `GET` | `/api/schedule/day` | Bearer | Query: `date?` (`YYYY-MM-DD`, defaults to today in user's timezone) | `200` `{ success, data: DayScheduleDTO }` (`date`, `timezone`, `workdayStartHour`, `workdayEndHour`, `peakHours`, `events`, `timeBlocks`, `conflictingBlockIds`) |
| `POST` | `/api/schedule/propose` | Bearer | Body: `{ date?, bufferMinutes? (0–60, default 10), taskIds?: uuid[] }` | `200` `{ success, data: { date, proposedBlocks, unscheduledTasks } }` (pure ghost preview; does not persist) |
| `POST` | `/api/schedule/lock` | Bearer | Body: `{ blocks: [{ taskId, title, startAt, endAt, windowType }], writeToGoogle?: boolean }` | `201` `{ success, data: { blocks: TimeBlockDTO[] } }` (persists `LOCKED` blocks; writes back to Google Calendar if `writeBackEnabled` is active) |
| `POST` | `/api/schedule/rebalance/preview` | Bearer | Body: `{ date?, bufferMinutes? (0–60) }` | `200` `{ success, data: RippleRebalancePreviewDTO }` (`date`, `changes` with old/new timestamps & reason, `unschedulableBlockIds`, `conflictingBlockIds`) |
| `POST` | `/api/schedule/rebalance/commit` | Bearer | Body: `{ moves: [{ blockId, newStartAt?, newEndAt?, dismiss?: boolean }] }` | `200` `{ success, data: { updatedBlocks, dismissedBlockIds } }` (atomically updates/dismisses locked blocks & syncs Google write-back if present) |
| `PATCH` | `/api/schedule/blocks/:id` | Bearer | Body: `{ startAt?, endAt?, status? ("PROPOSED"\|"LOCKED"\|"COMPLETED"\|"DISMISSED") }` | `200` `{ success, data: TimeBlockDTO }` |
| `DELETE` | `/api/schedule/blocks/:id` | Bearer | — | `200` `{ success, data: { deleted: true, id } }` (deletes block & removes synced Google event if present) |

### Guided Morning & Evening Rituals (`/api/rituals`)

Defined in `server/src/routes/rituals.routes.ts`.

| Method | Path | Auth | Request Body | Response |
| --- | --- | --- | --- | --- |
| `GET` | `/api/rituals/morning` | Bearer | — | `200` `{ success, data: { date, timezone, overdueTasks, todayCapacity, todayEvents, proposedBlocks, unscheduledTasks } }` |
| `POST` | `/api/rituals/morning/triage` | Bearer | `{ decisions: [{ taskId: uuid, action: "today" \| "tomorrow" \| "archive" }] }` | `200` `{ success, data: { updatedCount, todayCapacity, proposedBlocks, unscheduledTasks } }` (atomically updates overdue tasks & recalculates capacity + ghost plan) |
| `GET` | `/api/rituals/evening` | Bearer | — | `200` `{ success, data: { date, timezone, plannedPomodoros, completedPomodoros, focusMinutes, completedTasksCount, openTodayTasksCount, interruptionBreakdown, habitsCompletedCount, habitsTotalCount, markdownSummary } }` |

### Scoped API Keys (`/api/api-keys`)

Defined in `server/src/routes/apiKeys.routes.ts` and persisted in `api_keys` (storing only SHA-256 hashes of `ff_live_...` keys).

| Method | Path | Auth | Request Body | Response |
| --- | --- | --- | --- | --- |
| `GET` | `/api/api-keys` | Bearer | — | `200` `{ success, data: ApiKeySummary[] }` (`id`, `name`, `keyPrefix`, `scopes`, `hasWebhookSecret`, `lastUsedAt`, `createdAt`; never exposes `keyHash` or `webhookSecret`) |
| `POST` | `/api/api-keys` | Bearer | `{ name (1–80 chars), scopes? ("ingest:write"\|"mcp:read"\|"mcp:write"), generateWebhookSecret? (default true) }` | `201` `{ success, message, data: ApiKeySummary & { rawKey, webhookSecret } }` (`rawKey` and `webhookSecret` shown once) |
| `DELETE` | `/api/api-keys/:id` | Bearer | — | `200` `{ success, message, data: { id, revoked: true } }` (soft-revokes key owned by user) |

### Omnichannel Ingestion Webhooks (`/api/ingest`)

Defined in `server/src/routes/ingest.routes.ts`. Duplicate deliveries are deduplicated via PostgreSQL unique index `(user_id, external_source, external_id)`.

| Method | Path | Auth | Request Body | Response |
| --- | --- | --- | --- | --- |
| `POST` | `/api/ingest/github/:keyPrefix` | `X-Hub-Signature-256` (HMAC-SHA256 with `webhookSecret`) or `X-API-Key` | GitHub `ping`, `issues` (`opened`/`assigned`/`reopened`/`closed`), or `pull_request` (`review_requested`/`opened`/`reopened`/`closed`) payload | `201` created or `200` updated/deduplicated/completed `{ success, data: { task, deduplicated?, completed? } }` |
| `POST` | `/api/ingest/email` | Scoped API Key (`ingest:write`) | `{ from, subject, textBody?, htmlBody?, messageId?, priority? }` (parses `[HIGH]` / `!urgent` / `[LOW]` subject tokens & strips HTML) | `201` created or `200` deduplicated `{ success, data: { task, deduplicated } }` |

### Native Model Context Protocol Server (`/api/mcp`)

Defined in `server/src/routes/mcp.routes.ts` and `server/src/mcp/focusflowMcp.ts`. Stateless Streamable HTTP JSON-RPC endpoint for IDE & AI agent clients (Cursor, Claude Code, Gemini CLI).

| Method | Path | Auth | Registered MCP Tools |
| --- | --- | --- | --- |
| `POST` / `GET` / `DELETE` | `/api/mcp` | Bearer JWT or Scoped API Key (`Authorization: Bearer ff_live_...` / `X-API-Key` with `mcp:read` / `mcp:write`) | `get_today_capacity`, `list_tasks`, `create_task`, `start_focus_session`, `log_interruption_or_pause`, `save_context_snapshot`, `mcp:health` (returns service status, active session count & handler latency) |

### Mobile QR Focus Companion (`/api/companion`)

Defined in `server/src/routes/companion.routes.ts`. Scoped companion tokens (`typ: "focus_companion"`, 2-hour TTL, HMAC-SHA256 signed with a domain-separated key) are accepted exclusively via the `X-Companion-Token` header and never grant general workspace API access.

| Method | Path | Auth | Request Body | Response |
| --- | --- | --- | --- | --- |
| `POST` | `/api/companion/session-qr` | Bearer JWT | — | `200` `{ success, data: { companionUrl, qrDataUrl (PNG data URL), expiresAt } }` |
| `GET` | `/api/companion/state` | `X-Companion-Token` | — | `200` `{ success, data: { activeSession, todayCapacity: { utilizationPct, completedTodayMinutes, dailyBudgetMinutes }, openTodayTasks } }` |
| `GET` | `/api/companion/stream` | `X-Companion-Token` | — | `text/event-stream` emitting `connected`, `focus.updated`, `focus.completed`, `focus.abandoned` |
| `POST` | `/api/companion/focus/pause` | `X-Companion-Token` | `{ source?, note?, interruption?, contextSnapshot? }` | `200` `{ success, data: { session, interruption, contextSnapshot } }` |
| `POST` | `/api/companion/focus/resume` | `X-Companion-Token` | — | `200` `{ success, data: { session } }` |
| `POST` | `/api/companion/focus/complete` | `X-Companion-Token` | `{ notes?, contextSnapshot? }` | `200` `{ success, data: { session, contextSnapshot } }` |
| `POST` | `/api/companion/quick-capture` | `X-Companion-Token` | `{ title (1–140 chars), priority? ("LOW"\|"MEDIUM"\|"HIGH") }` | `201` `{ success, data: { id, title, priority, status, dueDate } }` |
