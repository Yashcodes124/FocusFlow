import crypto from "node:crypto";
import { emitDomainEvent } from "../events/domainBus.js";
import { Errors } from "../lib/errors.js";
import { enqueueJob, QUEUE_NAMES } from "../workers/queue.js";
import {
  countAttachmentsByTask,
  createPendingObjectAttachment,
  createTask,
  createTaskAttachment,
  createTasksBulkInTransaction,
  deleteTaskAttachmentByIdAndUser,
  deleteTaskByIdAndUser,
  findTaskAttachmentByIdAndUser,
  findTaskByIdAndUser,
  listTasksByUser,
  markTaskAttachmentReady,
  updateTaskByIdAndUser,
  type HydratedTask,
  type TaskAttachmentMeta,
  type TaskPriority,
  type TaskStatus,
} from "../repositories/task.repository.js";
import {
  findCategoryByIdAndUser,
  findTagsByIdsAndUser,
  listCategoriesByUser,
} from "../repositories/taxonomy.repository.js";
import { getObjectStorageAdapter } from "./storage/objectStorage.js";
import { syncTaskCompletionToSourceNote } from "./notes/noteTaskSync.js";
import {
  ALLOWED_ATTACHMENT_MIME_TYPES,
  ALLOWED_OBJECT_ATTACHMENT_MIME_TYPES,
  decodeAndValidateBase64,
  hasBlockedAttachmentExtension,
  MAX_ATTACHMENTS_PER_TASK,
  MAX_OBJECT_ATTACHMENT_BYTES,
  MAX_OBJECT_ATTACHMENTS_PER_TASK,
  normalizeAttachmentMimeType,
  sanitizeAttachmentFileName,
  type ConfirmAttachmentInput,
  type CreateAttachmentInput,
  type PresignAttachmentInput,
} from "../validators/attachment.validator.js";
import type {
  CreateTaskInput,
  ListTasksQuery,
  UpdateTaskInput,
} from "../validators/task.validator.js";

const STATUS_MAP: Record<string, TaskStatus> = {
  TODO: "TODO",
  IN_PROGRESS: "IN_PROGRESS",
  COMPLETED: "COMPLETED",
  Todo: "TODO",
  "In Progress": "IN_PROGRESS",
  Completed: "COMPLETED",
};

const PRIORITY_MAP: Record<string, TaskPriority> = {
  LOW: "LOW",
  MEDIUM: "MEDIUM",
  HIGH: "HIGH",
  Low: "LOW",
  Medium: "MEDIUM",
  High: "HIGH",
  low: "LOW",
  medium: "MEDIUM",
  high: "HIGH",
};

function normalizeDateInput(
  value: string | Date | null | undefined,
): Date | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (value instanceof Date) return value;
  // Date-only string YYYY-MM-DD -> noon UTC to avoid off-by-one timezone shifts
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return new Date(`${value}T12:00:00.000Z`);
  }
  return new Date(value);
}

function getDayBoundsUtc(reference = new Date()): {
  startOfToday: Date;
  endOfToday: Date;
} {
  const startOfToday = new Date(reference);
  startOfToday.setUTCHours(0, 0, 0, 0);
  const endOfToday = new Date(reference);
  endOfToday.setUTCHours(23, 59, 59, 999);
  return { startOfToday, endOfToday };
}

async function validateOwnershipForRelations(
  userId: string,
  categoryId?: string | null,
  tagIds?: string[],
): Promise<void> {
  if (categoryId) {
    const category = await findCategoryByIdAndUser(categoryId, userId);
    if (!category) {
      throw Errors.badRequest("Selected category was not found");
    }
  }

  if (tagIds && tagIds.length > 0) {
    const uniqueIds = Array.from(new Set(tagIds));
    const ownedTags = await findTagsByIdsAndUser(uniqueIds, userId);
    if (ownedTags.length !== uniqueIds.length) {
      throw Errors.badRequest("One or more selected tags were not found");
    }
  }
}

