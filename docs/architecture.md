# Architecture

FocusFlow is a full-stack TypeScript productivity workspace organized as an npm workspaces monorepo (`client/` and `server/`) sharing a PostgreSQL data layer in `src/db/`.

## System Overview & Tech Stack

| Layer | Technologies | Key Files |
| --- | --- | --- |
| Frontend | React 19, TypeScript, Vite 8, React Router 7, Tailwind CSS 4 (`@tailwindcss/vite`), Framer Motion, Three.js (`three`), React Hook Form, Zod 4, Axios, Lucide icons, Web Speech API (`SpeechRecognition`) | `client/src/App.tsx`, `client/src/index.css`, `client/vite.config.ts`, `client/src/lib/api.ts`, `client/src/components/focus/FocusSanctuary3D.tsx`, `client/src/features/assistant/components/AssistantWidget.tsx` |
| Backend API | Node.js (ESM), Express 5, TypeScript, Zod 4, `bcryptjs`, `jsonwebtoken`, `express-rate-limit`, `cors`, Server-Sent Events (SSE), `pg-boss`, `node-cron`, `nodemailer`, `ical-generator`, `@google/genai`, `@aws-sdk/client-s3` + `@aws-sdk/s3-request-presigner`, `@modelcontextprotocol/sdk`, `qrcode` | `server/src/app.ts`, `server/src/server.ts`, `server/src/events/sseHub.ts`, `server/src/workers/queue.ts`, `server/src/services/emailReminderService.ts`, `server/src/services/calendar.service.ts`, `server/src/services/assistant.service.ts`, `server/src/services/assistantTools.ts`, `server/src/mcp/focusflowMcp.ts`, `server/src/services/storage/objectStorage.ts` |
| Optional OAuth | Firebase Auth client SDK (`firebase/auth`) + `firebase-admin` server ID token verification (dynamically enabled only when configured) | `client/src/lib/firebase.ts`, `server/src/lib/firebase-admin.ts` |
| Database | PostgreSQL via `pg.Pool` (with TCP keepalive, idle timeout recycling, and transient disconnect handling) and Drizzle ORM (`drizzle-orm/node-postgres`, `drizzle-kit`) | `src/db/schema.ts`, `src/db/index.ts`, `src/db/drizzle.config.ts` |
| Testing | Node built-in test runner (`node:test` via `tsx`) and Vitest (`vitest.config.ts`) | `server/src/tests/*.test.ts`, `server/src/services/scheduler/slotPacker.test.ts`, `server/src/routes/phase3.routes.test.ts`, `server/src/routes/phase4.routes.test.ts`, `server/src/routes/phase5a.routes.test.ts`, `server/src/routes/phase5b.routes.test.ts`, `client/src/**/*.test.ts` |

## System Architecture Diagram

```mermaid
flowchart LR
  Browser["Browser (React 19 + Vite SPA)"]
  Storage["localStorage (JWT, Theme, Active Focus Timer)"]
  Express["Express 5 Server (:3000)"]
  Static["Static SPA (client/dist)"]
  MW["Middleware (CORS, Rate Limiter, Auth, Error Handler)"]
  Controllers["Controllers + Zod Validators"]
  Services["Services + Pure Utils (Streaks, Note Extractor)"]
  Repos["Drizzle Repositories"]
  PG[("PostgreSQL (pg.Pool)")]
  Firebase["Firebase Auth (Optional)"]

  Browser <--> Storage
  Browser -->|GET /... non-API| Express --> Static
  Browser -->|HTTP JSON /api/* + Bearer Token| Express --> MW
  MW -.->|Optional ID Token Verify| Firebase
  MW --> Controllers --> Services --> Repos --> PG
```

## Folder Structure

