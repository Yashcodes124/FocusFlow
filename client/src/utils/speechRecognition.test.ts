import test from "node:test";
import assert from "node:assert/strict";
import {
  extractSpeechTranscript,
  formatSpeechErrorMessage,
  getSpeechRecognitionConstructor,
  isSpeechRecognitionSupported,
  shouldRemountRouteForEntities,
  type BrowserSpeechRecognition,
  type BrowserSpeechRecognitionResultList,
} from "./speechRecognition";

test("getSpeechRecognitionConstructor resolves native and webkit implementations", () => {
  class FakeRecognition {}
  const ctor = FakeRecognition as unknown as new () => BrowserSpeechRecognition;

  assert.equal(getSpeechRecognitionConstructor({}), null);
  assert.equal(isSpeechRecognitionSupported({}), false);
  assert.equal(
    getSpeechRecognitionConstructor({ SpeechRecognition: ctor }),
    ctor,
  );
  assert.equal(
    getSpeechRecognitionConstructor({ webkitSpeechRecognition: ctor }),
    ctor,
  );
  assert.equal(
    isSpeechRecognitionSupported({ webkitSpeechRecognition: ctor }),
    true,
  );
});

test("extractSpeechTranscript separates final and interim transcripts cleanly", () => {
  const results: BrowserSpeechRecognitionResultList = {
    length: 2,
    0: {
      isFinal: true,
      length: 1,
      0: { transcript: "  Add task review budget " },
    },
    1: {
      isFinal: false,
      length: 1,
      0: { transcript: " tomorrow morning " },
    },
  };

  const parsed = extractSpeechTranscript(results);
  assert.equal(parsed.finalTranscript, "Add task review budget");
  assert.equal(parsed.interimTranscript, "tomorrow morning");
  assert.equal(
    parsed.combinedTranscript,
    "Add task review budget tomorrow morning",
  );
  assert.equal(parsed.hasFinal, true);
});

test("formatSpeechErrorMessage maps speech error codes to actionable user messages", () => {
  assert.ok(formatSpeechErrorMessage("not-allowed").includes("Microphone"));
  assert.ok(formatSpeechErrorMessage("no-speech").includes("No speech"));
  assert.equal(formatSpeechErrorMessage("aborted"), "");
});

test("shouldRemountRouteForEntities refreshes non-event pages while preserving smooth updates on dashboard/tasks/focus", () => {
  assert.equal(shouldRemountRouteForEntities("/habits", ["habits"]), true);
  assert.equal(shouldRemountRouteForEntities("/habits", ["tasks"]), false);
  assert.equal(shouldRemountRouteForEntities("/notes", ["notes"]), true);
  assert.equal(shouldRemountRouteForEntities("/schedule", ["tasks"]), true);
  assert.equal(shouldRemountRouteForEntities("/tasks", ["tasks"]), false);
  assert.equal(shouldRemountRouteForEntities("/dashboard", ["tasks", "habits"]), false);
  assert.equal(shouldRemountRouteForEntities("/focus", ["focus"]), false);
});