export type CreateTaskServiceInput = CreateTaskInput & {
  sourceNoteId?: string | null;
  externalSource?: string | null;
  externalId?: string | null;
  externalUrl?: string | null;
};

export const createTaskService = async (
  data: CreateTaskServiceInput,
  userId: string,
): Promise<HydratedTask> => {
  await validateOwnershipForRelations(userId, data.categoryId, data.tagIds);

  const normalizedStatus = STATUS_MAP[data.status ?? "TODO"] ?? "TODO";
  const normalizedPriority = PRIORITY_MAP[data.priority ?? "MEDIUM"] ?? "MEDIUM";
  const normalizedReminderAt =
    normalizeDateInput(data.reminderAt ?? data.reminderTime) ?? null;

  const created = await createTask({
    userId,
    title: data.title,
    description: data.description ?? null,
    status: normalizedStatus,
    priority: normalizedPriority,
    color: data.color ?? "#0F766E",
    categoryId: data.categoryId ?? null,
    dueDate: normalizeDateInput(data.dueDate) ?? null,
    reminderTime: normalizedReminderAt,
    reminderAt: normalizedReminderAt,
    reminderSentAt: null,
    emailReminderOptIn: data.emailReminderOptIn ?? false,
    calendarReminderOptIn: data.calendarReminderOptIn ?? false,
    pitfallsToAvoid: data.pitfallsToAvoid ?? [],
    completedAt: normalizedStatus === "COMPLETED" ? new Date() : null,
    estimatedMinutes: data.estimatedMinutes ?? null,
    estimatedPomodoros: data.estimatedPomodoros ?? null,
    isImportant: data.isImportant ?? false,
    sourceNoteId: data.sourceNoteId ?? null,
    externalSource: data.externalSource ?? null,
    externalId: data.externalId ?? null,
    externalUrl: data.externalUrl ?? null,
    tagIds: data.tagIds ?? [],
  });

  if (created.status === "COMPLETED") {
    emitTaskCompletedEvent(userId, created);
    if (created.estimatedPomodoros != null && created.estimatedPomodoros > 0) {
      enqueueCalibrationRecompute(userId);
    }
  }

  return created;
};

function emitTaskCompletedEvent(userId: string, task: HydratedTask): void {
  void emitDomainEvent({
    userId,
    type: "task.completed",
    payload: {
      taskId: task.id,
      taskTitle: task.title,
      categoryId: task.categoryId,
      priority: task.priority,
      tagIds: task.tags.map((t) => t.id),
      estimatedPomodoros: task.estimatedPomodoros,
    },
  }).catch((error) => {
    console.error(
      "[FocusFlow DomainBus] Failed to emit task.completed:",
      error instanceof Error ? error.message : error,
    );
  });
}

function enqueueCalibrationRecompute(userId: string): void {
  void enqueueJob(
    QUEUE_NAMES.CALIBRATION_RECOMPUTE,
    { userId },
    { singletonKey: `cal:${userId}` },
  ).catch((error) => {
    console.error(
      "[FocusFlow Queue] Failed to enqueue calibration recompute:",
      error instanceof Error ? error.message : error,
    );
  });
}

