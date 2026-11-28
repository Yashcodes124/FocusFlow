# Phase 1: Server-Authoritative Focus Sync, Context Recovery & Durable Jobs

This document records the changes shipped across **Phase 1A**, **Phase 1B**, and **Phase 1C** of FocusFlow.

## Summary of Capabilities Added

1. **Server-Authoritative Focus Timer State Machine**: Focus sessions now track authoritative lifecycle state (`RUNNING`, `PAUSED`, `COMPLETED`, `ABANDONED`) and wall-clock timestamps (`started_at`, `paused_at`, `last_resumed_at`, `ended_at`, `elapsed_sec`, `planned_duration_sec`) in PostgreSQL, enforcing a single active session per user (`409 Conflict` with `{ error, activeSession }`).
2. **Real-Time Authenticated SSE Sync**: A per-user Server-Sent Events hub (`GET /api/events/stream`) authenticates strictly via `Authorization: Bearer <token>` (never query-string tokens) and pushes `focus.updated`, `focus.completed`, and `focus.abandoned` frames to all open tabs/devices.
3. **Interruption Logging & Context Breadcrumbs**: Pausing or ending a focus block early opens a keyboard-first modal (`PauseContextModal`) to optionally log an interruption source (`MEETING`, `SLACK_OR_CHAT`, `BLOCKER`, `CONTEXT_SWITCH`, `FATIGUE`, `OTHER`) + note and a task context breadcrumb (`Where I stopped`, `Exact next micro-step`, optional `Reference URL`). Saved breadcrumbs surface automatically in `ResumeContextBanner` above the timer whenever that task is selected.
4. **Durable PostgreSQL Job Queue (`pg-boss`)**: Background email reminders run through a durable `pg-boss` queue persisted in PostgreSQL instead of relying solely on volatile in-memory timers, with graceful startup/shutdown hooks.

---

## Phase 1A — Schema Extensions, Shared DTOs & Durable Queue

### Database Schema (`src/db/schema.ts`)
- Added PostgreSQL enums:
  - `focus_session_state`: `RUNNING | PAUSED | COMPLETED | ABANDONED`
  - `interruption_source`: `MEETING | SLACK_OR_CHAT | BLOCKER | CONTEXT_SWITCH | FATIGUE | OTHER`
- Extended `focus_sessions` (backward-compatible defaults/nullables):
  - `state` (`focus_session_state`, default `COMPLETED`, not null)
  - `planned_duration_sec` (`integer`, nullable)
  - `elapsed_sec` (`integer`, default `0`, not null)
  - `paused_at`, `last_resumed_at` (`timestamptz`, nullable)
- Added `focus_interruptions` table:
  - `id`, `session_id` (FK → `focus_sessions.id`, `ON DELETE CASCADE`), `user_id` (FK → `users.id`, `ON DELETE CASCADE`), `source`, `note`, `resumed_at`, `created_at`
  - Indexes on `(session_id)` and `(user_id, created_at)`
- Added `task_context_snapshots` table:
  - `id`, `task_id` (FK → `tasks.id`, `ON DELETE CASCADE`), `user_id` (FK → `users.id`, `ON DELETE CASCADE`), `session_id` (FK → `focus_sessions.id`, `ON DELETE SET NULL`), `stopped_at`, `next_micro_step`, `reference_url`, `created_at`
  - Index on `(task_id, created_at)`

### Shared Contracts & Queue
- `shared/types/focus.ts` *(created)*: Shared DTOs (`FocusSessionState`, `InterruptionSource`, `ActiveFocusSessionDTO`, `FocusInterruptionDTO`, `TaskContextSnapshotDTO`, `FocusSseEvent`).
- `server/src/workers/queue.ts` *(created)*: `pg-boss` wrapper with `startQueue`, `stopQueue`, `enqueueJob`, `scheduleCron`, and `registerWorker`, supporting both `DATABASE_URL` and Cloud SQL credentials.
- `server/src/services/emailReminderService.ts` *(modified)*: Scheduled recurring reminder jobs through `pg-boss`.
- `server/src/server.ts` *(modified)*: Wired `startQueue()` on boot and `stopQueue()` on `SIGINT`/`SIGTERM`.

---

## Phase 1B — Focus State Machine API & Authenticated SSE Hub

### Per-User SSE Hub & Route
- `server/src/events/sseHub.ts` *(created)*: In-memory `Map<userId, Set<Response>>` with `subscribeUser`, `unsubscribeUser`, `broadcastToUser`, immediate `event: connected` handshake, 25-second `: ping` keepalive heartbeats, and cleanup on socket close.
- `server/src/routes/events.routes.ts` *(created)* & `server/src/app.ts` *(modified)*: Mounted `GET /api/events/stream` protected by standard Bearer JWT/Firebase auth middleware (rejecting query-string JWTs).