```text
.
├── client/                     # React 19 + Vite SPA workspace
│   ├── index.html              # HTML entry point & typography (Plus Jakarta Sans, DM Sans, JetBrains Mono)
│   ├── vite.config.ts          # Vite + Tailwind v4 + /api dev proxy
│   └── src/
│       ├── index.css           # Semantic light/dark design tokens (@theme inline) & surface elevation utilities
│       ├── App.tsx             # Route table, MotionConfig (reducedMotion="user") & ProtectedWorkspace wrapper
│       ├── context/            # AuthContext (session restore, theme sync, logout) & ToastContext
│       ├── lib/                # Axios client + interceptors, fetch SSE client (sseClient.ts), optional Firebase init
│       ├── components/         # AppLayout shell, ProtectedRoute, TaskFormModal, PitfallsEditor, AiUniversalBreakdownModal, ShortcutsHelpModal, focus/FocusSanctuary3D, analytics/ (ConsistencyGraph, EnergyProfileCard), motion/, ui/
│       ├── features/           # Domain types, Zod form schemas, focused UI components, and API service clients
│       │   ├── assistant/      # AssistantWidget.tsx (slide-over voice/text drawer) & assistantService.ts
│       │   ├── auth/
│       │   ├── automations/    # automationService.ts (recipes, rules, test pings, runs, IF/THEN formatter)
│       │   ├── calibration/    # calibrationService.ts, DailyCapacityBar (with Auto-Defer modal)
│       │   ├── dashboard/
│       │   ├── focus/          # focusService.ts, PauseContextModal, ResumeContextBanner, CompanionQrModal
│       │   ├── habits/
│       │   ├── integrations/   # integrationsService.ts, IntegrationsPanel (API Keys, MCP JSON, GitHub/Email setup)
│       │   ├── notes/
│       │   ├── schedule/       # scheduleService.ts, MorningStartupModal, EveningShutdownModal
│       │   └── tasks/
│       ├── pages/              # Route views (Auth, Dashboard, Tasks, Habits, Focus, Schedule, Notes, Automations, Settings, Companion)
│       └── utils/              # Date formatting, Focus Timer helpers, task search, shortcuts, 15 MB attachment utils, Web Speech API helpers (speechRecognition.ts)
├── server/                     # Express 5 + TypeScript API workspace
│   ├── tsconfig.json           # Compiles server/src and ../src/db into server/dist
│   └── src/
│       ├── server.ts           # HTTP listener on 0.0.0.0:$PORT (default 3000) + pg-boss & SQL pool graceful shutdown hooks
│       ├── app.ts              # Express app, CORS, rawBody capture for HMAC webhooks, API mounts (/api/*), SPA serving
│       ├── events/             # Per-user in-memory SSE hub (sseHub.ts) & typed Domain Event Bus (domainEventBus.ts)
│       ├── integrations/       # External API clients (googleCalendar/googleCalendarService.ts w/ AES-256-GCM token crypto)
│       ├── mcp/                # Native Streamable HTTP Model Context Protocol server (focusflowMcp.ts)
│       ├── workers/            # Durable PostgreSQL background job queue via pg-boss (queue.ts)
│       ├── lib/                # Env validation, AppError factories, shared Gemini client (gemini.ts), optional Firebase Admin
│       ├── middlewares/        # Auth (JWT + optional Firebase), scoped API key auth (apiKeyAuth.middleware.ts), rate limiting, error handling
│       ├── routes/             # Express routers mounted under /api/* (including /api/ai, /api/api-keys, /api/ingest, /api/mcp, /api/companion)
│       ├── controllers/        # HTTP request parsing & JSON response envelopes
│       ├── validators/         # Zod request body & query schemas (including assistant.validator.ts)
│       ├── services/           # Business rules, focus state machine, calibration, capacity, scheduler/slotPacker, notes/noteTaskSync, automations engine, S3/R2/local object storage, AI decomposer & AI assistant (assistant.service.ts, assistantTools.ts)
│       ├── repositories/       # Drizzle ORM PostgreSQL queries
│       ├── utils/              # JWT signing/verification, streak engine, note task extractor
│       └── tests/              # Pure logic unit tests & live PostgreSQL integration tests (node:test + Vitest)
├── src/
│   └── db/                     # Shared Drizzle PostgreSQL layer
│       ├── schema.ts           # 21 PostgreSQL tables, enums, indexes, and Drizzle relations
│       ├── index.ts            # Lazy global pg.Pool (Cloud SQL discrete vars or DATABASE_URL) with TCP keepalive, idle timeout recycling, and transient disconnect classifier
│       └── drizzle.config.ts   # Drizzle Kit schema push/migration config
├── shared/
│   └── types/                  # Shared API & SSE contract DTOs (assistant.ts, focus.ts, calibration.ts, automations.ts, schedule.ts)
└── docs/                       # Project documentation and UI screenshots
```

