import { describe, expect, it, vi } from "vitest";
import {
  computeBackoffDelayMs,
  parseSseBuffer,
  subscribeToSse,
  type SseConnectionStatus,
  type SseParsedEvent,
} from "./sseClient";

describe("sseClient parser, backoff, and authenticated fetch stream", () => {
  it("parses SSE event/data frames safely across arbitrary chunk boundaries and ignores comments", () => {
    const chunk1 = ": ping\n\nevent: focus.up";
    const step1 = parseSseBuffer(chunk1);
    expect(step1.events).toEqual([]);

    const chunk2 = `${step1.remainder}dated\ndata: {"id":"sess-1","state":"RUN`;
    const step2 = parseSseBuffer(chunk2);
    expect(step2.events).toEqual([]);

    const chunk3 = `${step2.remainder}NING"}\n\nevent: focus.completed\r\ndata: {"id":"sess-1"}\r\n\r\n`;
    const step3 = parseSseBuffer(chunk3);
    expect(step3.events).toEqual([
      { event: "focus.updated", data: '{"id":"sess-1","state":"RUNNING"}' },
      { event: "focus.completed", data: '{"id":"sess-1"}' },
    ]);
    expect(step3.remainder).toBe("");
  });

  it("caps exponential backoff at 15s (1s -> 2s -> 4s -> 8s -> 15s)", () => {
    expect(computeBackoffDelayMs(0)).toBe(1000);
    expect(computeBackoffDelayMs(1)).toBe(2000);
    expect(computeBackoffDelayMs(2)).toBe(4000);
    expect(computeBackoffDelayMs(3)).toBe(8000);
    expect(computeBackoffDelayMs(4)).toBe(15000);
    expect(computeBackoffDelayMs(10)).toBe(15000);
  });

  it("sends Authorization Bearer header (never query token), streams events, and aborts cleanly on unsubscribe", async () => {
    const encoder = new TextEncoder();
    const events: SseParsedEvent[] = [];
    const statuses: SseConnectionStatus[] = [];

    let capturedUrl = "";
    let capturedAuth = "";
    let capturedSignal: AbortSignal | undefined;

    const fakeFetch: typeof fetch = vi.fn(async (input, init) => {
      capturedUrl = String(input);
      const headers = new Headers(init?.headers);
      capturedAuth = headers.get("Authorization") ?? "";
      capturedSignal = init?.signal ?? undefined;

      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(
            encoder.encode('event: connected\ndata: {"connected":true}\n\n'),
          );
          controller.enqueue(
            encoder.encode(
              'event: focus.updated\ndata: {"type":"focus.updated"}\n\n',
            ),
          );
        },
      });

      return new Response(stream, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      });
    });

    const unsubscribe = subscribeToSse({
      url: "/api/events/stream",
      getToken: () => "jwt-secret-token",
      onEvent: (evt) => events.push(evt),
      onStatusChange: (s) => statuses.push(s),
      fetchImpl: fakeFetch,
    });

    await vi.waitFor(() => {
      expect(events).toHaveLength(2);
    });

    expect(capturedUrl).toBe("/api/events/stream");
    expect(capturedUrl).not.toContain("token=");
    expect(capturedAuth).toBe("Bearer jwt-secret-token");
    expect(events[0]!.event).toBe("connected");
    expect(events[1]!.event).toBe("focus.updated");
    expect(statuses).toContain("connected");

    unsubscribe();
    expect(capturedSignal?.aborted).toBe(true);
    expect(statuses[statuses.length - 1]).toBe("disconnected");
  });
});
