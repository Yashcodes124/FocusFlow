import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { getJwtSecret } from "../../lib/env.js";

export type StorageProviderName = "r2" | "s3" | "local";

export interface PresignedUploadRequest {
  objectKey: string;
  mimeType: string;
  sizeBytes: number;
  expiresInSec?: number;
}

export interface PresignedUploadResult {
  uploadUrl: string;
  method: "PUT";
  headers: Record<string, string>;
  expiresAt: string;
}

export interface PresignedDownloadRequest {
  objectKey: string;
  fileName: string;
  mimeType: string;
  expiresInSec?: number;
}

export interface PresignedDownloadResult {
  downloadUrl: string;
  expiresAt: string;
}

export interface ObjectExistsResult {
  exists: boolean;
  sizeBytes?: number;
}

export interface ObjectStorageAdapter {
  readonly providerName: StorageProviderName;
  createPresignedUploadUrl(
    params: PresignedUploadRequest,
  ): Promise<PresignedUploadResult>;
  createPresignedDownloadUrl(
    params: PresignedDownloadRequest,
  ): Promise<PresignedDownloadResult>;
  deleteObject(objectKey: string): Promise<void>;
  objectExists(objectKey: string): Promise<ObjectExistsResult>;
}

export interface LocalSignedTokenPayload {
  op: "upload" | "download";
  objectKey: string;
  mimeType: string;
  sizeBytes?: number;
  fileName?: string;
  exp: number;
}

const DEFAULT_EXPIRES_IN_SEC = 300;

function getLocalSigningKey(): Buffer {
  return crypto
    .createHash("sha256")
    .update(`focusflow-local-storage:${getJwtSecret()}`)
    .digest();
}

export function getLocalStorageRootDir(): string {
  const configured = process.env.STORAGE_LOCAL_DIR?.trim() || "./.data/uploads";
  return path.resolve(configured);
}

/**
 * Resolves an objectKey safely inside the configured local storage root directory,
 * rejecting path traversal, leading slashes, or null bytes.
 */
export function resolveLocalObjectPath(objectKey: string): string {
  if (!objectKey || objectKey.includes("\0")) {
    throw new Error("Invalid object key");
  }
  const normalizedKey = objectKey.replace(/^\/+/, "");
  const segments = normalizedKey.split(/[\\/]+/);
  if (
    segments.length === 0 ||
    segments.some((seg) => !seg || seg === "." || seg === "..")
  ) {
    throw new Error("Unsafe object key path");
  }

  const baseDir = getLocalStorageRootDir();
  const resolvedPath = path.resolve(baseDir, ...segments);
  const boundary = baseDir.endsWith(path.sep) ? baseDir : `${baseDir}${path.sep}`;
  if (!resolvedPath.startsWith(boundary)) {
    throw new Error("Object key escapes local storage directory");
  }
  return resolvedPath;
}

export function signLocalStorageToken(payload: LocalSignedTokenPayload): string {
  const encodedPayload = Buffer.from(JSON.stringify(payload), "utf8").toString(
    "base64url",
  );
  const signature = crypto
    .createHmac("sha256", getLocalSigningKey())
    .update(encodedPayload)
    .digest("base64url");
  return `${encodedPayload}.${signature}`;
}