## Core Application Routes

Defined in `client/src/App.tsx`:

- **Public-only routes** (`PublicOnlyRoute` redirects authenticated users to `/dashboard`): `/login`, `/register`
- **Public standalone scoped route** (outside `AppLayout`, authenticated strictly via `X-Companion-Token`): `/companion/:token`
- **Protected workspace routes** (`ProtectedRoute` + `AppLayout` sidebar/mobile drawer): `/dashboard`, `/tasks`, `/habits`, `/focus`, `/schedule`, `/notes`, `/automations`, `/settings`
- Fallback routes (`/` and `*`) redirect to `/dashboard`.

![Sign In Screen](./images/login.png)

![Dashboard Overview](./images/dashboard.png)

## Data Flow & Key Design Patterns

### 1. Layered Backend Separation & Database Pool Resilience
Every API endpoint follows the flow `routes → middlewares → controllers → validators (Zod) → services → repositories (Drizzle) → PostgreSQL`. All errors flow into `server/src/middlewares/error.middleware.ts`, which translates `ZodError` (`400`), `AppError` (custom status/code), PostgreSQL error codes (`23505` → `409`, `22P02` → `400`, `23503` → `400`), and transient database disconnects (`503 DATABASE_UNAVAILABLE`) into consistent JSON without exposing stack traces. `src/db/index.ts` configures `pg.Pool` with `keepAlive: true`, `keepAliveInitialDelayMillis: 10000`, `idleTimeoutMillis: 20000`, and `allowExitOnIdle: true`, and classifies expected scale-to-zero / idle socket terminations (`isTransientPgConnectionError`) so idle disconnects recover cleanly without noisy fatal logs; `server/src/server.ts` drains `pg-boss` and closes `pool.end()` on `SIGINT`/`SIGTERM`.

### 2. Authentication & Session Lifecycle

```mermaid
sequenceDiagram
  participant U as Browser (AuthContext)
  participant API as Express (/api/users)
  participant DB as PostgreSQL (users)

  U->>API: POST /api/users/login (email, password)
  API->>DB: Lookup user & verify bcrypt hash
  API-->>U: { user, token (7d JWT with tokenVersion) }
  U->>U: Save JWT to localStorage ("focusflow_token")

  Note over U,API: On Page Reload
  U->>API: GET /api/users/me (Authorization: Bearer <token>)
  API->>DB: Verify JWT & match user.tokenVersion
  API-->>U: { success: true, data: user }

  Note over U,API: On Sign Out
  U->>API: POST /api/users/logout
  API->>DB: Increment users.token_version
  U->>U: Clear localStorage & auth state
```

- **Token revocation**: `POST /api/users/logout` increments `users.token_version` so previously issued JWTs are immediately rejected by `server/src/middlewares/auth.middleware.ts`.
- **Optional Google Sign-In**: When `firebase-applet-config.json` or `VITE_FIREBASE_*` / `FIREBASE_PROJECT_ID` is configured, `client/src/lib/firebase.ts` and `server/src/lib/firebase-admin.ts` enable Google Sign-In via popup. Firebase ID tokens are stored only in memory (`inMemoryToken` in `client/src/lib/api.ts`), verified server-side, and upserted into `users`. When unconfigured, the server boots cleanly and the UI hides the Google Sign-In button.
- **Unauthorized interceptor**: Any non-auth `401` response clears tokens and triggers `AuthContext`'s unauthorized handler.

