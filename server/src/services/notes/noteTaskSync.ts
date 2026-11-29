import { and, eq, inArray } from "drizzle-orm";
import { db } from "../../../../src/db/index.js";
import { tasks } from "../../../../src/db/schema.js";
import {
  findNoteByIdAndUser,
  updateNoteByIdAndUser,
} from "../../repositories/note.repository.js";
import { updateTaskByIdAndUser } from "../../repositories/task.repository.js";
import { emitDomainEvent } from "../../events/domainBus.js";
import { enqueueJob, QUEUE_NAMES } from "../../workers/queue.js";

const ANY_TASK_MARKER_RE = /<!--\s*ff:task:([a-zA-Z0-9_-]+)\s*-->/;
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CHECKBOX_LINE_RE = /^(\s*)(?:[-*+]\s*)?\[([ xX])\]\s+(.*)$/;
const PREFIX_LINE_RE =
  /^(\s*)(?:[-*+]\s*)?(?:TODO|ACTION|TASK|FOLLOW[\s-]?UP)\s*:\s*(.+)$/i;

export interface SyncedNoteCheckbox {
  taskId: string;
  isCompleted: boolean;
  title: string;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function detectEol(content: string): string {
  return content.includes("\r\n") ? "\r\n" : "\n";
}

function normalizeTitleForMatch(text: string): string {
  return text.replace(ANY_TASK_MARKER_RE, "").trim().replace(/\s+/g, " ").slice(0, 120).toLowerCase();
}

/**
 * Pure helper: strips lines that already contain a `<!-- ff:task:... -->` marker
 * so re-running extraction on a note does not duplicate already-linked tasks.
 */
export function stripAlreadySyncedLines(content: string): string {
  const eol = detectEol(content);
  return content
    .split(/\r?\n/)
    .filter((line) => !ANY_TASK_MARKER_RE.test(line))
    .join(eol);
}

/**
 * Pure helper: finds the 0-based line index in a note matching an extracted action title
 * (skipping lines already marked with `<!-- ff:task:... -->` or already consumed).
 */
export function findMatchingActionLineIndex(
  content: string,
  title: string,
  usedLineIndices: Set<number>,
): number {
  const target = normalizeTitleForMatch(title);
  if (!target) return -1;

  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    if (usedLineIndices.has(i)) continue;
    const line = lines[i] ?? "";
    if (ANY_TASK_MARKER_RE.test(line)) continue;

    const checkboxMatch = line.match(CHECKBOX_LINE_RE);
    const prefixMatch = line.match(PREFIX_LINE_RE);
    const candidateText = checkboxMatch?.[3] ?? prefixMatch?.[2];
    if (!candidateText) continue;

    if (normalizeTitleForMatch(candidateText) === target) {
      return i;
    }
  }
  return -1;
}

/**
 * Pure helper: converts a `TODO:` / `ACTION:` or `- [ ]` line at `lineIndex` into
 * `- [ ] <title> <!-- ff:task:<taskId> -->` (preserving `[x]` if already checked)
 * without duplicating an existing `<!-- ff:task:... -->` marker.
 */
export function injectTaskMarkerIntoLine(
  content: string,
  lineIndex: number,
  taskId: string,
): string {
  const eol = detectEol(content);
  const lines = content.split(/\r?\n/);
  if (lineIndex < 0 || lineIndex >= lines.length) {
    return content;
  }

  const line = lines[lineIndex] ?? "";
  if (ANY_TASK_MARKER_RE.test(line)) {
    return content;
  }

  const marker = `<!-- ff:task:${taskId} -->`;
  const checkboxMatch = line.match(CHECKBOX_LINE_RE);
  if (checkboxMatch) {
    const indent = checkboxMatch[1] ?? "";
    const stateChar = checkboxMatch[2]?.toLowerCase() === "x" ? "x" : " ";
    const body = (checkboxMatch[3] ?? "").trim();
    lines[lineIndex] = `${indent}- [${stateChar}] ${body} ${marker}`;
    return lines.join(eol);
  }

  const prefixMatch = line.match(PREFIX_LINE_RE);
  if (prefixMatch) {
    const indent = prefixMatch[1] ?? "";
    const body = (prefixMatch[2] ?? "").trim();
    lines[lineIndex] = `${indent}- [ ] ${body} ${marker}`;
    return lines.join(eol);
  }

  const leadingIndentMatch = line.match(/^(\s*)(.*)$/);
  const indent = leadingIndentMatch?.[1] ?? "";
  const body = (leadingIndentMatch?.[2] ?? "").trim();
  if (!body) {
    return content;
  }
  lines[lineIndex] = `${indent}- [ ] ${body} ${marker}`;
  return lines.join(eol);
}

/**
 * Pure helper: finds the line containing `<!-- ff:task:<taskId> -->` and flips
 * `- [ ]` <-> `- [x]` deterministically.
 */
