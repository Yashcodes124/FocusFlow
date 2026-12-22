# FocusFlow

FocusFlow is a full-stack productivity workspace that connects daily task execution, habit consistency, timed focus sessions, and structured note-taking in one PostgreSQL-backed application. Built with React 19, TypeScript, Tailwind CSS v4, Express 5, and Drizzle ORM, it runs as a single full-stack service with full authentication, session restoration, and automated test coverage.

![App Preview](./docs/images/preview.png)

## Key Features

- **Authentication & Session Security**: Email/password registration and login (`bcryptjs` + 7-day JWT with server-side `tokenVersion` revocation on logout), session restoration via `GET /api/users/me`, protected routes, rate limiting, and optional Google Sign-In via Firebase Auth.
- **Dashboard Overview & Calendar-Aware Capacity Physics**: Live metrics for open tasks, completed today, daily habits, and today/7-day focus minutes, paired with quick task capture, prioritized Today/Overdue/Upcoming views, **Morning Plan (`Shift+M`)** and **Evening Shutdown (`Shift+E`)** guided rituals, and a color-coded **Daily Focus Capacity** bar (`Planned vs. Available`, automatically deducting reserved habit minutes and calendar meeting busy minutes) with a 1-click **Auto-Defer Excess** preview/commit workflow.
- **Day Timeline, Glass-Box Time-Blocking & Ripple Rebalance (`/schedule`)**: Hourly workday timeline showing meetings alongside dashed translucent **Ghost Blocks** generated deterministically by the chronotype-aware slot packer (`Auto-Plan Day`), sticky **Lock Plan / Discard** confirmation, automatic conflict detection when meetings overlap locked focus blocks, a **Ripple Rebalance Diff** modal (`Old Time → New Time`) before committing moves, 1-click **Start Focus** links, out-of-the-box manual meetings, and optional **Google Calendar OAuth2** two-way sync with incremental `syncToken` polling and AES-256-GCM encrypted tokens at rest.
- **Tasks, Categories, Tags & Direct-to-Storage Attachments**: Full CRUD, atomic bulk creation, completion toggle, priority and status filters, due-date filters (`today`, `overdue`, `upcoming`, `no_date`), real-time highlighted search across title and description, sorting, pagination, custom categories, many-to-many tags, Pomodoro estimates (`estimatedPomodoros`), and presigned file attachments (up to **5 files per task**, **15 MB each**, supporting PDF, PNG, JPG, WebP, GIF, TXT, MD, CSV, JSON, DOCX, XLSX, and ZIP via Cloudflare R2/S3 or a zero-config signed Local Disk fallback, with full backward compatibility for legacy PostgreSQL-stored blobs).
- **Global Keyboard Shortcuts**: Workspace-wide navigation and capture shortcuts — `Ctrl+N` / `Alt+N` / `N` (new task from any page), `Ctrl+K` / `Cmd+K` (jump to task search), `Ctrl+Shift+A` / `Alt+A` (AI Task Decomposer), `Ctrl+Shift+D` (toggle theme), `Shift+M` / `Shift+E` (Morning Startup & Evening Shutdown rituals on Dashboard), two-key `G` navigation chords (`G` then `D`/`T`/`H`/`F`/`C`/`N`/`A`/`S`), and `?` to open the Keyboard Shortcuts cheat sheet.
- **Reality-Calibrated AI Task Decomposer & Effort Estimator**: Break broad goals into 3–6 prioritized, Pomodoro-sized subtasks (`1–4` raw Pomodoros each) informed by your categories, tags, pending workload, peak focus hours, and personal EWMA velocity multipliers — showing raw vs. reality-adjusted Pomodoro estimates with inline editing and atomic batch creation (`POST /api/ai/decompose-task` + `POST /api/tasks/bulk`).
- **Voice & Text AI Workspace Assistant**: Persistent slide-over assistant drawer available across authenticated routes, combining browser-native Web Speech API voice capture (`SpeechRecognition` / `webkitSpeechRecognition`) with a text-input fallback. Powered server-side by `@google/genai` on `gemini-3.8-flash` (`POST /api/ai/assistant`) with dynamically registered JSON `functionDeclarations` mapped directly to existing task, habit, note, category, tag, focus, dashboard, and capacity services, executing multi-step `functionCall` → database → `functionResponse` loops and immediately refreshing the active workspace view on mutations.
- **Habit Tracking & Streaks**: Daily/weekly/monthly habits with timezone-aware check-ins, 7-day history tracking, calculated current/best streaks, and configurable `estimatedMinutes` reserved in your daily focus budget.
- **Server-Authoritative Focus Timer, Context Recovery & QR Phone Companion (`/focus`, `/companion/:token`)**: Pomodoro focus and break blocks synced live across tabs and devices via multiplexed authenticated Server-Sent Events (`/api/events/stream`), with an interruption logger, task context breadcrumbs (`Where I stopped` + `Exact next micro-step` + reference link), durable `pg-boss` background jobs, and a **Mirror to Phone** QR modal generating short-lived (2-hour), HMAC-signed scoped links (`X-Companion-Token`) to a distraction-free mobile desk timer & quick-capture remote (`/companion/:token`).
- **Workflow Automations & Live SSE Notifications (`/automations`)**: Deterministic event-driven automation engine with 4 built-in quick-enable recipes (*Focus → Habit Auto-Check-In*, *Deep-Work Presence Webhook* with Slack/Discord/custom JSON formatting and optional HMAC signing, *Procrastination Circuit Breaker*, and *Fatigue Recovery Trigger*), enable/pause toggles, synthetic test pings with inline HTTP status/latency feedback, an execution audit log, and live dismissible SSE toast alerts when rules fire.
- **Bidirectional Notes & Task Sync (`/notes`, `/tasks`)**: Searchable, pinnable notes with deterministic extraction of `- [ ]` checkboxes and `TODO:` / `ACTION:` lines into Tasks with invisible `<!-- ff:task:<uuid> -->` markers, live two-way checkbox-to-task completion sync, `"Synced with Tasks (N)"` indicators, a clean Write/Preview toggle, and compact task source badges (`GitHub`, `Email`, `MCP`, `Companion`, `From Note`).
- **Developer & Integrations Hub (`/settings`), Native MCP Server (`/api/mcp`) & Omnichannel Capture**: User-scoped SHA-256 hashed API keys (`ff_live_...`) with one-time secret & webhook secret (`whsec_...`) reveal and revocation; a stateless Streamable HTTP **Model Context Protocol (MCP)** server at `/api/mcp` exposing 7 tools (`get_today_capacity`, `list_tasks`, `create_task`, `start_focus_session`, `log_interruption_or_pause`, `save_context_snapshot`, `mcp:health`) with 1-click copyable JSON config for Cursor, Claude Code, and Gemini CLI; plus idempotent **GitHub Issues/PR webhooks** (HMAC-SHA256 verified) and **Inbound Email** task ingestion.
- **Workspace Settings & Personal Velocity Profile**: Profile management, persisted light/dark mode toggle, timezone, customizable Pomodoro durations, **Working Hours** (`workdayStartHour` / `workdayEndHour` bounds for the Day Timeline & Auto-Plan solver), **Daily Focus Budget** presets (`120m–360m` or custom `30–720m`), personal velocity & peak focus hours telemetry with manual recalculation, **Calendar Sync & Email Reminders** (private subscribable iCal feed with token rotation + opt-in morning briefing hour & SMTP integration), Developer & Integrations Hub, and category/tag management organized with a sticky section navigation rail.
- **Additional Verified Capabilities**: Universal AI Breakdown (`POST /api/ai/breakdown` across tasks, habits, notes, and focus sessions), Pitfalls-to-Avoid editor on tasks and habits, Three.js **3D Focus Sanctuary** (`FocusSanctuary3D`), single-task `.ics` calendar invites (`GET /api/tasks/:id/invite.ics`), cognitive energy profile analytics (`GET /api/analytics/energy-profile`), and AI/deterministic daily energy briefings (`POST /api/analytics/daily-briefing`, updated to `gemini-3.5-flash-lite`).
- **Cohesive Design System & Responsive Workspace UI**: Semantic light and dark theme token architecture (`Tailwind CSS v4`), typographic hierarchy pairing **Plus Jakarta Sans**, **DM Sans**, and **JetBrains Mono** (`tabular-nums`), collapsible desktop sidebar with a contextual top bar, asymmetric authentication flow, precision SVG radial focus chronometers on desktop and mobile companion, top-right non-overlapping toast notifications, and reduced-motion-compliant transitions.