export const createTasksBulkService = async (
  items: CreateTaskInput[],
  userId: string,
): Promise<HydratedTask[]> => {
  const uniqueCategoryIds = Array.from(
    new Set(
      items
        .map((item) => item.categoryId)
        .filter((id): id is string => Boolean(id)),
    ),
  );
  if (uniqueCategoryIds.length > 0) {
    const ownedCategories = await listCategoriesByUser(userId);
    const ownedCategoryIdSet = new Set(ownedCategories.map((c) => c.id));
    const missingCategory = uniqueCategoryIds.find(
      (id) => !ownedCategoryIdSet.has(id),
    );
    if (missingCategory) {
      throw Errors.badRequest("One or more selected categories were not found");
    }
  }

  const uniqueTagIds = Array.from(
    new Set(items.flatMap((item) => item.tagIds ?? [])),
  );
  if (uniqueTagIds.length > 0) {
    const ownedTags = await findTagsByIdsAndUser(uniqueTagIds, userId);
    if (ownedTags.length !== uniqueTagIds.length) {
      throw Errors.badRequest("One or more selected tags were not found");
    }
  }

  const repoPayloads = items.map((data) => {
    const normalizedStatus = STATUS_MAP[data.status ?? "TODO"] ?? "TODO";
    const normalizedPriority =
      PRIORITY_MAP[data.priority ?? "MEDIUM"] ?? "MEDIUM";
    const normalizedReminderAt =
      normalizeDateInput(data.reminderAt ?? data.reminderTime) ?? null;

    return {
      userId,
      title: data.title,
      description: data.description ?? null,
      status: normalizedStatus,
      priority: normalizedPriority,
      color: data.color ?? "#0F766E",
      categoryId: data.categoryId ?? null,
      dueDate: normalizeDateInput(data.dueDate) ?? null,
      reminderTime: normalizedReminderAt,
      reminderAt: normalizedReminderAt,
      reminderSentAt: null,
      emailReminderOptIn: data.emailReminderOptIn ?? false,
      calendarReminderOptIn: data.calendarReminderOptIn ?? false,
      pitfallsToAvoid: data.pitfallsToAvoid ?? [],
      completedAt: normalizedStatus === "COMPLETED" ? new Date() : null,
      estimatedMinutes: data.estimatedMinutes ?? null,
      estimatedPomodoros: data.estimatedPomodoros ?? null,
      isImportant: data.isImportant ?? false,
      tagIds: data.tagIds ?? [],
    };
  });

  return createTasksBulkInTransaction(repoPayloads);
};

export const listTasksService = async (
  userId: string,
  query: ListTasksQuery,
) => {
  const { startOfToday, endOfToday } = getDayBoundsUtc();
  const { items, total } = await listTasksByUser({
    userId,
    status: query.status,
    priority: query.priority,
    categoryId: query.categoryId,
    tagId: query.tagId,
    dueFilter: query.dueFilter,
    search: query.search,
    sortBy: query.sortBy,
    sortOrder: query.sortOrder,
    page: query.page,
    limit: query.limit,
    startOfToday,
    endOfToday,
  });

  return {
    items,
    pagination: {
      page: query.page,
      limit: query.limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / query.limit)),
    },
  };
};

export const getTaskByIdService = async (
  taskId: string,
  userId: string,
): Promise<HydratedTask> => {
  const task = await findTaskByIdAndUser(taskId, userId);
  if (!task) {
    throw Errors.notFound("Task not found");
  }
  return task;
};