### 3. Server-Authoritative Focus Timer, Authenticated SSE Sync & Durable Queue
- **Server-authoritative state machine (`server/src/services/focus.service.ts`)**: Active focus sessions are stored in PostgreSQL with `state` (`RUNNING | PAUSED | COMPLETED | ABANDONED`), `elapsed_sec`, `planned_duration_sec`, `started_at`, `paused_at`, and `last_resumed_at`. On load, `FocusPage.tsx` calls `GET /api/focus/active` and reconciles any optimistic `localStorage` cache (`focusflow_active_timer_v1`) to the server's wall-clock timestamps. Single active session per user is enforced via `409 Conflict` returning `{ error, activeSession }`.
- **Authenticated SSE cross-tab sync & live notifications (`server/src/events/sseHub.ts`, `client/src/lib/sseClient.ts`)**: Browser consumers (`AppLayout.tsx`, `FocusPage.tsx`, and `AutomationsPage.tsx`) subscribe to `GET /api/events/stream` via native `fetch` + `ReadableStream` with `Authorization: Bearer <token>` (never query-string JWTs) and automatic exponential backoff (`1s → 15s`). `sseClient.ts` multiplexes subscriptions by URL so all mounted views share one live SSE connection per tab. State transitions broadcast `focus.updated`, `focus.completed`, `focus.abandoned`, and `automation.triggered` to every open tab for that user.
- **Interruption & context recovery (`PauseContextModal.tsx`, `ResumeContextBanner.tsx`)**: Pausing or abandoning a session optionally persists an interruption (`focus_interruptions`) and a task context breadcrumb (`task_context_snapshots`) surfaced automatically above the timer whenever that task is selected.
- **Durable background jobs (`server/src/workers/queue.ts`)**: `pg-boss` manages persistent scheduled and asynchronous jobs directly in PostgreSQL — recurring email reminders, `calibration:recompute` velocity profile recomputation, `automation.rule.evaluate` event dispatch, an hourly `automation.overdue.sweep`, and a 15-minute `calendar.google.sync` incremental calendar sync — started in `server/src/server.ts` and stopped cleanly on `SIGINT`/`SIGTERM`.

![Focus Timer Workspace](./images/focus.png)

### 4. Pure, Unit-Tested Domain Engines
- **Habit streak calculation** (`server/src/utils/streak.ts`): Computes `currentStreak` and `bestStreak` from deduplicated `YYYY-MM-DD` completion keys in the user's IANA timezone, preserving an active streak through yesterday if today has not yet been checked in.
- **Deterministic note action extraction** (`server/src/utils/noteExtractor.ts`): Parses unchecked Markdown checkboxes (`- [ ]`), `TODO:` / `ACTION:` prefixes, and bullet action lines into deduplicated task drafts without calling external LLM APIs.
- **EWMA personal velocity & chronotype engine** (`server/src/services/calibration/velocityService.ts`): Pure, deterministic functions compute exponentially weighted moving average (`alpha = 0.35`, ratio clamped to `[0.5, 3.0]`, cold-start guard for `< 2` samples) global and per-category effort multipliers alongside timezone-bucketed hourly completion rates (`peakHours`).
- **Glass-Box Slot Packer & Ripple Rebalance solver** (`server/src/services/scheduler/slotPacker.ts`): Pure deterministic interval arithmetic that merges overlapping calendar meetings (`subtractBusyIntervals`), classifies free gaps into `DEEP` (`>= 60m`) vs. `SHALLOW` (`25–59m`), packs high-priority multi-Pomodoro tasks into user `peakHours` with transition buffers (`packDaySchedule`), flags overlaps (`findConflictingBlockIds`), and computes minimal future-only relocation diffs (`computeRippleRebalance`) without ever mutating past or unaffected blocks.

### 5. Global Keyboard Shortcuts & Direct-to-Storage Task Attachments
- **Global shortcuts (`client/src/utils/shortcuts.ts`, `client/src/components/layout/AppLayout.tsx`, `client/src/components/ShortcutsHelpModal.tsx`)**: A pure matcher (`matchGlobalShortcut`) evaluates modifier and `G` navigation chord shortcuts (`D`, `T`, `H`, `F`, `C`, `N`, `A`, `S`) across all authenticated pages while automatically ignoring typing inside inputs, textareas, selects, and `contenteditable` fields (except `Ctrl/Cmd+K`, `Ctrl+N`, `Ctrl+Shift+A`, and `Ctrl+Shift+D`). On `/dashboard`, `Shift+M` opens the Morning Startup Plan modal and `Shift+E` opens the Evening Shutdown modal. Creating a task from the global shortcut modal dispatches `focusflow:tasks-changed` so `/dashboard` and `/tasks` refresh seamlessly.
- **15 MB Object Storage attachments with signed Local Disk fallback (`server/src/services/storage/objectStorage.ts`, `server/src/validators/attachment.validator.ts`, `client/src/utils/attachments.ts`, `client/src/features/tasks/services/taskService.ts`)**: Tasks support up to **5 files** (**15 MB** each) across a strict allowlist (`PNG`, `JPG`, `WebP`, `GIF`, `PDF`, `TXT`, `MD`, `CSV`, `JSON`, `DOCX`, `XLSX`, `ZIP`; dangerous script/executable formats such as `.html`, `.svg`, `.exe`, `.sh` are blocked). Uploads follow a 3-step **presign → direct `PUT` (with XHR progress bar) → confirm** pipeline backed by Cloudflare R2 / AWS S3 presigned URLs when `STORAGE_*` credentials are configured, or an automatic HMAC-SHA256 signed Local Disk driver (`STORAGE_LOCAL_DIR`, default `./.data/uploads`) verified with `crypto.timingSafeEqual` and strict path confinement. `localAttachmentRoutes` is mounted at `/api/attachments` before `express.json()` so raw binary uploads up to 15 MB (including `.json` files) bypass the JSON body parser. Existing legacy `postgres`-stored attachments (`storageProvider = "postgres"`) remain 100% downloadable through the same dual-mode download endpoint.

