import crypto from "node:crypto";
import { and, eq } from "drizzle-orm";
import type { CalendarConnectionStatusDTO } from "../../../../shared/types/schedule.js";
import { db } from "../../../../src/db/index.js";
import {
  calendarConnections,
  calendarEvents,
} from "../../../../src/db/schema.js";
import { getJwtSecret } from "../../lib/env.js";
import { Errors } from "../../lib/errors.js";
import { enqueueJob, QUEUE_NAMES } from "../../workers/queue.js";

const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const GOOGLE_CALENDAR_API_BASE = "https://www.googleapis.com/calendar/v3";
const GOOGLE_SCOPES = [
  "https://www.googleapis.com/auth/calendar.readonly",
  "https://www.googleapis.com/auth/calendar.events",
].join(" ");

const TOKEN_CRYPTO_SALT = "focusflow-calendar-aes256gcm-v1";
const STATE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const TOKEN_REFRESH_BUFFER_MS = 60 * 1000; // refresh 60s before expiry

let cachedSecretSource: string | null = null;
let cachedDerivedKey: Buffer | null = null;

function getCalendarCryptoSecret(): string {
  return process.env.CALENDAR_TOKEN_SECRET?.trim() || getJwtSecret();
}

function getDerivedAesKey(): Buffer {
  const secret = getCalendarCryptoSecret();
  if (cachedDerivedKey && cachedSecretSource === secret) {
    return cachedDerivedKey;
  }
  cachedSecretSource = secret;
  cachedDerivedKey = crypto.scryptSync(secret, TOKEN_CRYPTO_SALT, 32);
  return cachedDerivedKey;
}

/**
 * Encrypts sensitive OAuth token strings at rest using authenticated AES-256-GCM.
 */
export function encryptCalendarToken(plaintext: string): string {
  const key = getDerivedAesKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  const authTag = cipher.getAuthTag();
  return `v1:${iv.toString("base64url")}:${authTag.toString("base64url")}:${encrypted.toString("base64url")}`;
}

/**
 * Decrypts AES-256-GCM encrypted OAuth tokens stored in `calendar_connections`.
 */
export function decryptCalendarToken(payload: string): string {
  const parts = payload.split(":");
  if (parts.length !== 4 || parts[0] !== "v1") {
    throw new Error("Invalid encrypted calendar token format");
  }

  const key = getDerivedAesKey();
  const iv = Buffer.from(parts[1]!, "base64url");
  const authTag = Buffer.from(parts[2]!, "base64url");
  const ciphertext = Buffer.from(parts[3]!, "base64url");

  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(authTag);
  const decrypted = Buffer.concat([
    decipher.update(ciphertext),
    decipher.final(),
  ]);
  return decrypted.toString("utf8");
}

function getGoogleOAuthConfig() {
  return {
    clientId: process.env.GOOGLE_CALENDAR_CLIENT_ID?.trim() || "",
    clientSecret: process.env.GOOGLE_CALENDAR_CLIENT_SECRET?.trim() || "",
    redirectUri: process.env.GOOGLE_CALENDAR_REDIRECT_URI?.trim() || "",
  };
}

export function isGoogleCalendarConfigured(): boolean {
  const cfg = getGoogleOAuthConfig();
  return Boolean(cfg.clientId && cfg.clientSecret && cfg.redirectUri);
}

interface SignedStatePayload {
  userId: string;
  exp: number;
  nonce: string;
}

export function createSignedOAuthState(userId: string): string {
  const payload: SignedStatePayload = {
    userId,
    exp: Date.now() + STATE_TTL_MS,
    nonce: crypto.randomBytes(8).toString("hex"),
  };
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString(
    "base64url",
  );
  const sig = crypto
    .createHmac("sha256", getCalendarCryptoSecret())
    .update(encoded)
    .digest("base64url");
  return `${encoded}.${sig}`;
}