export const updateTaskService = async (
  taskId: string,
  userId: string,
  data: UpdateTaskInput,
  options?: { skipNoteSync?: boolean },
): Promise<HydratedTask> => {
  const existing = await findTaskByIdAndUser(taskId, userId);
  if (!existing) {
    throw Errors.notFound("Task not found");
  }

  await validateOwnershipForRelations(userId, data.categoryId, data.tagIds);

  const nextStatus =
    data.status !== undefined ? STATUS_MAP[data.status] : undefined;
  const nextPriority =
    data.priority !== undefined ? PRIORITY_MAP[data.priority] : undefined;

  let completedAt: Date | null | undefined = undefined;
  if (nextStatus === "COMPLETED" && existing.status !== "COMPLETED") {
    completedAt = new Date();
  } else if (nextStatus && nextStatus !== "COMPLETED") {
    completedAt = null;
  }

  const hasReminderUpdate =
    data.reminderAt !== undefined || data.reminderTime !== undefined;
  const nextReminderAt = hasReminderUpdate
    ? normalizeDateInput(
        data.reminderAt !== undefined ? data.reminderAt : data.reminderTime,
      )
    : undefined;

  const updated = await updateTaskByIdAndUser(taskId, userId, {
    ...(data.title !== undefined ? { title: data.title } : {}),
    ...(data.description !== undefined
      ? { description: data.description }
      : {}),
    ...(nextStatus !== undefined ? { status: nextStatus } : {}),
    ...(nextPriority !== undefined ? { priority: nextPriority } : {}),
    ...(data.color !== undefined ? { color: data.color } : {}),
    ...(data.categoryId !== undefined ? { categoryId: data.categoryId } : {}),
    ...(data.dueDate !== undefined
      ? { dueDate: normalizeDateInput(data.dueDate) }
      : {}),
    ...(hasReminderUpdate
      ? {
          reminderTime: nextReminderAt,
          reminderAt: nextReminderAt,
          reminderSentAt: null,
        }
      : {}),
    ...(data.emailReminderOptIn !== undefined
      ? { emailReminderOptIn: data.emailReminderOptIn }
      : {}),
    ...(data.calendarReminderOptIn !== undefined
      ? { calendarReminderOptIn: data.calendarReminderOptIn }
      : {}),
    ...(data.pitfallsToAvoid !== undefined
      ? { pitfallsToAvoid: data.pitfallsToAvoid }
      : {}),
    ...(completedAt !== undefined ? { completedAt } : {}),
    ...(data.estimatedMinutes !== undefined
      ? { estimatedMinutes: data.estimatedMinutes }
      : {}),
    ...(data.estimatedPomodoros !== undefined
      ? { estimatedPomodoros: data.estimatedPomodoros }
      : {}),
    ...(data.isImportant !== undefined
      ? { isImportant: data.isImportant }
      : {}),
    ...(data.tagIds !== undefined ? { tagIds: data.tagIds } : {}),
  });

  if (!updated) {
    throw Errors.notFound("Task not found");
  }

  if (existing.status !== "COMPLETED" && updated.status === "COMPLETED") {
    emitTaskCompletedEvent(userId, updated);
    if (updated.estimatedPomodoros != null && updated.estimatedPomodoros > 0) {
      enqueueCalibrationRecompute(userId);
    }
  }

  if (
    !options?.skipNoteSync &&
    updated.sourceNoteId &&
    (existing.status === "COMPLETED") !== (updated.status === "COMPLETED")
  ) {
    await syncTaskCompletionToSourceNote(
      userId,
      updated.sourceNoteId,
      updated.id,
      updated.status === "COMPLETED",
    );
  }

  return updated;
};

export const toggleTaskCompleteService = async (
  taskId: string,
  userId: string,
  options?: { skipNoteSync?: boolean },
): Promise<HydratedTask> => {
  const existing = await findTaskByIdAndUser(taskId, userId);
  if (!existing) {
    throw Errors.notFound("Task not found");
  }

  const isCurrentlyCompleted = existing.status === "COMPLETED";
  const updated = await updateTaskByIdAndUser(taskId, userId, {
    status: isCurrentlyCompleted ? "TODO" : "COMPLETED",
    completedAt: isCurrentlyCompleted ? null : new Date(),
  });

  if (!updated) {
    throw Errors.notFound("Task not found");
  }

  if (!isCurrentlyCompleted) {
    emitTaskCompletedEvent(userId, updated);
    if (updated.estimatedPomodoros != null && updated.estimatedPomodoros > 0) {
      enqueueCalibrationRecompute(userId);
    }
  }

  if (!options?.skipNoteSync && updated.sourceNoteId) {
    await syncTaskCompletionToSourceNote(
      userId,
      updated.sourceNoteId,
      updated.id,
      updated.status === "COMPLETED",
    );
  }

  return updated;
};

export const deleteTaskService = async (
  taskId: string,
  userId: string,
): Promise<void> => {
  const deleted = await deleteTaskByIdAndUser(taskId, userId);
  if (!deleted) {
    throw Errors.notFound("Task not found");
  }
};

