import crypto from "node:crypto";
import type { Request, Response } from "express";

export type TimerSyncStatus =
  | "IDLE"
  | "RUNNING"
  | "PAUSED"
  | "COMPLETED"
  | "CANCELLED";

export interface TimerSnapshot {
  sessionId: string | null;
  taskId: string | null;
  taskTitle?: string | null;
  sessionType?: "FOCUS" | "SHORT_BREAK" | "LONG_BREAK";
  status: TimerSyncStatus;
  endTime: string | null;
  remainingSeconds: number;
  plannedSeconds?: number;
  updatedAt: string;
  /** Optional originating browser tab ID so other tabs/devices can display remote sync notices */
  clientId?: string | null;
}

interface StreamTicketEntry {
  userId: string;
  expiresAt: number;
}

const DEFAULT_HEARTBEAT_INTERVAL_MS = 25_000;
const STREAM_TICKET_TTL_MS = 60_000;

export class TimerStreamManager {
  private readonly clients = new Map<string, Set<Response>>();
  private readonly latestSnapshots = new Map<string, TimerSnapshot>();
  private readonly tickets = new Map<string, StreamTicketEntry>();
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private readonly heartbeatIntervalMs: number;

  constructor(heartbeatIntervalMs = DEFAULT_HEARTBEAT_INTERVAL_MS) {
    this.heartbeatIntervalMs = heartbeatIntervalMs;
  }

  private ensureHeartbeatRunning(): void {
    if (this.heartbeatTimer || this.heartbeatIntervalMs <= 0) return;
    this.heartbeatTimer = setInterval(() => {
      this.sendHeartbeatToAll();
      this.pruneExpiredTickets();
    }, this.heartbeatIntervalMs);
    if (typeof this.heartbeatTimer.unref === "function") {
      this.heartbeatTimer.unref();
    }
  }

  private stopHeartbeatIfIdle(): void {
    if (this.clients.size === 0 && this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private pruneExpiredTickets(now = Date.now()): void {
    for (const [ticket, entry] of this.tickets.entries()) {
      if (entry.expiresAt <= now) {
        this.tickets.delete(ticket);
      }
    }
  }

  issueStreamTicket(userId: string): string {
    this.pruneExpiredTickets();
    const ticket = crypto.randomBytes(24).toString("hex");
    this.tickets.set(ticket, {
      userId,
      expiresAt: Date.now() + STREAM_TICKET_TTL_MS,
    });
    return ticket;
  }

  consumeStreamTicket(ticket: string): string | null {
    if (!ticket || !/^[a-f0-9]{48}$/i.test(ticket)) return null;
    const entry = this.tickets.get(ticket);
    if (!entry) return null;
    this.tickets.delete(ticket);
    if (entry.expiresAt <= Date.now()) {
      return null;
    }
    return entry.userId;
  }

  registerClient(userId: string, res: Response, req?: Request): () => void {
    let userClients = this.clients.get(userId);
    if (!userClients) {
      userClients = new Set<Response>();
      this.clients.set(userId, userClients);
    }
    userClients.add(res);
    this.ensureHeartbeatRunning();

    const cleanup = () => {
      this.unregisterClient(userId, res);
    };

    if (req && typeof req.on === "function") {
      req.on("close", cleanup);
    } else if (typeof res.on === "function") {
      res.on("close", cleanup);
    }

    return cleanup;
  }

  unregisterClient(userId: string, res: Response): void {
    const userClients = this.clients.get(userId);
    if (!userClients) return;
    userClients.delete(res);
    if (userClients.size === 0) {
      this.clients.delete(userId);
    }
    this.stopHeartbeatIfIdle();
  }

  sendEvent(res: Response, eventName: string, payload: unknown): boolean {
    if (res.writableEnded || res.destroyed) {
      return false;
    }
    try {
      res.write(`event: ${eventName}\n`);
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
      return true;
    } catch {
      return false;
    }
  }

  broadcastTimerSnapshot(userId: string, snapshot: TimerSnapshot): number {
    this.latestSnapshots.set(userId, snapshot);
    const userClients = this.clients.get(userId);
    if (!userClients || userClients.size === 0) {
      return 0;
    }

    let delivered = 0;
    const stale: Response[] = [];

    for (const res of userClients) {
      const ok = this.sendEvent(res, "timer", snapshot);
      if (ok) {
        delivered += 1;
      } else {
        stale.push(res);
      }
    }

    for (const deadRes of stale) {
      this.unregisterClient(userId, deadRes);
    }

    return delivered;
  }

  getLatestSnapshot(userId: string): TimerSnapshot | null {
    return this.latestSnapshots.get(userId) ?? null;
  }

  sendHeartbeatToAll(): number {
    let sent = 0;
    for (const [userId, userClients] of this.clients.entries()) {
      const stale: Response[] = [];
      for (const res of userClients) {
        if (res.writableEnded || res.destroyed) {
          stale.push(res);
          continue;
        }
        try {
          res.write(": heartbeat\n\n");
          sent += 1;
        } catch {
          stale.push(res);
        }
      }
      for (const deadRes of stale) {
        this.unregisterClient(userId, deadRes);
      }
    }
    return sent;
  }

  getConnectedClientCount(userId?: string): number {
    if (userId) {
      return this.clients.get(userId)?.size ?? 0;
    }
    let total = 0;
    for (const set of this.clients.values()) {
      total += set.size;
    }
    return total;
  }

  clearAll(): void {
    this.clients.clear();
    this.latestSnapshots.clear();
    this.tickets.clear();
    this.stopHeartbeatIfIdle();
  }
}

export const timerStreamService = new TimerStreamManager();
