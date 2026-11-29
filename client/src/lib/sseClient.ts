export type SseConnectionStatus =
  | "connecting"
  | "connected"
  | "reconnecting"
  | "disconnected";

export interface SseParsedEvent {
  event: string;
  data: string;
}

export interface SubscribeToSseOptions {
  url: string;
  getToken: () => string | null;
  onEvent: (event: SseParsedEvent) => void;
  onStatusChange?: (status: SseConnectionStatus) => void;
  fetchImpl?: typeof fetch;
  authHeaderName?: string;
  authScheme?: string | null;
}

const MAX_BACKOFF_MS = 15_000;

/**
 * Exponential backoff schedule: 1s -> 2s -> 4s -> 8s -> 15s (max).
 */
export function computeBackoffDelayMs(attempt: number): number {
  const safeAttempt = Math.max(0, Math.floor(attempt));
  return Math.min(MAX_BACKOFF_MS, 1000 * Math.pow(2, safeAttempt));
}

/**
 * Parses SSE event blocks safely across arbitrary stream chunk boundaries.
 * Supports LF and CRLF line endings, multi-line `data:` fields, and `: comment` keepalives.
 */
export function parseSseBuffer(buffer: string): {
  events: SseParsedEvent[];
  remainder: string;
} {
  // Hold a lone trailing \r so CRLF split across chunk boundaries is never double-counted
  let heldTrailingCr = "";
  let working = buffer;
  if (working.endsWith("\r")) {
    heldTrailingCr = "\r";
    working = working.slice(0, -1);
  }

  const normalized = working.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const blocks = normalized.split("\n\n");
  const incompleteTail = (blocks.pop() ?? "") + heldTrailingCr;

  const events: SseParsedEvent[] = [];

  for (const block of blocks) {
    if (!block.trim()) continue;

    let eventName = "message";
    const dataLines: string[] = [];

    for (const rawLine of block.split("\n")) {
      if (!rawLine || rawLine.startsWith(":")) {
        continue;
      }

      const colonIdx = rawLine.indexOf(":");
      const field = colonIdx === -1 ? rawLine : rawLine.slice(0, colonIdx);
      let value = colonIdx === -1 ? "" : rawLine.slice(colonIdx + 1);
      if (value.startsWith(" ")) {
        value = value.slice(1);
      }

      if (field === "event") {
        eventName = value || "message";
      } else if (field === "data") {
        dataLines.push(value);
      }
    }

    if (dataLines.length > 0) {
      events.push({
        event: eventName,
        data: dataLines.join("\n"),
      });
    }
  }

  return { events, remainder: incompleteTail };
}

interface SharedSseChannel {
  subscribers: Set<{
    onEvent: (event: SseParsedEvent) => void;
    onStatusChange?: (status: SseConnectionStatus) => void;
  }>;
  status: SseConnectionStatus;
  dispose: () => void;
}

const sharedSseChannels = new Map<string, SharedSseChannel>();

function createDirectSseConnection({
  url,
  getToken,
  onEvent,
  onStatusChange,
  fetchImpl = globalThis.fetch.bind(globalThis),
  authHeaderName = "Authorization",
  authScheme = "Bearer",
}: SubscribeToSseOptions): () => void {
  let disposed = false;
  let attempt = 0;
  let activeController: AbortController | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  const emitStatus = (status: SseConnectionStatus) => {
    if (!disposed) {
      onStatusChange?.(status);
    }
  };

  const scheduleReconnect = () => {
    if (disposed) return;
    if (!getToken()) {
      emitStatus("disconnected");
      return;
    }

    emitStatus("reconnecting");
    const delayMs = computeBackoffDelayMs(attempt);
    attempt += 1;

    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      void connect();
    }, delayMs);
  };

  const connect = async () => {
    if (disposed) return;

    const token = getToken();
    if (!token) {
      emitStatus("disconnected");
      return;
    }

    const controller = new AbortController();
    activeController = controller;
    emitStatus(attempt === 0 ? "connecting" : "reconnecting");

    try {
      const headers: Record<string, string> = {
        Accept: "text/event-stream",
      };
      headers[authHeaderName] = authScheme ? `${authScheme} ${token}` : token;

      const response = await fetchImpl(url, {
        method: "GET",
        headers,
        cache: "no-store",
        signal: controller.signal,
      });

      if (disposed) return;

      if (response.status === 401 || response.status === 403) {
        emitStatus("disconnected");
        return;
      }

      if (!response.ok || !response.body) {
        scheduleReconnect();
        return;
      }

      attempt = 0;
      emitStatus("connected");

      const reader = response.body.getReader();
      const decoder = new TextDecoder("utf-8");
      let buffer = "";

      while (!disposed) {
        const { value, done } = await reader.read();
        if (done) break;
        if (!value) continue;

        buffer += decoder.decode(value, { stream: true });
        const parsed = parseSseBuffer(buffer);
        buffer = parsed.remainder;

        for (const evt of parsed.events) {
          if (disposed) break;
          try {
            onEvent(evt);
          } catch {
            // Isolate consumer errors so stream processing continues
          }
        }
      }

      await reader.cancel().catch(() => undefined);

      if (!disposed) {
        scheduleReconnect();
      }
    } catch (error) {
      if (
        disposed ||
        (error instanceof DOMException && error.name === "AbortError") ||
        (error instanceof Error && error.name === "AbortError")
      ) {
        return;
      }
      scheduleReconnect();
    } finally {
      if (activeController === controller) {
        activeController = null;
      }
    }
  };

  void connect();

  return () => {
    disposed = true;
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (activeController) {
      activeController.abort();
      activeController = null;
    }
    onStatusChange?.("disconnected");
  };
}

/**
 * Subscribes to an authenticated Server-Sent Events stream using fetch + ReadableStream
 * so Authorization: Bearer <token> is sent via headers (never in query strings).
 * When using the default browser fetch, multiple listeners on the same URL share a single stream.
 */
export function subscribeToSse(options: SubscribeToSseOptions): () => void {
  if (options.fetchImpl) {
    return createDirectSseConnection(options);
  }

  const channelKey = `${options.url}::${options.authHeaderName ?? "Authorization"}`;
  let channel = sharedSseChannels.get(channelKey);
  if (!channel) {
    const subscribers: SharedSseChannel["subscribers"] = new Set();
    const createdChannel: SharedSseChannel = {
      subscribers,
      status: "connecting",
      dispose: () => undefined,
    };

    createdChannel.dispose = createDirectSseConnection({
      url: options.url,
      getToken: options.getToken,
      authHeaderName: options.authHeaderName,
      authScheme: options.authScheme,
      onEvent: (evt) => {
        for (const sub of subscribers) {
          try {
            sub.onEvent(evt);
          } catch {
            // Isolate subscriber errors
          }
        }
      },
      onStatusChange: (status) => {
        createdChannel.status = status;
        for (const sub of subscribers) {
          try {
            sub.onStatusChange?.(status);
          } catch {
            // Isolate subscriber errors
          }
        }
      },
    });

    sharedSseChannels.set(channelKey, createdChannel);
    channel = createdChannel;
  }

  const subscriber = {
    onEvent: options.onEvent,
    onStatusChange: options.onStatusChange,
  };
  channel.subscribers.add(subscriber);
  options.onStatusChange?.(channel.status);

  return () => {
    const activeChannel = sharedSseChannels.get(channelKey);
    if (!activeChannel) return;
    activeChannel.subscribers.delete(subscriber);
    if (activeChannel.subscribers.size === 0) {
      sharedSseChannels.delete(channelKey);
      activeChannel.dispose();
    }
  };
}