## Application Feature & Page Inventory

| Route / Entry | Purpose | Key Data / Services | Status |
| --- | --- | --- | --- |
| `/login`, `/register` | Email/password auth + optional Google Sign-In | PostgreSQL `users`, JWT (`tokenVersion`), optional Firebase Auth | Implemented & verified (Firebase Google Sign-In unverified — not configured) |
| `/dashboard` | Productivity overview, quick capture, capacity bar, daily rituals, energy profile & consistency graph | `/api/dashboard`, `/api/capacity/today`, `/api/rituals/*`, `/api/analytics/*` | Implemented & verified |
| `/tasks` | Task CRUD, filters, search, sorting, pagination, bulk AI creation, 15 MB attachments, `.ics` invite | `/api/tasks*`, `/api/attachments/*`, local/R2/S3 storage | Implemented & verified (R2/S3 unverified — local disk fallback verified) |
| `/habits` | Habit CRUD, timezone-aware check-ins, streaks, pitfalls, AI breakdown | `/api/habits*`, `/api/ai/breakdown` | Implemented & verified |
| `/focus` | Server-authoritative Pomodoro timer, SSE sync, interruption/context recovery, 3D Sanctuary, QR mirror | `/api/focus/*`, `/api/events/stream`, `/api/companion/session-qr` | Implemented & verified |
| `/schedule` | Hourly workday timeline, ghost auto-plan, conflict detection, ripple rebalance, manual meetings, Google Calendar | `/api/schedule/*`, `/api/calendar/*` | Implemented & verified (Google OAuth2 sync unverified — credentials not configured) |
| `/notes` | Pinnable searchable notes, deterministic action extraction, bidirectional checkbox ↔ task sync | `/api/notes*`, `/api/ai/breakdown` | Implemented & verified |
| `/automations` | 4-recipe automation builder, enable/pause, synthetic test ping, audit log, live SSE toasts | `/api/automations/*`, `pg-boss` worker, `/api/events/stream` | Implemented & verified |
| `/settings` | Profile/timer/budget/workday settings, velocity profile, iCal feed & SMTP reminders, API keys & MCP hub, taxonomy | `/api/users/me*`, `/api/calibration/*`, `/api/api-keys*`, `/api/mcp`, `/api/categories*`, `/api/tags*` | Implemented & verified (live SMTP delivery unverified — console fallback active) |
| `/companion/:token` | Standalone mobile desk timer & quick capture remote | `/api/companion/*` (`X-Companion-Token` scoped 2h token) | Implemented & verified |