export function verifySignedOAuthState(state: string): { userId: string } {
  const dotIdx = state.indexOf(".");
  if (dotIdx <= 0 || dotIdx === state.length - 1) {
    throw Errors.badRequest("Invalid OAuth state parameter");
  }

  const encoded = state.slice(0, dotIdx);
  const providedSig = state.slice(dotIdx + 1);
  const expectedSig = crypto
    .createHmac("sha256", getCalendarCryptoSecret())
    .update(encoded)
    .digest("base64url");

  const providedBuf = Buffer.from(providedSig, "utf8");
  const expectedBuf = Buffer.from(expectedSig, "utf8");
  if (
    providedBuf.length !== expectedBuf.length ||
    !crypto.timingSafeEqual(providedBuf, expectedBuf)
  ) {
    throw Errors.badRequest("Invalid OAuth state signature");
  }

  let parsed: SignedStatePayload;
  try {
    parsed = JSON.parse(
      Buffer.from(encoded, "base64url").toString("utf8"),
    ) as SignedStatePayload;
  } catch {
    throw Errors.badRequest("Malformed OAuth state payload");
  }

  if (
    !parsed ||
    typeof parsed.userId !== "string" ||
    !parsed.userId ||
    typeof parsed.exp !== "number" ||
    parsed.exp <= Date.now()
  ) {
    throw Errors.badRequest("Expired or invalid OAuth state");
  }

  return { userId: parsed.userId };
}

/**
 * Generates a CSRF-protected Google Calendar OAuth2 consent URL.
 */
export function getAuthUrl(userId: string): string {
  if (!isGoogleCalendarConfigured()) {
    throw Errors.serviceUnavailable(
      "Google Calendar OAuth is not configured on this server. Add manual busy blocks or configure GOOGLE_CALENDAR_* env variables.",
    );
  }

  const cfg = getGoogleOAuthConfig();
  const state = createSignedOAuthState(userId);
  const params = new URLSearchParams({
    client_id: cfg.clientId,
    redirect_uri: cfg.redirectUri,
    response_type: "code",
    scope: GOOGLE_SCOPES,
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: "true",
    state,
  });

  return `${GOOGLE_AUTH_URL}?${params.toString()}`;
}

interface GoogleTokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  token_type?: string;
  error?: string;
  error_description?: string;
}

async function exchangeOAuthCode(code: string): Promise<GoogleTokenResponse> {
  const cfg = getGoogleOAuthConfig();
  const body = new URLSearchParams({
    code,
    client_id: cfg.clientId,
    client_secret: cfg.clientSecret,
    redirect_uri: cfg.redirectUri,
    grant_type: "authorization_code",
  });

  const response = await fetch(GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: body.toString(),
  });

  const data = (await response.json().catch(() => ({}))) as GoogleTokenResponse;
  if (!response.ok || !data.access_token) {
    throw Errors.badRequest(
      data.error_description ||
        data.error ||
        "Failed to exchange Google OAuth authorization code",
    );
  }

  return data;
}

async function refreshAccessToken(
  refreshToken: string,
): Promise<GoogleTokenResponse> {
  const cfg = getGoogleOAuthConfig();
  const body = new URLSearchParams({
    refresh_token: refreshToken,
    client_id: cfg.clientId,
    client_secret: cfg.clientSecret,
    grant_type: "refresh_token",
  });

  const response = await fetch(GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: body.toString(),
  });

  const data = (await response.json().catch(() => ({}))) as GoogleTokenResponse;
  if (!response.ok || !data.access_token) {
    throw new Error(
      data.error_description ||
        data.error ||
        `Google token refresh failed (${response.status})`,
    );
  }

  return data;
}

async function fetchPrimaryCalendarEmail(
  accessToken: string,
): Promise<string | null> {
  try {
    const response = await fetch(
      `${GOOGLE_CALENDAR_API_BASE}/calendars/primary`,
      {
        headers: { Authorization: `Bearer ${accessToken}` },
      },
    );
    if (!response.ok) return null;
    const data = (await response.json()) as { id?: string };
    if (data.id && data.id.includes("@")) {
      return data.id;
    }
    return null;
  } catch {
    return null;
  }
}

export async function getCalendarConnectionStatus(
  userId: string,
): Promise<CalendarConnectionStatusDTO> {
  const [conn] = await db
    .select({
      accountEmail: calendarConnections.accountEmail,
      writeBackEnabled: calendarConnections.writeBackEnabled,
      lastSyncedAt: calendarConnections.lastSyncedAt,
      encryptedAccessToken: calendarConnections.encryptedAccessToken,
      encryptedRefreshToken: calendarConnections.encryptedRefreshToken,
    })
    .from(calendarConnections)
    .where(
      and(
        eq(calendarConnections.userId, userId),
        eq(calendarConnections.provider, "google"),
      ),
    )
    .limit(1);

  const connected = Boolean(
    conn && (conn.encryptedAccessToken || conn.encryptedRefreshToken),
  );

  return {
    connected,
    googleOAuthConfigured: isGoogleCalendarConfigured(),
    accountEmail: conn?.accountEmail ?? null,
    writeBackEnabled: conn?.writeBackEnabled ?? false,
    lastSyncedAt: conn?.lastSyncedAt ? conn.lastSyncedAt.toISOString() : null,
  };
}

