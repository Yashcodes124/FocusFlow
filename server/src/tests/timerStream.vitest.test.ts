import { EventEmitter } from "node:events";
import type { Request, Response } from "express";
import { afterEach, describe, expect, it } from "vitest";
import {
  TimerStreamManager,
  type TimerSnapshot,
} from "../services/timerStreamService.js";

function createMockSseSocket() {
  const chunks: string[] = [];
  const reqEmitter = new EventEmitter();
  const resEmitter = new EventEmitter();

  const res = Object.assign(resEmitter, {
    writableEnded: false,
    destroyed: false,
    write(chunk: string) {
      chunks.push(chunk);
      return true;
    },
  }) as unknown as Response;

  const req = reqEmitter as unknown as Request;

  return { req, res, reqEmitter, chunks };
}

describe("SSE TimerStreamManager", () => {
  const manager = new TimerStreamManager(0); // disable interval during unit tests

  afterEach(() => {
    manager.clearAll();
  });

  it("registers multiple sockets per user, broadcasts canonical timer snapshots only to that user, and cleans up on close", () => {
    const user1TabA = createMockSseSocket();
    const user1TabB = createMockSseSocket();
    const user2Tab = createMockSseSocket();

    manager.registerClient("user-1", user1TabA.res, user1TabA.req);
    manager.registerClient("user-1", user1TabB.res, user1TabB.req);
    manager.registerClient("user-2", user2Tab.res, user2Tab.req);

    expect(manager.getConnectedClientCount("user-1")).toBe(2);
    expect(manager.getConnectedClientCount("user-2")).toBe(1);
    expect(manager.getConnectedClientCount()).toBe(3);

    const snapshot: TimerSnapshot = {
      sessionId: "sess-abc",
      taskId: "task-xyz",
      taskTitle: "Build SSE Timer Sync",
      sessionType: "FOCUS",
      status: "RUNNING",
      endTime: "2026-11-26T15:25:00.000Z",
      remainingSeconds: 1500,
      plannedSeconds: 1500,
      updatedAt: "2026-11-26T15:00:00.000Z",
      clientId: "tab-a",
    };

    const delivered = manager.broadcastTimerSnapshot("user-1", snapshot);
    expect(delivered).toBe(2);

    const payloadA = user1TabA.chunks.join("");
    const payloadB = user1TabB.chunks.join("");
    expect(payloadA).toContain("event: timer\n");
    expect(payloadA).toContain('"sessionId":"sess-abc"');
    expect(payloadA).toContain('"status":"RUNNING"');
    expect(payloadB).toBe(payloadA);
    expect(user2Tab.chunks).toHaveLength(0);

    // Heartbeat delivery
    const heartbeats = manager.sendHeartbeatToAll();
    expect(heartbeats).toBe(3);
    expect(user1TabA.chunks.join("")).toContain(": heartbeat\n\n");

    // Disconnect cleanup on req "close"
    user1TabA.reqEmitter.emit("close");
    expect(manager.getConnectedClientCount("user-1")).toBe(1);

    user1TabB.reqEmitter.emit("close");
    expect(manager.getConnectedClientCount("user-1")).toBe(0);
    expect(manager.getConnectedClientCount("user-2")).toBe(1);
  });

  it("issues single-use SSE stream tickets and rejects reuse or malformed tickets", () => {
    const ticket = manager.issueStreamTicket("user-42");
    expect(ticket).toMatch(/^[a-f0-9]{48}$/);

    // First consumption succeeds
    expect(manager.consumeStreamTicket(ticket)).toBe("user-42");
    // Second consumption fails (single-use)
    expect(manager.consumeStreamTicket(ticket)).toBeNull();
    // Malformed ticket fails
    expect(manager.consumeStreamTicket("not-a-valid-ticket")).toBeNull();
  });
});