export const addTaskAttachmentService = async (
  taskId: string,
  userId: string,
  input: CreateAttachmentInput,
): Promise<TaskAttachmentMeta> => {
  const existingTask = await findTaskByIdAndUser(taskId, userId);
  if (!existingTask) {
    throw Errors.notFound("Task not found");
  }

  const currentCount = await countAttachmentsByTask(taskId, userId);
  if (currentCount >= MAX_ATTACHMENTS_PER_TASK) {
    throw Errors.badRequest(
      `Tasks support up to ${MAX_ATTACHMENTS_PER_TASK} quick attachments`,
    );
  }

  const fileName = sanitizeAttachmentFileName(input.fileName);
  const mimeType = normalizeAttachmentMimeType(input.mimeType, fileName);
  if (!ALLOWED_ATTACHMENT_MIME_TYPES.has(mimeType)) {
    throw Errors.badRequest(
      "Unsupported file type. Allowed: PNG, JPEG, WebP, GIF, PDF, TXT, Markdown, CSV, or JSON.",
    );
  }

  const { normalizedBase64, sizeBytes } = decodeAndValidateBase64(
    input.dataBase64,
  );

  return createTaskAttachment({
    taskId,
    userId,
    fileName,
    mimeType,
    sizeBytes,
    dataBase64: normalizedBase64,
  });
};

export const presignTaskAttachmentService = async (
  taskId: string,
  userId: string,
  input: PresignAttachmentInput,
): Promise<{
  attachmentId: string;
  uploadUrl: string;
  method: "PUT";
  headers: Record<string, string>;
  expiresAt: string;
}> => {
  const existingTask = await findTaskByIdAndUser(taskId, userId);
  if (!existingTask) {
    throw Errors.notFound("Task not found");
  }

  const currentCount = await countAttachmentsByTask(taskId, userId);
  if (currentCount >= MAX_OBJECT_ATTACHMENTS_PER_TASK) {
    throw Errors.badRequest(
      `Tasks support up to ${MAX_OBJECT_ATTACHMENTS_PER_TASK} attachments`,
    );
  }

  if (input.sizeBytes > MAX_OBJECT_ATTACHMENT_BYTES) {
    throw Errors.badRequest("Attachment exceeds the 15 MB size limit");
  }

  const fileName = sanitizeAttachmentFileName(input.fileName);
  if (hasBlockedAttachmentExtension(fileName)) {
    throw Errors.badRequest(
      "File extension is not permitted for security reasons",
    );
  }

  const mimeType = normalizeAttachmentMimeType(input.mimeType, fileName);
  if (!ALLOWED_OBJECT_ATTACHMENT_MIME_TYPES.has(mimeType)) {
    throw Errors.badRequest(
      "Unsupported file type. Allowed: PDF, PNG, JPEG, WebP, GIF, TXT, Markdown, CSV, JSON, DOCX, XLSX, or ZIP.",
    );
  }

  const adapter = getObjectStorageAdapter();
  const safeKeyName = fileName.replace(/[^A-Za-z0-9._-]/g, "_");
  const objectKey = `users/${userId}/tasks/${taskId}/${crypto.randomUUID()}-${safeKeyName}`;

  const presigned = await adapter.createPresignedUploadUrl({
    objectKey,
    mimeType,
    sizeBytes: input.sizeBytes,
    expiresInSec: 300,
  });

  const pending = await createPendingObjectAttachment({
    taskId,
    userId,
    fileName,
    mimeType,
    sizeBytes: input.sizeBytes,
    storageProvider: adapter.providerName,
    objectKey,
  });

  return {
    attachmentId: pending.id,
    uploadUrl: presigned.uploadUrl,
    method: presigned.method,
    headers: presigned.headers,
    expiresAt: presigned.expiresAt,
  };
};