### 6. Personal Velocity Calibration, Calendar-Aware Capacity Physics & Reality-Calibrated AI
- **Velocity profile persistence & async recomputation (`user_velocity_profiles`, `server/src/services/calibration/velocityService.ts`)**: Completing a task via `PATCH /api/tasks/:id` or `PATCH /api/tasks/:id/toggle` enqueues a singleton `calibration:recompute` job in `pg-boss` (with direct recomputation available via `POST /api/calibration/recompute`). Multipliers and top-3 peak focus hours are surfaced in `SettingsPage.tsx`.
- **Daily Capacity Meter & Auto-Defer Guard (`server/src/services/capacity/capacityService.ts`, `client/src/features/calibration/components/DailyCapacityBar.tsx`)**: Calculates `availableForTasksMinutes = max(0, dailyFocusBudgetMinutes - habitReservedMinutes - calendarBusyMinutes)` (where `calendarBusyMinutes` is the merged non-all-day, non-FocusFlow-managed meeting time clipped to the user's `workdayStartHour`–`workdayEndHour` window) against velocity-calibrated effort of open tasks due today or overdue. Mounted near the top of `DashboardPage.tsx` and `TasksPage.tsx`, it shows `Meetings` minutes whenever meetings exist, renders color-coded utilization (`< 85%` emerald, `85–100%` amber, `> 100%` rose), and exposes a 1-click **Auto-Defer Excess** confirmation modal (`dryRun: true` preview → selectable checkboxes with live predicted utilization → `dryRun: false` commit moving chosen low-leverage tasks to tomorrow).
- **Reality-calibrated AI Task Decomposer (`server/src/services/ai.service.ts`, `client/src/components/AiDecomposeModal.tsx`)**: Injects the user's learned multipliers and peak focus hours into the Gemini prompt and deterministically applies category/global calibration to each proposed subtask. The modal displays a calibration context banner (or cold-start note), raw vs. reality-adjusted Pomodoro counts with notes, and persists `estimatedPomodoros` on bulk creation.

### 7. Deterministic Automation Engine, Domain Event Bus & Management UI
- **Domain Event Bus (`server/src/events/domainEventBus.ts`)**: Focus and task lifecycle services emit typed domain event envelopes (`focus.started`, `focus.paused`, `focus.completed`, `focus.abandoned`, `task.completed`, `task.overdue_streak`) with a recursion depth guard (`depth >= 1` dropped to prevent infinite trigger loops) into `pg-boss` (`automation.rule.evaluate`).
- **Rule Evaluator & Built-In Recipes (`server/src/services/automations/automationEngine.ts`, `server/src/routes/automation.routes.ts`)**: Evaluates enabled user rules with per-event idempotency enforced by a unique PostgreSQL index on `automation_runs(rule_id, event_id)`. Supports 4 built-in recipes: `focus_to_habit` (auto check-in daily habit once daily focused minutes hit threshold), `deep_work_webhook` (Slack/Discord/custom JSON webhook with optional `X-FocusFlow-Signature` HMAC-SHA256 header and outbound HTTPS + private-network blocking), `procrastination_breaker` (auto-tags chronically overdue tasks), and `fatigue_circuit_breaker` (detects consecutive short abandoned sessions and pushes a recovery nudge).
- **Automations Workspace & Live Toasts (`client/src/pages/AutomationsPage.tsx`, `client/src/features/automations/services/automationService.ts`, `client/src/components/layout/AppLayout.tsx`)**: Provides a 4-recipe quick-enable gallery with modal configuration backed by real Categories, Tags, and Habits; Active & Paused Rules list with toggle switches, human-readable IF/THEN summaries, inline synthetic test results/latency, and deletion; and a live-updating Recent Automation Runs audit table paired with dismissible global SSE toast notifications.

### 8. Glass-Box Time-Blocking, Calendar Sync & Daily Rituals
- **Google Calendar OAuth2 & Manual Meetings (`server/src/integrations/googleCalendar/googleCalendarService.ts`, `server/src/routes/schedule.routes.ts`)**: Uses native `fetch` against Google OAuth2 and Calendar v3 REST APIs (zero heavy SDK dependencies). Access and refresh tokens are encrypted at rest with authenticated AES-256-GCM (`scryptSync` key derived from `CALENDAR_TOKEN_SECRET || JWT_SECRET`), OAuth `state` is HMAC-signed to prevent CSRF, and syncs use incremental `syncToken` cursors (falling back cleanly to a 7-day full sync on HTTP `410 Gone`). When Google credentials are unconfigured, users still get full day planning, conflict detection, and Ripple Rebalance via built-in Manual Meetings (`POST /api/calendar/events/manual`). Optional write-back (`writeBackEnabled`) tags FocusFlow-created Google events with `extendedProperties.private.focusflowManaged = "true"` so they are never double-counted as external conflicts.
- **Day Timeline & Glass-Box Ghost Blocks (`client/src/pages/SchedulePage.tsx`, `client/src/features/schedule/services/scheduleService.ts`)**: Renders an hourly workday grid (`workdayStartHour`–`workdayEndHour`, configurable in `SettingsPage.tsx`) with a live current-time red indicator, slate meeting cards, solid emerald/indigo locked focus blocks (each with 1-click **Start Focus** navigation to `/focus?taskId=...`), and dashed translucent **Ghost Blocks** from `POST /api/schedule/propose` badged `Deep Peak`, `Deep Window`, or `Shallow Gap`. Approving via the sticky approval bar locks blocks (`POST /api/schedule/lock`); adding an overlapping meeting surfaces an amber conflict banner opening the **Ripple Rebalance Diff** modal (`POST /api/schedule/rebalance/preview` → `POST /api/schedule/rebalance/commit`).
- **Guided Daily Rituals (`server/src/routes/rituals.routes.ts`, `MorningStartupModal.tsx`, `EveningShutdownModal.tsx`)**:
  - **Morning Startup (`Shift+M`)**: 3-step stepper — *1. Triage Overdue* (atomic batch `Today` / `Tomorrow` / `Archive` via `POST /api/rituals/morning/triage`), *2. Review Capacity & Meetings*, and *3. Lock Day Plan* (1-click lock proposed focus blocks and jump to `/schedule`).
  - **Evening Shutdown (`Shift+E`)**: Displays Planned vs. Actual Pomodoros, Completed Tasks, Habit Streak progress, Top Interruption Culprits bars, and a copyable Markdown daily standup summary (`GET /api/rituals/evening`).

### 9. Bidirectional Note Sync, Native MCP Server, Omnichannel Webhooks & Mobile QR Companion
- **Bidirectional Note ↔ Task Sync (`server/src/services/notes/noteTaskSync.ts`, `client/src/pages/NotesPage.tsx`, `client/src/pages/TasksPage.tsx`)**: Extracting tasks from a note injects `<!-- ff:task:<uuid> -->` markers inline and links `tasks.source_note_id`. Checking or unchecking a marked checkbox in a note updates the linked task's status (`TODO` ↔ `COMPLETED`), and toggling a task updates the corresponding Markdown checkbox inside its source note using an infinite-loop guard. `NotesPage.tsx` displays `"Synced with Tasks (N)"` badges and a Write/Preview mode that hides raw comment markers, while `TasksPage.tsx` displays compact source badges (`GitHub`, `Email`, `MCP`, `Companion`, `From Note`).
- **Scoped API Keys & Omnichannel Ingestion (`api_keys`, `server/src/routes/apiKeys.routes.ts`, `server/src/routes/ingest.routes.ts`, `client/src/features/integrations/components/IntegrationsPanel.tsx`)**: API keys (`ff_live_...`) are stored only as SHA-256 hashes alongside per-key `whsec_...` webhook secrets revealed once on creation in **Settings → Developer & Integrations Hub**. GitHub webhooks (`POST /api/ingest/github/:keyPrefix`) verify `X-Hub-Signature-256` against the raw body with `crypto.timingSafeEqual` and deduplicate via a unique index on `(user_id, external_source, external_id)`. Inbound email (`POST /api/ingest/email`) parses `[HIGH]`/`!urgent` priority tokens, strips HTML cleanly, and deduplicates by `messageId`.
- **Native Streamable HTTP MCP Server (`server/src/mcp/focusflowMcp.ts`, `server/src/routes/mcp.routes.ts`)**: Stateless JSON-RPC MCP endpoint at `/api/mcp` accepting either a standard user JWT or a scoped `ff_live_...` API key (`mcp:read` / `mcp:write`), exposing 7 tools backed directly by FocusFlow services: `get_today_capacity`, `list_tasks`, `create_task`, `start_focus_session`, `log_interruption_or_pause`, `save_context_snapshot`, and `mcp:health` (live status, active session count, and handler latency).
- **Zero-App Mobile QR Focus Companion (`server/src/routes/companion.routes.ts`, `client/src/features/focus/components/CompanionQrModal.tsx`, `client/src/pages/CompanionPage.tsx`)**: Clicking **Mirror to Phone** on `/focus` calls `POST /api/companion/session-qr` to generate a QR PNG data URL pointing to `/companion/:token` with a domain-separated 2-hour HMAC-SHA256 token. `CompanionPage.tsx` runs outside `AppLayout`, authenticates strictly via `X-Companion-Token` (including live SSE synchronization on `/api/companion/stream` via `sseClient.ts`), provides thumb-friendly Pause (with quick interruption chips `Meeting`, `Chat Ping`, `Blocker`, `Fatigue`), Resume, Complete, and Quick Capture to Inbox controls, and shows a graceful recovery screen when a token expires.

### 10. Voice & Text AI Workspace Assistant (`gemini-3.8-flash` Function Calling)
- **Slide-Over Drawer & Web Speech Capture (`client/src/features/assistant/components/AssistantWidget.tsx`, `client/src/utils/speechRecognition.ts`, `client/src/features/assistant/services/assistantService.ts`)**: Mounted inside `AppLayout.tsx` so it is available across all authenticated routes without modifying existing page files or styling tokens. Uses the browser's native `SpeechRecognition` / `webkitSpeechRecognition` API with live interim transcripts and automatic graceful fallback to text input when voice recognition is unavailable or microphone permission is denied.
- **Dynamic Tool Registry & Execution Loop (`server/src/services/assistant.service.ts`, `server/src/services/assistantTools.ts`, `server/src/validators/assistant.validator.ts`)**: `POST /api/ai/assistant` uses the `@google/genai` SDK pinned strictly to `gemini-3.8-flash` (while `POST /api/ai/decompose-task` and `POST /api/ai/breakdown` default to `gemini-4-hydrogen`, overridable via `GEMINI_MODEL`, and `POST /api/analytics/daily-briefing` uses `gemini-3.5-flash-lite` with deterministic fallback). `getAssistantFunctionDeclarations()` dynamically generates JSON `FunctionDeclaration` schemas for 22 existing CRUD/workflow operations across tasks, habits, notes, categories, tags, focus sessions, dashboard overview, and daily capacity. Whenever the model returns a `functionCall`, the backend validates arguments through the existing Zod validators, executes the existing ownership-scoped service function with the authenticated `userId`, returns the structured database result as a `functionResponse` (up to 5 tool rounds while preserving model turn context), and sends back a concise confirmation plus `actions` and `mutatedEntities`.
- **Immediate Workspace Refresh (`client/src/components/layout/AppLayout.tsx`)**: On any mutation returned in `mutatedEntities`, `AssistantWidget` dispatches existing workspace events (`notifyTasksChanged()`, `notifyCategoriesChanged()`) for event-driven views (`/dashboard`, `/tasks`) and notifies `AppLayout` to refresh non-event-driven pages (`/habits`, `/notes`, `/schedule`, `/automations`, `/settings`) via a scoped route-content refresh key while keeping the assistant drawer open.

### 11. Frontend Design System & UI Architecture
- **Semantic Token & Dual-Theme System (`client/src/index.css`)**: All surfaces, borders, text tiers, and brand accents are defined as CSS custom properties exposed to Tailwind CSS v4 via `@theme inline` (`canvas`, `sidebar`, `surface`, `elevated`, `subtle`, `surface-hover`, `line`, `line-strong`, `ink`, `ink-secondary`, `ink-muted`, `brand`, `brand-hover`) paired with `.surface-card` and `.surface-elevated` elevation classes. Light mode layers cool alabaster (`#F7F8FA`), tinted sidebar (`#F2F4F7`), crisp white surfaces (`#FFFFFF`), and hairline borders (`#E4E7EC`); Dark mode layers carbon-slate tones (`#0B0E12`, `#0E1217`, `#131820`, `#181E28`) with `#232B37` hairlines. Deep Pine Teal (`#0D736C` light / `#14B8A6` dark) serves as the restrained accent for active navigation, primary focus/planning CTAs (`Button` `accent` variant), and live telemetry.
- **Typography & Tabular Metrics (`client/index.html`, `client/src/index.css`)**: Pairs **Plus Jakarta Sans** (display headings), **DM Sans** (UI body copy), and **JetBrains Mono** (`tabular-nums` clocks, capacity gauges, timeline gutters, and keyboard shortcut caps).
- **Shared Primitives & Accessibility (`client/src/components/ui/`, `client/src/components/motion/`)**: Includes the geometric `BrandMark`, `Button` (`primary`, `accent`, `secondary`, `ghost`, `danger`), `FormFields` (with accessible `PasswordField` visibility toggle), `Modal`, unified `EmptyState`/`ErrorState`/skeleton states, top-right `ToastViewport` (anchored below the 56px header so notifications never overlap the bottom-right Assistant launcher), and `MotionConfig reducedMotion="user"` with lightweight `PageTransition` route animations.
- **Workspace Shell & Redesigned Screen Patterns**:
  - **Application Shell (`AppLayout.tsx`)**: Collapsible desktop sidebar (`256px` expanded / `70px` collapsed) with grouped *Workspace* and *Systems* navigation, a sticky 56px desktop contextual top bar (page breadcrumb, date, `Ctrl K` search trigger, `+ New task`), responsive mobile header/drawer, and keyboard shortcut footer.
  - **Authentication (`AuthPages.tsx`)**: Asymmetric 12-column editorial split featuring a dark telemetry preview panel, inline theme toggle, and `PasswordField` visibility controls.
  - **Dashboard & Analytics (`DashboardPage.tsx`, `DailyCapacityBar.tsx`, `ConsistencyGraph.tsx`, `EnergyProfileCard.tsx`)**: Hairline-divided 4-KPI metric strip, calendar-aware capacity bar, and 12-column quick capture + Today's tasks + Daily habits workspace positioned above the fold, followed by productivity consistency and cognitive energy visualizations.
  - **Focus & Mobile Companion (`FocusPage.tsx`, `CompanionPage.tsx`)**: Precision SVG radial progress chronometers (260px desktop dial with 12-tick bezel; 220px dark-mode companion dial) paired with clean segmented mode controls and zero-pill live sync indicators.
  - **Schedule, Tasks, Habits, Notes, Automations & Settings**: Unclipped hourly timeline grid with sticky `ghost-approval-bar` (`SchedulePage.tsx`), clean hairline-separated task/habit lists (`TasksPage.tsx`, `HabitsPage.tsx`), two-pane writing studio with word/action-line counts (`NotesPage.tsx`), icon+text automation status indicators and recipe cards (`AutomationsPage.tsx`), and a sticky desktop section-navigation rail + mobile horizontal jump bar (`SettingsPage.tsx` & `IntegrationsPanel.tsx`).
