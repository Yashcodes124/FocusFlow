export const MAX_ATTACHMENTS_PER_TASK = 5;
export const MAX_ATTACHMENT_BYTES = 15 * 1024 * 1024; // 15 MB

export const ATTACHMENT_ACCEPT =
  ".png,.jpg,.jpeg,.webp,.gif,.pdf,.txt,.md,.markdown,.csv,.json,.docx,.xlsx,.zip";

const ALLOWED_MIME_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "application/pdf",
  "text/plain",
  "text/markdown",
  "text/csv",
  "application/json",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/zip",
  "application/x-zip-compressed",
]);

const ALLOWED_EXTENSIONS = [
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".gif",
  ".pdf",
  ".txt",
  ".md",
  ".markdown",
  ".csv",
  ".json",
  ".docx",
  ".xlsx",
  ".zip",
];

const BLOCKED_EXTENSIONS = [
  ".exe",
  ".sh",
  ".bat",
  ".cmd",
  ".msi",
  ".com",
  ".scr",
  ".html",
  ".htm",
  ".xhtml",
  ".svg",
  ".js",
  ".mjs",
  ".cjs",
];

const SUPPORTED_TYPES_LABEL =
  "PNG, JPG, WebP, GIF, PDF, TXT, MD, CSV, JSON, DOCX, XLSX, ZIP";

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) {
    return kb >= 100 ? `${Math.round(kb)} KB` : `${kb.toFixed(1)} KB`;
  }
  const mb = kb / 1024;
  return mb >= 10 ? `${mb.toFixed(1)} MB` : `${mb.toFixed(2)} MB`;
}

export function validateAttachmentFile(file: {
  name: string;
  type: string;
  size: number;
}): string | null {
  if (file.size <= 0) {
    return `"${file.name}" is empty and cannot be attached.`;
  }
  if (file.size > MAX_ATTACHMENT_BYTES) {
    return `"${file.name}" (${formatBytes(file.size)}) exceeds the 15 MB per-file limit.`;
  }

  const normalizedType = file.type.trim().toLowerCase().split(";")[0]?.trim() ?? "";
  const lowerName = file.name.trim().toLowerCase();

  if (BLOCKED_EXTENSIONS.some((ext) => lowerName.endsWith(ext))) {
    return `"${file.name}" is blocked for security reasons. Supported types: ${SUPPORTED_TYPES_LABEL}.`;
  }

  const hasAllowedExtension = ALLOWED_EXTENSIONS.some((ext) =>
    lowerName.endsWith(ext),
  );
  if (
    normalizedType &&
    normalizedType !== "application/octet-stream" &&
    !ALLOWED_MIME_TYPES.has(normalizedType)
  ) {
    return `"${file.name}" is not a supported file type (${SUPPORTED_TYPES_LABEL}).`;
  }
  if (!normalizedType || normalizedType === "application/octet-stream") {
    if (!hasAllowedExtension) {
      return `"${file.name}" is not a supported file type (${SUPPORTED_TYPES_LABEL}).`;
    }
  }

  return null;
}

export function triggerBlobDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function triggerUrlDownload(url: string, fileName: string): void {
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.rel = "noopener noreferrer";
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}