export function verifyLocalStorageToken(
  token: string,
  expectedOp: "upload" | "download",
  nowMs = Date.now(),
): LocalSignedTokenPayload | null {
  if (!token || typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [encodedPayload, providedSig] = parts;
  if (!encodedPayload || !providedSig) return null;

  const expectedSig = crypto
    .createHmac("sha256", getLocalSigningKey())
    .update(encodedPayload)
    .digest("base64url");

  const providedBuf = Buffer.from(providedSig, "utf8");
  const expectedBuf = Buffer.from(expectedSig, "utf8");
  if (
    providedBuf.length !== expectedBuf.length ||
    !crypto.timingSafeEqual(providedBuf, expectedBuf)
  ) {
    return null;
  }

  try {
    const parsed = JSON.parse(
      Buffer.from(encodedPayload, "base64url").toString("utf8"),
    ) as LocalSignedTokenPayload;
    if (
      !parsed ||
      parsed.op !== expectedOp ||
      typeof parsed.objectKey !== "string" ||
      typeof parsed.exp !== "number"
    ) {
      return null;
    }
    if (nowMs > parsed.exp * 1000) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export async function writeLocalObjectBuffer(
  objectKey: string,
  buffer: Buffer,
): Promise<{ sizeBytes: number; sha256: string }> {
  const targetPath = resolveLocalObjectPath(objectKey);
  await fsp.mkdir(path.dirname(targetPath), { recursive: true });
  await fsp.writeFile(targetPath, buffer);
  const sha256 = crypto.createHash("sha256").update(buffer).digest("hex");
  return { sizeBytes: buffer.length, sha256 };
}

export function createLocalObjectReadStream(objectKey: string): {
  stream: fs.ReadStream;
  filePath: string;
} {
  const filePath = resolveLocalObjectPath(objectKey);
  return {
    stream: fs.createReadStream(filePath),
    filePath,
  };
}

class LocalDiskStorageAdapter implements ObjectStorageAdapter {
  readonly providerName: StorageProviderName = "local";

  async createPresignedUploadUrl(
    params: PresignedUploadRequest,
  ): Promise<PresignedUploadResult> {
    resolveLocalObjectPath(params.objectKey);
    const expiresInSec = params.expiresInSec ?? DEFAULT_EXPIRES_IN_SEC;
    const exp = Math.floor(Date.now() / 1000) + expiresInSec;
    const token = signLocalStorageToken({
      op: "upload",
      objectKey: params.objectKey,
      mimeType: params.mimeType,
      sizeBytes: params.sizeBytes,
      exp,
    });

    return {
      uploadUrl: `/api/attachments/local-upload/${token}`,
      method: "PUT",
      headers: {
        "Content-Type": params.mimeType,
      },
      expiresAt: new Date(exp * 1000).toISOString(),
    };
  }

  async createPresignedDownloadUrl(
    params: PresignedDownloadRequest,
  ): Promise<PresignedDownloadResult> {
    resolveLocalObjectPath(params.objectKey);
    const expiresInSec = params.expiresInSec ?? DEFAULT_EXPIRES_IN_SEC;
    const exp = Math.floor(Date.now() / 1000) + expiresInSec;
    const token = signLocalStorageToken({
      op: "download",
      objectKey: params.objectKey,
      mimeType: params.mimeType,
      fileName: params.fileName,
      exp,
    });

    return {
      downloadUrl: `/api/attachments/local-download/${token}`,
      expiresAt: new Date(exp * 1000).toISOString(),
    };
  }

  async deleteObject(objectKey: string): Promise<void> {
    const targetPath = resolveLocalObjectPath(objectKey);
    try {
      await fsp.unlink(targetPath);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code;
      if (code !== "ENOENT") {
        throw error;
      }
    }
  }

  async objectExists(objectKey: string): Promise<ObjectExistsResult> {
    const targetPath = resolveLocalObjectPath(objectKey);
    try {
      const stat = await fsp.stat(targetPath);
      if (!stat.isFile()) {
        return { exists: false };
      }
      return { exists: true, sizeBytes: stat.size };
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code;
      if (code === "ENOENT") {
        return { exists: false };
      }
      throw error;
    }
  }
}

class S3ObjectStorageAdapter implements ObjectStorageAdapter {
  readonly providerName: StorageProviderName;
  private readonly bucket: string;
  private readonly client: S3Client;

  constructor(config: {
    providerName: "r2" | "s3";
    bucket: string;
    region: string;
    endpoint?: string;
    accessKeyId: string;
    secretAccessKey: string;
  }) {
    this.providerName = config.providerName;
    this.bucket = config.bucket;
    this.client = new S3Client({
      region: config.region,
      endpoint: config.endpoint || undefined,
      forcePathStyle: Boolean(config.endpoint),
      credentials: {
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
      },
    });
  }

  async createPresignedUploadUrl(
    params: PresignedUploadRequest,
  ): Promise<PresignedUploadResult> {
    const expiresInSec = params.expiresInSec ?? DEFAULT_EXPIRES_IN_SEC;
    const command = new PutObjectCommand({
      Bucket: this.bucket,
      Key: params.objectKey,
      ContentType: params.mimeType,
      ContentLength: params.sizeBytes,
    });
    const uploadUrl = await getSignedUrl(this.client, command, {
      expiresIn: expiresInSec,
    });
    return {
      uploadUrl,
      method: "PUT",
      headers: {
        "Content-Type": params.mimeType,
      },
      expiresAt: new Date(Date.now() + expiresInSec * 1000).toISOString(),
    };
  }

  async createPresignedDownloadUrl(
    params: PresignedDownloadRequest,
  ): Promise<PresignedDownloadResult> {
    const expiresInSec = params.expiresInSec ?? DEFAULT_EXPIRES_IN_SEC;
    const safeName = params.fileName.replace(/"/g, "");
    const command = new GetObjectCommand({
      Bucket: this.bucket,
      Key: params.objectKey,
      ResponseContentType: params.mimeType,
      ResponseContentDisposition: `attachment; filename="${safeName}"; filename*=UTF-8''${encodeURIComponent(params.fileName)}`,
    });
    const downloadUrl = await getSignedUrl(this.client, command, {
      expiresIn: expiresInSec,
    });
    return {
      downloadUrl,
      expiresAt: new Date(Date.now() + expiresInSec * 1000).toISOString(),
    };
  }

  async deleteObject(objectKey: string): Promise<void> {
    await this.client.send(
      new DeleteObjectCommand({
        Bucket: this.bucket,
        Key: objectKey,
      }),
    );
  }

  async objectExists(objectKey: string): Promise<ObjectExistsResult> {
    try {
      const response = await this.client.send(
        new HeadObjectCommand({
          Bucket: this.bucket,
          Key: objectKey,
        }),
      );
      return {
        exists: true,
        sizeBytes:
          typeof response.ContentLength === "number"
            ? response.ContentLength
            : undefined,
      };
    } catch (error) {
      const status = (error as { $metadata?: { httpStatusCode?: number } })
        ?.$metadata?.httpStatusCode;
      const name = (error as { name?: string })?.name;
      if (status === 404 || name === "NotFound" || name === "NoSuchKey") {
        return { exists: false };
      }
      throw error;
    }
  }
}

let cachedAdapter: ObjectStorageAdapter | null = null;
let cachedEnvSignature: string | null = null;

function computeEnvSignature(): string {
  return [
    process.env.STORAGE_PROVIDER ?? "",
    process.env.STORAGE_BUCKET ?? "",
    process.env.STORAGE_ENDPOINT ?? "",
    process.env.STORAGE_REGION ?? "",
    process.env.STORAGE_ACCESS_KEY_ID ?? "",
    process.env.STORAGE_SECRET_ACCESS_KEY ?? "",
    process.env.STORAGE_LOCAL_DIR ?? "",
  ].join("|");
}

export function getObjectStorageAdapter(): ObjectStorageAdapter {
  const sig = computeEnvSignature();
  if (cachedAdapter && cachedEnvSignature === sig) {
    return cachedAdapter;
  }

  const bucket = process.env.STORAGE_BUCKET?.trim();
  const accessKeyId = process.env.STORAGE_ACCESS_KEY_ID?.trim();
  const secretAccessKey = process.env.STORAGE_SECRET_ACCESS_KEY?.trim();
  const endpoint = process.env.STORAGE_ENDPOINT?.trim();
  const region = process.env.STORAGE_REGION?.trim() || "auto";
  const explicitProvider = process.env.STORAGE_PROVIDER?.trim().toLowerCase();

  if (
    explicitProvider !== "local" &&
    bucket &&
    accessKeyId &&
    secretAccessKey
  ) {
    const providerName: "r2" | "s3" =
      explicitProvider === "s3"
        ? "s3"
        : explicitProvider === "r2" ||
            Boolean(endpoint && /r2\.cloudflarestorage\.com/i.test(endpoint)) ||
            Boolean(endpoint)
          ? "r2"
          : "s3";

    cachedAdapter = new S3ObjectStorageAdapter({
      providerName,
      bucket,
      region,
      endpoint,
      accessKeyId,
      secretAccessKey,
    });
  } else {
    cachedAdapter = new LocalDiskStorageAdapter();
  }

  cachedEnvSignature = sig;
  return cachedAdapter;
}