/**
 * Completes the Google OAuth2 callback, encrypts tokens at rest, upserts
 * `calendar_connections`, and enqueues an immediate incremental sync.
 */
export async function handleOAuthCallback(
  code: string,
  state: string,
): Promise<{ userId: string; accountEmail: string | null }> {
  if (!isGoogleCalendarConfigured()) {
    throw Errors.serviceUnavailable(
      "Google Calendar OAuth is not configured on this server.",
    );
  }

  const { userId } = verifySignedOAuthState(state);
  const tokens = await exchangeOAuthCode(code);
  const accountEmail = await fetchPrimaryCalendarEmail(tokens.access_token!);

  const tokenExpiresAt = tokens.expires_in
    ? new Date(Date.now() + tokens.expires_in * 1000)
    : null;

  const [existing] = await db
    .select({
      id: calendarConnections.id,
      encryptedRefreshToken: calendarConnections.encryptedRefreshToken,
    })
    .from(calendarConnections)
    .where(
      and(
        eq(calendarConnections.userId, userId),
        eq(calendarConnections.provider, "google"),
      ),
    )
    .limit(1);

  const encryptedAccessToken = encryptCalendarToken(tokens.access_token!);
  const encryptedRefreshToken = tokens.refresh_token
    ? encryptCalendarToken(tokens.refresh_token)
    : (existing?.encryptedRefreshToken ?? null);

  const now = new Date();
  await db
    .insert(calendarConnections)
    .values({
      userId,
      provider: "google",
      accountEmail,
      calendarId: "primary",
      encryptedAccessToken,
      encryptedRefreshToken,
      tokenExpiresAt,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: [calendarConnections.userId, calendarConnections.provider],
      set: {
        accountEmail: accountEmail ?? undefined,
        encryptedAccessToken,
        encryptedRefreshToken,
        tokenExpiresAt,
        updatedAt: now,
      },
    });

  const jobId = await enqueueJob(QUEUE_NAMES.CALENDAR_SYNC, { userId });
  if (!jobId && process.env.NODE_ENV !== "test") {
    void syncUserCalendar(userId).catch((error) => {
      console.warn(
        "[FocusFlow Calendar] Immediate sync after OAuth callback failed:",
        error instanceof Error ? error.message : error,
      );
    });
  }

  return { userId, accountEmail };
}

async function getValidAccessTokenForConnection(
  conn: typeof calendarConnections.$inferSelect,
): Promise<string | null> {
  if (!conn.encryptedAccessToken && !conn.encryptedRefreshToken) {
    return null;
  }

  const nowMs = Date.now();
  const isExpired =
    !conn.encryptedAccessToken ||
    (conn.tokenExpiresAt !== null &&
      conn.tokenExpiresAt.getTime() <= nowMs + TOKEN_REFRESH_BUFFER_MS);

  if (!isExpired && conn.encryptedAccessToken) {
    return decryptCalendarToken(conn.encryptedAccessToken);
  }

  if (!conn.encryptedRefreshToken || !isGoogleCalendarConfigured()) {
    return conn.encryptedAccessToken
      ? decryptCalendarToken(conn.encryptedAccessToken)
      : null;
  }

  const refreshToken = decryptCalendarToken(conn.encryptedRefreshToken);
  const refreshed = await refreshAccessToken(refreshToken);
  const newAccessToken = refreshed.access_token!;
  const newExpiresAt = refreshed.expires_in
    ? new Date(Date.now() + refreshed.expires_in * 1000)
    : null;

  await db
    .update(calendarConnections)
    .set({
      encryptedAccessToken: encryptCalendarToken(newAccessToken),
      encryptedRefreshToken: refreshed.refresh_token
        ? encryptCalendarToken(refreshed.refresh_token)
        : conn.encryptedRefreshToken,
      tokenExpiresAt: newExpiresAt,
      updatedAt: new Date(),
    })
    .where(eq(calendarConnections.id, conn.id));

  return newAccessToken;
}

interface GoogleCalendarEventItem {
  id?: string;
  status?: string;
  summary?: string;
  start?: { dateTime?: string; date?: string };
  end?: { dateTime?: string; date?: string };
  extendedProperties?: {
    private?: Record<string, string>;
  };
}

interface GoogleCalendarEventsListResponse {
  items?: GoogleCalendarEventItem[];
  nextPageToken?: string;
  nextSyncToken?: string;
}