### Focus Endpoints (`server/src/{validators,repositories,services,controllers,routes}/focus.*`)
All legacy `/api/focus` endpoints remain backward-compatible. New endpoints:
- `GET /api/focus/active` — Returns the current `RUNNING`/`PAUSED` session with live server-computed `elapsedSec` and `remainingSec`, plus the linked task's latest `task_context_snapshot`.
- `POST /api/focus/sessions/start` — Starts a `RUNNING` session; enforces single active session per user (`409 Conflict` with `{ error, activeSession }`); broadcasts `focus.updated`.
- `POST /api/focus/sessions/:id/pause` — Atomically accumulates wall-clock elapsed seconds, transitions `RUNNING` → `PAUSED`, optionally persists an interruption and/or task context snapshot, and broadcasts `focus.updated`.
- `POST /api/focus/sessions/:id/resume` — Transitions `PAUSED` → `RUNNING`, resets `last_resumed_at`, closes any open interruption's `resumed_at`, and broadcasts `focus.updated`.
- `POST /api/focus/sessions/:id/complete` — Finalizes elapsed time, transitions `RUNNING`/`PAUSED` → `COMPLETED` (syncing legacy `status`/`actual_seconds` for dashboard compatibility), optionally saves a context snapshot, and broadcasts `focus.completed`.
- `POST /api/focus/sessions/:id/abandon` — Finalizes elapsed time, transitions `RUNNING`/`PAUSED` → `ABANDONED`, optionally saves an interruption and/or context snapshot, and broadcasts `focus.abandoned`.
- `GET /api/focus/tasks/:taskId/latest-context` — Returns the most recent saved context breadcrumb for an owned task.

### Backend Tests
- `server/src/tests/focusStateMachine.vitest.test.ts` *(created)*: Integration & unit tests covering full lifecycle (`start → pause → resume → complete`), `409 Conflict` enforcement, abandon + latest-context retrieval, invalid state transitions, and Bearer-only SSE streaming.

---

## Phase 1C — Frontend Live Sync, Interruption Logger & Context Recovery UX

- `client/src/lib/sseClient.ts` *(created)*: Native `fetch` + `ReadableStream` + `AbortController` SSE client sending `Authorization: Bearer <token>`, chunk-boundary-safe `parseSseBuffer`, and exponential backoff (`1s → 2s → 4s → max 15s`).
- `client/src/features/focus/services/focusService.ts` *(modified)*: Typed wrappers for all Phase 1B endpoints plus `toApiFocusMode` and `extractActiveSessionConflict`.
- `client/src/features/focus/components/PauseContextModal.tsx` *(created)*: Compact modal triggered on **Pause** or **End early** with optional interruption chips (`Meeting`, `Chat Ping`, `Blocker`, `Context Switch`, `Fatigue`, `Other`), short note, and linked-task breadcrumb inputs (`Where I stopped`, `Exact next micro-step`, optional `Reference URL`). Keyboard-first: `Enter` / `Cmd+Enter` submits; `Esc` or **Skip & Pause** submits immediately without optional fields.
- `client/src/features/focus/components/ResumeContextBanner.tsx` *(created)*: Subtle recovery card rendered above the focus timer displaying the linked task's last stopped point, next micro-step, saved timestamp, and validated `http(s)` reference link.
- `client/src/pages/FocusPage.tsx` *(modified)*: Hydrates authoritative state via `getActiveSession()`, subscribes to `/api/events/stream`, displays a `Live Sync` / `Reconnecting` status indicator, keeps `localStorage` as an optimistic paint cache only, handles `409 Conflict` by syncing to `activeSession`, and fetches task context snapshots on task switch.
- `client/src/lib/sseClient.vitest.test.ts` *(created)*: Vitest unit tests verifying chunk-split SSE frame parsing, backoff caps, Bearer header auth (without query tokens), and clean abort teardown.

---

## Verification Summary

- **Build & Lint**: `npm run build` (`client` + `server`) and `npm run lint --workspace=client` pass with zero errors or warnings.
- **Automated Tests**:
  - `npx vitest run`: 6 test files, 28/28 tests passing (including `focusStateMachine.vitest.test.ts` and `sseClient.vitest.test.ts`).
  - `npm test`: 33/33 `tsx --test` tests passing (0 failures).
- **Browser Verification (`/focus`)**: Verified `Live Sync` SSE connection, session start, `PauseContextModal` interruption + breadcrumb persistence, `ResumeContextBanner` rendering, full page reload hydration from `/api/focus/active`, live cross-tab `focus.updated` resume sync via SSE, and `Esc` keyboard-first skip & abandon with 0 console errors.