export const confirmTaskAttachmentService = async (
  taskId: string,
  attachmentId: string,
  userId: string,
  input: ConfirmAttachmentInput = {},
): Promise<TaskAttachmentMeta> => {
  const record = await findTaskAttachmentByIdAndUser(
    taskId,
    attachmentId,
    userId,
  );
  if (!record) {
    throw Errors.notFound("Attachment not found");
  }

  if (record.storageProvider === "postgres") {
    return {
      id: record.id,
      fileName: record.fileName,
      mimeType: record.mimeType,
      sizeBytes: record.sizeBytes,
      storageProvider: record.storageProvider,
      uploadStatus: record.uploadStatus,
      sha256: record.sha256,
      createdAt: record.createdAt,
    };
  }

  if (!record.objectKey) {
    throw Errors.badRequest("Attachment is missing object storage reference");
  }

  const adapter = getObjectStorageAdapter();
  const existsResult = await adapter.objectExists(record.objectKey);
  if (!existsResult.exists) {
    throw Errors.badRequest(
      "Uploaded file not found in object storage; upload before confirming",
    );
  }

  if (
    existsResult.sizeBytes !== undefined &&
    existsResult.sizeBytes > MAX_OBJECT_ATTACHMENT_BYTES
  ) {
    await adapter.deleteObject(record.objectKey).catch(() => undefined);
    await deleteTaskAttachmentByIdAndUser(taskId, attachmentId, userId);
    throw Errors.badRequest("Uploaded file exceeds the 15 MB size limit");
  }

  const ready = await markTaskAttachmentReady(taskId, attachmentId, userId, {
    sizeBytes: existsResult.sizeBytes ?? record.sizeBytes,
    sha256: input.sha256 ?? record.sha256 ?? null,
  });
  if (!ready) {
    throw Errors.notFound("Attachment not found");
  }
  return ready;
};

export type DownloadTaskAttachmentResult =
  | {
      mode: "buffer";
      fileName: string;
      mimeType: string;
      buffer: Buffer;
    }
  | {
      mode: "presigned";
      fileName: string;
      mimeType: string;
      downloadUrl: string;
      expiresAt: string;
    };

export const downloadTaskAttachmentService = async (
  taskId: string,
  attachmentId: string,
  userId: string,
): Promise<DownloadTaskAttachmentResult> => {
  const record = await findTaskAttachmentByIdAndUser(
    taskId,
    attachmentId,
    userId,
  );
  if (!record) {
    throw Errors.notFound("Attachment not found");
  }

  const fileName = sanitizeAttachmentFileName(record.fileName);

  if (record.storageProvider === "postgres") {
    return {
      mode: "buffer",
      fileName,
      mimeType: record.mimeType,
      buffer: Buffer.from(record.dataBase64 ?? "", "base64"),
    };
  }

  if (record.uploadStatus !== "READY" || !record.objectKey) {
    throw Errors.badRequest("Attachment upload is not ready for download");
  }

  const adapter = getObjectStorageAdapter();
  const presigned = await adapter.createPresignedDownloadUrl({
    objectKey: record.objectKey,
    fileName,
    mimeType: record.mimeType,
    expiresInSec: 300,
  });

  return {
    mode: "presigned",
    fileName,
    mimeType: record.mimeType,
    downloadUrl: presigned.downloadUrl,
    expiresAt: presigned.expiresAt,
  };
};

export const deleteTaskAttachmentService = async (
  taskId: string,
  attachmentId: string,
  userId: string,
): Promise<void> => {
  const existing = await findTaskAttachmentByIdAndUser(
    taskId,
    attachmentId,
    userId,
  );
  if (!existing) {
    throw Errors.notFound("Attachment not found");
  }

  if (existing.objectKey && existing.storageProvider !== "postgres") {
    const adapter = getObjectStorageAdapter();
    await adapter.deleteObject(existing.objectKey);
  }

  const deleted = await deleteTaskAttachmentByIdAndUser(
    taskId,
    attachmentId,
    userId,
  );
  if (!deleted) {
    throw Errors.notFound("Attachment not found");
  }
};