export interface CalendarSyncResult {
  synced: boolean;
  upsertedCount: number;
  deletedCount: number;
  usedIncrementalSync: boolean;
  lastSyncedAt: string | null;
}

/**
 * Incrementally syncs a user's primary Google Calendar using `syncToken`,
 * automatically refreshing expired access tokens and falling back to a full
 * `[today - 1d, today + 7d]` window on HTTP 410 Gone.
 */
export async function syncUserCalendar(
  userId: string,
): Promise<CalendarSyncResult> {
  const [conn] = await db
    .select()
    .from(calendarConnections)
    .where(
      and(
        eq(calendarConnections.userId, userId),
        eq(calendarConnections.provider, "google"),
      ),
    )
    .limit(1);

  if (!conn || (!conn.encryptedAccessToken && !conn.encryptedRefreshToken)) {
    return {
      synced: false,
      upsertedCount: 0,
      deletedCount: 0,
      usedIncrementalSync: false,
      lastSyncedAt: conn?.lastSyncedAt ? conn.lastSyncedAt.toISOString() : null,
    };
  }

  const accessToken = await getValidAccessTokenForConnection(conn);
  if (!accessToken) {
    return {
      synced: false,
      upsertedCount: 0,
      deletedCount: 0,
      usedIncrementalSync: false,
      lastSyncedAt: conn.lastSyncedAt ? conn.lastSyncedAt.toISOString() : null,
    };
  }

  const calendarId = encodeURIComponent(conn.calendarId || "primary");
  const baseUrl = `${GOOGLE_CALENDAR_API_BASE}/calendars/${calendarId}/events`;

  const fetchAllPages = async (
    syncToken: string | null,
  ): Promise<{
    items: GoogleCalendarEventItem[];
    nextSyncToken: string | null;
    expiredSyncToken: boolean;
  }> => {
    const items: GoogleCalendarEventItem[] = [];
    let pageToken: string | undefined;
    let nextSyncToken: string | null = null;

    const nowMs = Date.now();
    const timeMin = new Date(nowMs - 24 * 60 * 60 * 1000).toISOString();
    const timeMax = new Date(nowMs + 7 * 24 * 60 * 60 * 1000).toISOString();

    do {
      const params = new URLSearchParams({ maxResults: "250" });
      if (syncToken) {
        params.set("syncToken", syncToken);
      } else {
        params.set("singleEvents", "true");
        params.set("timeMin", timeMin);
        params.set("timeMax", timeMax);
      }
      if (pageToken) {
        params.set("pageToken", pageToken);
      }

      const response = await fetch(`${baseUrl}?${params.toString()}`, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });

      if (response.status === 410 && syncToken) {
        return { items: [], nextSyncToken: null, expiredSyncToken: true };
      }

      if (!response.ok) {
        const text = await response.text().catch(() => "");
        throw new Error(
          `Google Calendar sync failed (${response.status}): ${text.slice(0, 200)}`,
        );
      }

      const data = (await response.json()) as GoogleCalendarEventsListResponse;
      if (Array.isArray(data.items)) {
        items.push(...data.items);
      }
      pageToken = data.nextPageToken;
      if (data.nextSyncToken) {
        nextSyncToken = data.nextSyncToken;
      }
    } while (pageToken);

    return { items, nextSyncToken, expiredSyncToken: false };
  };

  let usedIncrementalSync = Boolean(conn.syncToken);
  let fetchResult = await fetchAllPages(conn.syncToken);

  // HTTP 410 Gone means Google invalidated the syncToken; perform full window sync.
  if (fetchResult.expiredSyncToken) {
    usedIncrementalSync = false;
    fetchResult = await fetchAllPages(null);
  }

  let upsertedCount = 0;
  let deletedCount = 0;
  const now = new Date();

  for (const item of fetchResult.items) {
    if (!item.id) continue;

    if (item.status === "cancelled") {
      const deleted = await db
        .delete(calendarEvents)
        .where(
          and(
            eq(calendarEvents.userId, userId),
            eq(calendarEvents.externalEventId, item.id),
          ),
        )
        .returning({ id: calendarEvents.id });
      deletedCount += deleted.length;
      continue;
    }

    // Only sync non-all-day timed events (dateTime present on start & end)
    const startStr = item.start?.dateTime;
    const endStr = item.end?.dateTime;
    if (!startStr || !endStr) {
      continue;
    }

    const startAt = new Date(startStr);
    const endAt = new Date(endStr);
    if (
      Number.isNaN(startAt.getTime()) ||
      Number.isNaN(endAt.getTime()) ||
      endAt.getTime() <= startAt.getTime()
    ) {
      continue;
    }

    const title = item.summary?.trim() || "(Busy)";
    const isFocusFlowManaged =
      item.extendedProperties?.private?.focusflowManaged === "true" ||
      title.startsWith("[FocusFlow]");

    await db
      .insert(calendarEvents)
      .values({
        userId,
        source: "GOOGLE",
        externalEventId: item.id,
        title,
        startAt,
        endAt,
        isAllDay: false,
        isFocusFlowManaged,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [calendarEvents.userId, calendarEvents.externalEventId],
        set: {
          title,
          startAt,
          endAt,
          isAllDay: false,
          isFocusFlowManaged,
          updatedAt: now,
        },
      });
    upsertedCount += 1;
  }

  await db
    .update(calendarConnections)
    .set({
      syncToken: fetchResult.nextSyncToken ?? conn.syncToken,
      lastSyncedAt: now,
      updatedAt: now,
    })
    .where(eq(calendarConnections.id, conn.id));

  return {
    synced: true,
    upsertedCount,
    deletedCount,
    usedIncrementalSync,
    lastSyncedAt: now.toISOString(),
  };
}

