import type { Request, Response } from "express";

const KEEPALIVE_INTERVAL_MS = 25_000;

const userStreams = new Map<string, Set<Response>>();
const keepaliveTimers = new WeakMap<Response, ReturnType<typeof setInterval>>();

function clearKeepalive(res: Response): void {
  const timer = keepaliveTimers.get(res);
  if (timer) {
    clearInterval(timer);
    keepaliveTimers.delete(res);
  }
}

export function unsubscribeUser(userId: string, res: Response): void {
  clearKeepalive(res);
  const sockets = userStreams.get(userId);
  if (!sockets) return;
  sockets.delete(res);
  if (sockets.size === 0) {
    userStreams.delete(userId);
  }
}

export function subscribeUser(
  userId: string,
  res: Response,
  req?: Request,
): () => void {
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders?.();

  let sockets = userStreams.get(userId);
  if (!sockets) {
    sockets = new Set<Response>();
    userStreams.set(userId, sockets);
  }
  sockets.add(res);

  try {
    res.write(
      `event: connected\ndata: ${JSON.stringify({
        connected: true,
        userId,
        serverTime: new Date().toISOString(),
      })}\n\n`,
    );
  } catch {
    unsubscribeUser(userId, res);
    return () => unsubscribeUser(userId, res);
  }

  const keepalive = setInterval(() => {
    if (res.writableEnded || res.destroyed) {
      unsubscribeUser(userId, res);
      return;
    }
    try {
      res.write(": ping\n\n");
    } catch {
      unsubscribeUser(userId, res);
    }
  }, KEEPALIVE_INTERVAL_MS);

  if (typeof keepalive.unref === "function") {
    keepalive.unref();
  }
  keepaliveTimers.set(res, keepalive);

  const cleanup = () => {
    unsubscribeUser(userId, res);
  };

  if (req && typeof req.on === "function") {
    req.on("close", cleanup);
  }
  if (typeof res.on === "function") {
    res.on("close", cleanup);
  }

  return cleanup;
}

export function broadcastToUser(
  userId: string,
  eventName: string,
  payload: unknown,
): number {
  const sockets = userStreams.get(userId);
  if (!sockets || sockets.size === 0) {
    return 0;
  }

  let delivered = 0;
  const stale: Response[] = [];

  for (const res of sockets) {
    if (res.writableEnded || res.destroyed) {
      stale.push(res);
      continue;
    }
    try {
      res.write(`event: ${eventName}\n`);
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
      delivered += 1;
    } catch {
      stale.push(res);
    }
  }

  for (const deadRes of stale) {
    unsubscribeUser(userId, deadRes);
  }

  return delivered;
}

export function getSubscriberCount(userId?: string): number {
  if (userId) {
    return userStreams.get(userId)?.size ?? 0;
  }
  let total = 0;
  for (const set of userStreams.values()) {
    total += set.size;
  }
  return total;
}

export function clearAllSubscribers(): void {
  for (const sockets of userStreams.values()) {
    for (const res of sockets) {
      clearKeepalive(res);
    }
  }
  userStreams.clear();
}
