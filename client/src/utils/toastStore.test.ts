import test from "node:test";
import assert from "node:assert/strict";
import {
  clearToasts,
  computeRemainingDuration,
  DEFAULT_TOAST_DURATION_MS,
  dismissToast,
  enqueueToast,
  MAX_VISIBLE_TOASTS,
  normalizeToast,
  type ToastItem,
} from "./toastStore";

test("normalizeToast applies variant defaults, trims copy, and clamps negative durations", () => {
  const success = normalizeToast({ title: "  Task created  ", variant: "success" }, 1000);
  assert.equal(success.title, "Task created");
  assert.equal(success.variant, "success");
  assert.equal(success.durationMs, DEFAULT_TOAST_DURATION_MS.success);
  assert.equal(success.createdAt, 1000);

  const error = normalizeToast(
    { title: "Save failed", description: "  Network offline  ", variant: "error" },
    2000,
  );
  assert.equal(error.durationMs, DEFAULT_TOAST_DURATION_MS.error);
  assert.equal(error.description, "Network offline");

  const persistent = normalizeToast({ title: "Pinned", durationMs: -50 }, 3000);
  assert.equal(persistent.durationMs, 0);
});

test("enqueueToast enforces MAX_VISIBLE_TOASTS cap by evicting the oldest entries", () => {
  let queue: ToastItem[] = [];
  for (let i = 1; i <= MAX_VISIBLE_TOASTS + 2; i++) {
    queue = enqueueToast(queue, { id: `t-${i}`, title: `Toast ${i}` }, MAX_VISIBLE_TOASTS, i * 100).next;
  }

  assert.equal(queue.length, MAX_VISIBLE_TOASTS);
  assert.deepEqual(
    queue.map((t) => t.id),
    ["t-3", "t-4", "t-5", "t-6"],
  );
});

test("enqueueToast updates an existing toast in place when IDs match", () => {
  let queue: ToastItem[] = [];
  queue = enqueueToast(queue, { id: "sync", title: "Saving…", variant: "info" }, 4, 100).next;
  queue = enqueueToast(queue, { id: "other", title: "Habit checked in", variant: "success" }, 4, 200).next;
  queue = enqueueToast(queue, { id: "sync", title: "Saved", variant: "success" }, 4, 300).next;

  assert.equal(queue.length, 2);
  assert.equal(queue[0]?.id, "other");
  assert.equal(queue[1]?.id, "sync");
  assert.equal(queue[1]?.title, "Saved");
  assert.equal(queue[1]?.variant, "success");
});

test("dismissToast and clearToasts remove targeted or all notifications", () => {
  let queue: ToastItem[] = [];
  queue = enqueueToast(queue, { id: "a", title: "A" }).next;
  queue = enqueueToast(queue, { id: "b", title: "B" }).next;

  const afterDismiss = dismissToast(queue, "a");
  assert.equal(afterDismiss.length, 1);
  assert.equal(afterDismiss[0]?.id, "b");

  assert.deepEqual(clearToasts(), []);
});

test("computeRemainingDuration tracks pause/resume elapsed time safely without going negative", () => {
  assert.equal(computeRemainingDuration(4000, 1000, 2250), 2750);
  assert.equal(computeRemainingDuration(1000, 5000, 7500), 0);
  assert.equal(computeRemainingDuration(3000, 5000, 4000), 3000);
});