/**
 * Writes a locked FocusFlow time block to Google Calendar as `[FocusFlow] <title>`
 * when the user has an active connection with `writeBackEnabled === true`.
 * Returns the created Google `externalEventId`, or `null` as a graceful no-op.
 */
export async function writeBackTimeBlockToGoogle(
  userId: string,
  block: {
    id?: string;
    title: string;
    startAt: Date | string;
    endAt: Date | string;
  },
): Promise<string | null> {
  const [conn] = await db
    .select()
    .from(calendarConnections)
    .where(
      and(
        eq(calendarConnections.userId, userId),
        eq(calendarConnections.provider, "google"),
      ),
    )
    .limit(1);

  if (!conn || !conn.writeBackEnabled) {
    return null;
  }

  try {
    const accessToken = await getValidAccessTokenForConnection(conn);
    if (!accessToken) return null;

    const calendarId = encodeURIComponent(conn.calendarId || "primary");
    const startIso =
      block.startAt instanceof Date
        ? block.startAt.toISOString()
        : new Date(block.startAt).toISOString();
    const endIso =
      block.endAt instanceof Date
        ? block.endAt.toISOString()
        : new Date(block.endAt).toISOString();

    const response = await fetch(
      `${GOOGLE_CALENDAR_API_BASE}/calendars/${calendarId}/events`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          summary: `[FocusFlow] ${block.title}`,
          description: "Focus time block managed by FocusFlow.",
          start: { dateTime: startIso },
          end: { dateTime: endIso },
          extendedProperties: {
            private: {
              focusflowManaged: "true",
              ...(block.id ? { focusflowBlockId: block.id } : {}),
            },
          },
        }),
      },
    );

    if (!response.ok) {
      return null;
    }

    const created = (await response.json()) as { id?: string };
    return created.id ?? null;
  } catch (error) {
    console.warn(
      "[FocusFlow Calendar] Write-back to Google Calendar skipped:",
      error instanceof Error ? error.message : error,
    );
    return null;
  }
}

/**
 * Best-effort deletion of a FocusFlow-managed event from Google Calendar when
 * its corresponding locked time block is deleted.
 */
export async function deleteGoogleTimeBlock(
  userId: string,
  externalEventId: string,
): Promise<void> {
  if (!externalEventId) return;

  const [conn] = await db
    .select()
    .from(calendarConnections)
    .where(
      and(
        eq(calendarConnections.userId, userId),
        eq(calendarConnections.provider, "google"),
      ),
    )
    .limit(1);

  if (!conn) return;

  try {
    const accessToken = await getValidAccessTokenForConnection(conn);
    if (!accessToken) return;

    const calendarId = encodeURIComponent(conn.calendarId || "primary");
    await fetch(
      `${GOOGLE_CALENDAR_API_BASE}/calendars/${calendarId}/events/${encodeURIComponent(externalEventId)}`,
      {
        method: "DELETE",
        headers: { Authorization: `Bearer ${accessToken}` },
      },
    );
  } catch (error) {
    console.warn(
      "[FocusFlow Calendar] Best-effort delete in Google Calendar failed:",
      error instanceof Error ? error.message : error,
    );
  }
}