## Current Status & Known Gaps

- **Not Implemented (Planned / Schema-Only)**:
  - Password reset / forgot-password flow and email verification sending/confirmation UI (`users.is_email_verified` column exists, no flow wired).
  - In-app notifications inbox API/UI (`notifications` table exists in `src/db/schema.ts`, no `/api/notifications` route mounted).
- **External Integrations Requiring Manual Credentials**: Google Calendar OAuth2 sync, Firebase Google Sign-In, Cloudflare R2 / AWS S3 attachment storage, and live SMTP email delivery.
- **Upstream AI Model Availability**: `POST /api/ai/decompose-task` and `POST /api/ai/breakdown` default to `gemini-4-hydrogen` (overridable via `GEMINI_MODEL`), `POST /api/ai/assistant` is pinned to `gemini-3.8-flash`, and `POST /api/analytics/daily-briefing` uses `gemini-3.5-flash-lite` (with deterministic fallback). During live verification, `gemini-3.8-flash` and `gemini-4-hydrogen` intermittently returned HTTP `503 UNAVAILABLE` high-demand errors from the upstream Gemini API.

## Quick Start

```bash
# 1. Install workspace dependencies (root, client, and server)
npm install

# 2. Configure environment variables
cp .env.example .env
# Edit .env with JWT_SECRET, DATABASE_URL (local Postgres or Supabase), and optional GEMINI_API_KEY

# 3. Push the Drizzle PostgreSQL schema (21 tables)
npm run db:push

# 4. Run unit and PostgreSQL integration tests (53 Vitest + 72 node:test cases)
npm test

# 5. Build and start on http://localhost:3000
npm run build
npm start
```

## Documentation

- [Architecture](./docs/architecture.md) — System overview, tech stack, folder structure, routes, frontend design system, and Mermaid architecture/auth diagrams.
- [Local Setup](./docs/setup.md) — Prerequisites, installation steps, environment variable reference, and npm scripts.
- [API & Data Reference](./docs/api-and-data.md) — PostgreSQL schema (21 tables) with Mermaid ER diagram and complete REST endpoint reference.
- [Deployment](./docs/deployment.md) — Build pipeline, production environment requirements, and Node.js PaaS deployment checklist.
- [Phase 1: Focus Sync & Context Recovery](./docs/phase-1-focus-sync.md) — Detailed record of Phases 1A–1C (schema extensions, `pg-boss` queue, Focus state machine, authenticated SSE, and frontend recovery UX).
