# Architecture

FocusFlow is a full-stack TypeScript productivity workspace organized as an npm workspaces monorepo (`client/` and `server/`) sharing a PostgreSQL data layer in `src/db/`.

## System Overview & Tech Stack

| Layer | Technologies | Key Files |
| --- | --- | --- |
| Frontend | React 19, TypeScript, Vite 8, React Router 7, Tailwind CSS 4 (`@tailwindcss/vite`), React Hook Form, Zod 4, Axios, Lucide icons | `client/src/App.tsx`, `client/vite.config.ts`, `client/src/lib/api.ts` |
| Backend API | Node.js (ESM), Express 5, TypeScript, Zod 4, `bcryptjs`, `jsonwebtoken`, `express-rate-limit`, `cors`, Server-Sent Events (SSE), `pg-boss` | `server/src/app.ts`, `server/src/server.ts`, `server/src/events/sseHub.ts`, `server/src/workers/queue.ts` |
| Optional OAuth | Firebase Auth client SDK (`firebase/auth`) + `firebase-admin` server ID token verification (dynamically enabled only when configured) | `client/src/lib/firebase.ts`, `server/src/lib/firebase-admin.ts` |
| Database | PostgreSQL via `pg.Pool` and Drizzle ORM (`drizzle-orm/node-postgres`, `drizzle-kit`) | `src/db/schema.ts`, `src/db/index.ts`, `src/db/drizzle.config.ts` |
| Testing | Node built-in test runner (`node:test` via `tsx`) and Vitest (`vitest.config.ts`) | `server/src/tests/*.test.ts`, `client/src/**/*.vitest.test.ts` |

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
│   ├── index.html              # HTML entry point & fonts
│   ├── vite.config.ts          # Vite + Tailwind v4 + /api dev proxy
│   └── src/
│       ├── App.tsx             # Route table & ProtectedWorkspace wrapper
│       ├── context/            # AuthContext (session restore, theme sync, logout)
│       ├── lib/                # Axios client + interceptors, fetch SSE client (sseClient.ts), optional Firebase init
│       ├── components/         # AppLayout shell, ProtectedRoute, TaskFormModal, ShortcutsHelpModal, UI primitives
│       ├── features/           # Domain types, Zod form schemas, focused UI components, and API service clients
│       │   ├── auth/
│       │   ├── calibration/    # calibrationService.ts, DailyCapacityBar (with Auto-Defer modal)
│       │   ├── dashboard/
│       │   ├── focus/          # focusService.ts, PauseContextModal, ResumeContextBanner
│       │   ├── habits/
│       │   ├── notes/
│       │   └── tasks/
│       ├── pages/              # Route views (Auth, Dashboard, Tasks, Habits, Focus, Notes, Settings)
│       └── utils/              # Date formatting, Focus Timer helpers, task search, shortcuts, attachments
├── server/                     # Express 5 + TypeScript API workspace
│   ├── tsconfig.json           # Compiles server/src and ../src/db into server/dist
│   └── src/
│       ├── server.ts           # HTTP listener on 0.0.0.0:$PORT (default 3000) + pg-boss lifecycle hooks
│       ├── app.ts              # Express app, CORS, security headers, API mounts (/api/*), SPA serving
│       ├── events/             # Per-user in-memory SSE hub (sseHub.ts)
│       ├── workers/            # Durable PostgreSQL background job queue via pg-boss (queue.ts)
│       ├── lib/                # Env validation, AppError factories, optional Firebase Admin
│       ├── middlewares/        # Auth (JWT + optional Firebase), rate limiting, error handling
│       ├── routes/             # Express routers mounted under /api/* (including /api/events, /api/calibration, /api/capacity)
│       ├── controllers/        # HTTP request parsing & JSON response envelopes
│       ├── validators/         # Zod request body & query schemas
│       ├── services/           # Business rules, focus state machine, calibration/velocityService, capacity/capacityService, AI decomposer
│       ├── repositories/       # Drizzle ORM PostgreSQL queries
│       ├── utils/              # JWT signing/verification, streak engine, note task extractor
│       └── tests/              # Pure logic unit tests & live PostgreSQL integration tests (node:test + Vitest)
├── src/
│   └── db/                     # Shared Drizzle PostgreSQL layer
│       ├── schema.ts           # 14 PostgreSQL tables, enums, indexes, and Drizzle relations
│       ├── index.ts            # Lazy global pg.Pool (Cloud SQL discrete vars or DATABASE_URL)
│       └── drizzle.config.ts   # Drizzle Kit schema push/migration config
├── shared/
│   └── types/                  # Shared API & SSE contract DTOs (focus.ts, calibration.ts)
└── docs/                       # Project documentation and UI screenshots
```

## Core Application Routes

Defined in `client/src/App.tsx`:

- **Public-only routes** (`PublicOnlyRoute` redirects authenticated users to `/dashboard`): `/login`, `/register`
- **Protected workspace routes** (`ProtectedRoute` + `AppLayout` sidebar/mobile drawer): `/dashboard`, `/tasks`, `/habits`, `/focus`, `/notes`, `/settings`
- Fallback routes (`/` and `*`) redirect to `/dashboard`.

![Sign In Screen](./images/login.png)

![Dashboard Overview](./images/dashboard.png)

## Data Flow & Key Design Patterns

### 1. Layered Backend Separation
Every API endpoint follows the flow `routes → middlewares → controllers → validators (Zod) → services → repositories (Drizzle) → PostgreSQL`. All errors flow into `server/src/middlewares/error.middleware.ts`, which translates `ZodError` (`400`), `AppError` (custom status/code), and PostgreSQL error codes (`23505` → `409`, `22P02` → `400`, `23503` → `400`) into consistent JSON without exposing stack traces.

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
- **Authenticated SSE cross-tab sync (`server/src/events/sseHub.ts`, `client/src/lib/sseClient.ts`)**: `FocusPage.tsx` connects to `GET /api/events/stream` via native `fetch` + `ReadableStream` with `Authorization: Bearer <token>` (never query-string JWTs) and automatic exponential backoff (`1s → 15s`). State transitions broadcast `focus.updated`, `focus.completed`, and `focus.abandoned` to every open tab for that user.
- **Interruption & context recovery (`PauseContextModal.tsx`, `ResumeContextBanner.tsx`)**: Pausing or abandoning a session optionally persists an interruption (`focus_interruptions`) and a task context breadcrumb (`task_context_snapshots`) surfaced automatically above the timer whenever that task is selected.
- **Durable background jobs (`server/src/workers/queue.ts`)**: `pg-boss` manages persistent scheduled and asynchronous jobs directly in PostgreSQL (recurring email reminders and `calibration:recompute` velocity profile recomputation), started in `server/src/server.ts` and stopped cleanly on `SIGINT`/`SIGTERM`.

![Focus Timer Workspace](./images/focus.png)

### 4. Pure, Unit-Tested Domain Engines
- **Habit streak calculation** (`server/src/utils/streak.ts`): Computes `currentStreak` and `bestStreak` from deduplicated `YYYY-MM-DD` completion keys in the user's IANA timezone, preserving an active streak through yesterday if today has not yet been checked in.
- **Deterministic note action extraction** (`server/src/utils/noteExtractor.ts`): Parses unchecked Markdown checkboxes (`- [ ]`), `TODO:` / `ACTION:` prefixes, and bullet action lines into deduplicated task drafts without calling external LLM APIs.
- **EWMA personal velocity & chronotype engine** (`server/src/services/calibration/velocityService.ts`): Pure, deterministic functions compute exponentially weighted moving average (`alpha = 0.35`, ratio clamped to `[0.5, 3.0]`, cold-start guard for `< 2` samples) global and per-category effort multipliers alongside timezone-bucketed hourly completion rates (`peakHours`).

### 5. Global Keyboard Shortcuts & Lightweight Task Attachments
- **Global shortcuts (`client/src/utils/shortcuts.ts`, `client/src/components/layout/AppLayout.tsx`, `client/src/components/ShortcutsHelpModal.tsx`)**: A pure matcher (`matchGlobalShortcut`) evaluates modifier and chord shortcuts across all authenticated pages while automatically ignoring typing inside inputs, textareas, selects, and `contenteditable` fields (except `Ctrl/Cmd+K`, `Ctrl+N`, `Ctrl+Shift+A`, and `Ctrl+Shift+D`). Creating a task from the global shortcut modal dispatches `focusflow:tasks-changed` so `/dashboard` and `/tasks` refresh seamlessly.
- **Quick PostgreSQL-backed attachments (`src/db/schema.ts`, `server/src/validators/attachment.validator.ts`, `client/src/utils/attachments.ts`)**: Tasks support up to **2 lightweight files** (**max 512 KB** each) stored as base64 in `task_attachments`—requiring no external S3/GCS bucket. Task list endpoints return only metadata (`id`, `fileName`, `mimeType`, `sizeBytes`, `createdAt`) and omit `dataBase64`; binary payloads are served only through the authenticated `GET /api/tasks/:id/attachments/:attachmentId/download` route with `Content-Disposition: attachment` and a strict MIME allowlist.

### 6. Personal Velocity Calibration, Daily Capacity Physics & Reality-Calibrated AI
- **Velocity profile persistence & async recomputation (`user_velocity_profiles`, `server/src/services/calibration/velocityService.ts`)**: Completing a task via `PATCH /api/tasks/:id` or `PATCH /api/tasks/:id/toggle` enqueues a singleton `calibration:recompute` job in `pg-boss` (with direct recomputation available via `POST /api/calibration/recompute`). Multipliers and top-3 peak focus hours are surfaced in `SettingsPage.tsx`.
- **Daily Capacity Meter & Auto-Defer Guard (`server/src/services/capacity/capacityService.ts`, `client/src/features/calibration/components/DailyCapacityBar.tsx`)**: Calculates `availableForTasksMinutes = max(0, dailyFocusBudgetMinutes - habitReservedMinutes)` against velocity-calibrated effort of open tasks due today or overdue. Mounted near the top of `DashboardPage.tsx` and `TasksPage.tsx`, it shows color-coded utilization (`< 85%` emerald, `85–100%` amber, `> 100%` rose) and exposes a 1-click **Auto-Defer Excess** confirmation modal (`dryRun: true` preview → selectable checkboxes with live predicted utilization → `dryRun: false` commit moving chosen low-leverage tasks to tomorrow).
- **Reality-calibrated AI Task Decomposer (`server/src/services/ai.service.ts`, `client/src/components/AiDecomposeModal.tsx`)**: Injects the user's learned multipliers and peak focus hours into the Gemini prompt and deterministically applies category/global calibration to each proposed subtask. The modal displays a calibration context banner (or cold-start note), raw vs. reality-adjusted Pomodoro counts with notes, and persists `estimatedPomodoros` on bulk creation.
