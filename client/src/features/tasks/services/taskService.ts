import { apiClient } from "../../../lib/api";
import type {
  AiDecomposeRequest,
  AiDecomposeResponse,
  AiUniversalBreakdownRequest,
  AiUniversalBreakdownResponse,
  Category,
  CreateTaskPayload,
  Tag,
  Task,
  TaskAttachment,
  TaskListFilters,
  UpdateTaskPayload,
} from "../types";

export interface PaginatedTasksResult {
  data: Task[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}

export const taskService = {
  async list(
    filters: TaskListFilters = {},
    signal?: AbortSignal,
  ): Promise<PaginatedTasksResult> {
    const params: Record<string, string | number> = {};
    if (filters.status) params.status = filters.status;
    if (filters.priority) params.priority = filters.priority;
    if (filters.categoryId) params.categoryId = filters.categoryId;
    if (filters.tagId) params.tagId = filters.tagId;
    if (filters.dueFilter && filters.dueFilter !== "all") {
      params.dueFilter = filters.dueFilter;
    }
    if (filters.search?.trim()) params.search = filters.search.trim();
    if (filters.sortBy) params.sortBy = filters.sortBy;
    if (filters.sortOrder) params.sortOrder = filters.sortOrder;
    if (filters.page) params.page = filters.page;
    if (filters.limit) params.limit = filters.limit;

    const res = await apiClient.get<{
      success: true;
      data: Task[];
      pagination: PaginatedTasksResult["pagination"];
    }>("/tasks", { params, signal });
    return { data: res.data.data, pagination: res.data.pagination };
  },

  async create(payload: CreateTaskPayload): Promise<Task> {
    const res = await apiClient.post<{ success: true; data: Task }>(
      "/tasks",
      payload,
    );
    return res.data.data;
  },

  async createBulk(tasks: CreateTaskPayload[]): Promise<Task[]> {
    const res = await apiClient.post<{ success: true; data: Task[] }>(
      "/tasks/bulk",
      { tasks },
    );
    return res.data.data;
  },

  async decomposeGoal(
    payload: AiDecomposeRequest,
  ): Promise<AiDecomposeResponse> {
    const res = await apiClient.post<{
      success: true;
      data: AiDecomposeResponse;
    }>("/ai/decompose-task", payload, { timeout: 45000 });
    return res.data.data;
  },

  async aiBreakdown(
    payload: AiUniversalBreakdownRequest,
  ): Promise<AiUniversalBreakdownResponse> {
    const res = await apiClient.post<{
      success: true;
      data: AiUniversalBreakdownResponse;
    }>("/ai/breakdown", payload, { timeout: 45000 });
    return res.data.data;
  },

  async downloadInviteIcs(taskId: string): Promise<Blob> {
    const res = await apiClient.get<Blob>(`/tasks/${taskId}/invite.ics`, {
      responseType: "blob",
    });
    return res.data;
  },

  async update(id: string, payload: UpdateTaskPayload): Promise<Task> {
    const res = await apiClient.patch<{ success: true; data: Task }>(
      `/tasks/${id}`,
      payload,
    );
    return res.data.data;
  },

  async toggleComplete(id: string): Promise<Task> {
    const res = await apiClient.patch<{ success: true; data: Task }>(
      `/tasks/${id}/toggle`,
    );
    return res.data.data;
  },

  async remove(id: string): Promise<void> {
    await apiClient.delete(`/tasks/${id}`);
  },

  async uploadAttachmentPresigned(
    taskId: string,
    file: File,
    onProgress?: (percent: number) => void,
  ): Promise<TaskAttachment> {
    const mimeType = file.type || "application/octet-stream";

    // 1. Request presigned upload URL
    const presignRes = await apiClient.post<{
      success: true;
      data: {
        attachmentId: string;
        uploadUrl: string;
        method: "PUT";
        headers: Record<string, string>;
        expiresAt: string;
      };
    }>(`/tasks/${taskId}/attachments/presign`, {
      fileName: file.name,
      mimeType,
      sizeBytes: file.size,
    });

    const { attachmentId, uploadUrl, headers } = presignRes.data.data;

    // 2. Upload file bytes directly via XHR PUT so we can report real progress
    const sha256 = await new Promise<string | undefined>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open("PUT", uploadUrl, true);

      for (const [key, value] of Object.entries(headers ?? {})) {
        xhr.setRequestHeader(key, value);
      }

      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable && event.total > 0) {
          const pct = Math.min(
            99,
            Math.max(1, Math.round((event.loaded / event.total) * 100)),
          );
          onProgress?.(pct);
        }
      };

      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) {
          onProgress?.(100);
          try {
            const parsed = JSON.parse(xhr.responseText) as {
              data?: { sha256?: string };
            };
            resolve(parsed?.data?.sha256);
          } catch {
            resolve(undefined);
          }
          return;
        }
        try {
          const errJson = JSON.parse(xhr.responseText) as { message?: string };
          reject(
            new Error(
              errJson.message ||
                `Storage upload failed with HTTP ${xhr.status}`,
            ),
          );
        } catch {
          reject(new Error(`Storage upload failed with HTTP ${xhr.status}`));
        }
      };

      xhr.onerror = () => {
        reject(new Error("Network error while uploading attachment to storage."));
      };

      xhr.onabort = () => {
        reject(new Error("Attachment upload was cancelled."));
      };

      xhr.send(file);
    });

    // 3. Confirm upload so attachment becomes READY
    const confirmRes = await apiClient.post<{
      success: true;
      data: TaskAttachment;
    }>(`/tasks/${taskId}/attachments/${attachmentId}/confirm`, {
      ...(sha256 ? { sha256 } : {}),
    });

    return confirmRes.data.data;
  },

  async downloadAttachment(
    taskId: string,
    attachmentId: string,
  ): Promise<{ kind: "url"; url: string } | { kind: "blob"; blob: Blob }> {
    const res = await apiClient.get<Blob>(
      `/tasks/${taskId}/attachments/${attachmentId}/download`,
      { responseType: "blob" },
    );

    const contentType = String(res.headers["content-type"] ?? "").toLowerCase();
    if (contentType.includes("application/json")) {
      const text = await res.data.text();
      const parsed = JSON.parse(text) as {
        downloadUrl?: string;
        data?: { downloadUrl?: string };
      };
      const downloadUrl = parsed.downloadUrl ?? parsed.data?.downloadUrl;
      if (downloadUrl) {
        return { kind: "url", url: downloadUrl };
      }
    }

    return { kind: "blob", blob: res.data };
  },

  async deleteAttachment(taskId: string, attachmentId: string): Promise<void> {
    await apiClient.delete(`/tasks/${taskId}/attachments/${attachmentId}`);
  },

  async listCategories(): Promise<Category[]> {
    const res = await apiClient.get<{ success: true; data: Category[] }>(
      "/categories",
    );
    return res.data.data;
  },

  async createCategory(name: string, color: string): Promise<Category> {
    const res = await apiClient.post<{ success: true; data: Category }>(
      "/categories",
      { name, color },
    );
    return res.data.data;
  },

  async deleteCategory(id: string): Promise<void> {
    await apiClient.delete(`/categories/${id}`);
  },

  async listTags(): Promise<Tag[]> {
    const res = await apiClient.get<{ success: true; data: Tag[] }>("/tags");
    return res.data.data;
  },

  async createTag(name: string, color: string): Promise<Tag> {
    const res = await apiClient.post<{ success: true; data: Tag }>("/tags", {
      name,
      color,
    });
    return res.data.data;
  },

  async deleteTag(id: string): Promise<void> {
    await apiClient.delete(`/tags/${id}`);
  },
};
