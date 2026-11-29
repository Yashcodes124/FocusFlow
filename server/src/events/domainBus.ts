import crypto from "node:crypto";
import type {
  AutomationTriggerType,
  DomainEventEnvelope,
} from "../../../shared/types/automations.js";
import { enqueueJob, QUEUE_NAMES } from "../workers/queue.js";

export interface EmitDomainEventInput {
  userId: string;
  type: AutomationTriggerType;
  payload: Record<string, unknown>;
  /**
   * Optional caller-provided deterministic eventId (e.g. per-task-per-day for rollover audits).
   * When omitted, a fresh random UUID is generated.
   */
  eventId?: string;
  occurredAt?: string;
  depth?: number;
}

export interface EmitDomainEventResult {
  emitted: boolean;
  droppedReason?: "LOOP_GUARD";
  envelope: DomainEventEnvelope;
  jobId: string | null;
}

export type DomainEventTestHandler = (
  envelope: DomainEventEnvelope,
) => Promise<unknown> | unknown;

let testDomainEventHandler: DomainEventTestHandler | null = null;

/**
 * Registers an optional synchronous/awaitable hook used in test environments when
 * the background pg-boss queue is disabled, allowing deterministic rule evaluation tests.
 */
export function setTestDomainEventHandler(
  handler: DomainEventTestHandler | null,
): void {
  testDomainEventHandler = handler;
}

export function resetTestDomainEventHandler(): void {
  testDomainEventHandler = null;
}

/**
 * Emits a typed domain event into the automation pipeline.
 * Enforces a strict recursion loop guard: any event with depth >= 1 is dropped.
 */
export async function emitDomainEvent(
  event: EmitDomainEventInput,
): Promise<EmitDomainEventResult> {
  const depth = event.depth ?? 0;
  const envelope: DomainEventEnvelope = {
    eventId: event.eventId ?? crypto.randomUUID(),
    userId: event.userId,
    type: event.type,
    occurredAt: event.occurredAt ?? new Date().toISOString(),
    depth,
    payload: event.payload,
  };

  if (depth >= 1) {
    console.warn(
      `[FocusFlow DomainBus] Loop guard dropped recursive event "${envelope.type}" (eventId=${envelope.eventId}, depth=${depth}).`,
    );
    return {
      emitted: false,
      droppedReason: "LOOP_GUARD",
      envelope,
      jobId: null,
    };
  }

  if (process.env.NODE_ENV === "test" && testDomainEventHandler) {
    await testDomainEventHandler(envelope);
    return {
      emitted: true,
      envelope,
      jobId: "test-inline",
    };
  }

  const jobId = await enqueueJob<DomainEventEnvelope>(
    QUEUE_NAMES.AUTOMATION_EVALUATE,
    envelope,
    { singletonKey: `auto:${envelope.eventId}` },
  );

  return {
    emitted: true,
    envelope,
    jobId,
  };
}

export { evaluateDomainEvent } from "../services/automations/automationEngine.js";