export function syncTaskStatusToNoteContent(
  content: string,
  taskId: string,
  isCompleted: boolean,
): { updatedContent: string; changed: boolean } {
  const eol = detectEol(content);
  const lines = content.split(/\r?\n/);
  const markerRe = new RegExp(
    `<!--\\s*ff:task:${escapeRegExp(taskId)}\\s*-->`,
  );
  const targetMark = isCompleted ? "x" : " ";

  let changed = false;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    if (!markerRe.test(line)) continue;

    const checkboxMatch = line.match(CHECKBOX_LINE_RE);
    if (checkboxMatch) {
      const indent = checkboxMatch[1] ?? "";
      const currentMark = checkboxMatch[2]?.toLowerCase() === "x" ? "x" : " ";
      const rest = checkboxMatch[3] ?? "";
      if (currentMark !== targetMark) {
        lines[i] = `${indent}- [${targetMark}] ${rest}`;
        changed = true;
      }
    } else {
      const leadingIndentMatch = line.match(/^(\s*)(.*)$/);
      const indent = leadingIndentMatch?.[1] ?? "";
      const body = (leadingIndentMatch?.[2] ?? "").trim();
      lines[i] = `${indent}- [${targetMark}] ${body}`;
      changed = true;
    }
  }

  return {
    updatedContent: changed ? lines.join(eol) : content,
    changed,
  };
}

/**
 * Pure helper: extracts every line containing a `<!-- ff:task:<taskId> -->` marker
 * and its current `- [ ]` / `- [x]` checkbox state.
 */
export function parseSyncedCheckboxesFromNote(
  content: string,
): SyncedNoteCheckbox[] {
  const results: SyncedNoteCheckbox[] = [];
  const seen = new Set<string>();
  const lines = content.split(/\r?\n/);

  for (const line of lines) {
    const markerMatch = line.match(ANY_TASK_MARKER_RE);
    if (!markerMatch?.[1]) continue;

    const checkboxMatch = line.match(CHECKBOX_LINE_RE);
    if (!checkboxMatch) continue;

    const taskId = markerMatch[1];
    if (seen.has(taskId)) continue;
    seen.add(taskId);

    const isCompleted = checkboxMatch[2]?.toLowerCase() === "x";
    const title = (checkboxMatch[3] ?? "")
      .replace(ANY_TASK_MARKER_RE, "")
      .trim();

    results.push({ taskId, isCompleted, title });
  }

  return results;
}

/**
 * DB Sync Hook (Task -> Note): when a task linked via `sourceNoteId` changes
 * completion status, flip its corresponding Markdown checkbox in the source note.
 * Writes via repository directly so it never re-enters Note -> Task sync.
 */
export async function syncTaskCompletionToSourceNote(
  userId: string,
  sourceNoteId: string,
  taskId: string,
  isCompleted: boolean,
): Promise<boolean> {
  const note = await findNoteByIdAndUser(sourceNoteId, userId);
  if (!note) return false;

  const { updatedContent, changed } = syncTaskStatusToNoteContent(
    note.content,
    taskId,
    isCompleted,
  );
  if (!changed) return false;

  await updateNoteByIdAndUser(sourceNoteId, userId, {
    content: updatedContent,
  });
  return true;
}

/**
 * DB Sync Hook (Note -> Task): when a note's Markdown content is updated,
 * sync `- [ ]` / `- [x]` changes on marked lines to owned linked tasks whose
 * completion status differs. Updates tasks via repository directly (`skipNoteSync`
 * by construction) so updates never loop.
 */
export async function syncNoteCheckboxesToLinkedTasks(
  userId: string,
  noteContent: string,
): Promise<number> {
  const parsed = parseSyncedCheckboxesFromNote(noteContent).filter((item) =>
    UUID_RE.test(item.taskId),
  );
  if (parsed.length === 0) return 0;

  const taskIds = parsed.map((p) => p.taskId);
  const ownedTasks = await db
    .select({
      id: tasks.id,
      status: tasks.status,
      estimatedPomodoros: tasks.estimatedPomodoros,
    })
    .from(tasks)
    .where(and(eq(tasks.userId, userId), inArray(tasks.id, taskIds)));

  const taskMap = new Map(ownedTasks.map((row) => [row.id, row]));
  let syncedCount = 0;

  for (const item of parsed) {
    const existing = taskMap.get(item.taskId);
    if (!existing) continue;

    const currentlyCompleted = existing.status === "COMPLETED";
    if (currentlyCompleted === item.isCompleted) continue;

    const updated = await updateTaskByIdAndUser(existing.id, userId, {
      status: item.isCompleted ? "COMPLETED" : "TODO",
      completedAt: item.isCompleted ? new Date() : null,
    });
    if (!updated) continue;

    syncedCount += 1;

    if (item.isCompleted) {
      void emitDomainEvent({
        userId,
        type: "task.completed",
        payload: {
          taskId: updated.id,
          taskTitle: updated.title,
          categoryId: updated.categoryId,
          priority: updated.priority,
          tagIds: updated.tags.map((t) => t.id),
          estimatedPomodoros: updated.estimatedPomodoros,
        },
      }).catch(() => undefined);

      if (
        updated.estimatedPomodoros != null &&
        updated.estimatedPomodoros > 0
      ) {
        void enqueueJob(
          QUEUE_NAMES.CALIBRATION_RECOMPUTE,
          { userId },
          { singletonKey: `cal:${userId}` },
        ).catch(() => undefined);
      }
    }
  }

  return syncedCount;
}
