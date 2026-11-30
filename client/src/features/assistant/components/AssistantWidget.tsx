import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import { AnimatePresence, motion } from "framer-motion";
import {
  AlertCircle,
  Check,
  Loader2,
  MessageSquare,
  Mic,
  MicOff,
  RotateCcw,
  Send,
  X,
} from "lucide-react";
import {
  assistantService,
  type AssistantActionRecord,
  type AssistantEntityType,
  type AssistantHistoryMessage,
} from "../services/assistantService";
import { extractApiErrorMessage } from "../../../lib/api";
import {
  extractSpeechTranscript,
  formatSpeechErrorMessage,
  getSpeechRecognitionConstructor,
  type BrowserSpeechRecognition,
} from "../../../utils/speechRecognition";
import {
  notifyCategoriesChanged,
  notifyTasksChanged,
} from "../../../utils/shortcuts";
import { Button } from "../../../components/ui/Button";
import { FOCUS_EASE, TACTILE_TAP } from "../../../components/motion/motionTokens";

interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  source?: "voice" | "text";
  actions?: AssistantActionRecord[];
  mutatedEntities?: AssistantEntityType[];
}

interface AssistantWidgetProps {
  onWorkspaceMutated?: (entities: AssistantEntityType[]) => void;
}

const STARTER_COMMANDS = [
  "What's on my schedule and task list today?",
  "Add a high-priority task to review Q4 roadmap due tomorrow",
  "List my habits that still need a check-in today",
  "Start a 25-minute focus session",
];

function createMessageId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function AssistantWidget({ onWorkspaceMutated }: AssistantWidgetProps) {
  const location = useLocation();
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [inputValue, setInputValue] = useState("");
  const [interimTranscript, setInterimTranscript] = useState("");
  const [isListening, setIsListening] = useState(false);
  const [speechError, setSpeechError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [requestError, setRequestError] = useState<string | null>(null);
  const [lastFailedCommand, setLastFailedCommand] = useState<string | null>(
    null,
  );

  const recognitionRef = useRef<BrowserSpeechRecognition | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const scrollAnchorRef = useRef<HTMLDivElement | null>(null);
  const messagesRef = useRef<ChatMessage[]>([]);

  const speechSupported = useMemo(
    () => getSpeechRecognitionConstructor() !== null,
    [],
  );

  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  const stopVoiceCapture = useCallback(() => {
    const active = recognitionRef.current;
    if (active) {
      recognitionRef.current = null;
      try {
        active.stop();
      } catch {
        // Ignore already-stopped recognition instances
      }
    }
    setIsListening(false);
    setInterimTranscript("");
  }, []);

  const closeDrawer = useCallback(() => {
    stopVoiceCapture();
    setOpen(false);
  }, [stopVoiceCapture]);

  useEffect(() => {
    return () => {
      const active = recognitionRef.current;
      if (active) {
        recognitionRef.current = null;
        try {
          active.stop();
        } catch {
          // Ignore already-stopped recognition instances
        }
      }
    };
  }, []);

  useEffect(() => {
    if (!open) {
      return;
    }

    const focusTimer = window.setTimeout(() => {
      inputRef.current?.focus();
    }, 120);

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        closeDrawer();
      }
    };
    window.addEventListener("keydown", onKeyDown);

    return () => {
      window.clearTimeout(focusTimer);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open, closeDrawer]);

  useEffect(() => {
    scrollAnchorRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages, sending, requestError]);

  const triggerWorkspaceRefresh = useCallback(
    (mutatedEntities: AssistantEntityType[]) => {
      if (mutatedEntities.length === 0) return;

      const entitySet = new Set(mutatedEntities);
      if (
        entitySet.has("tasks") ||
        entitySet.has("habits") ||
        entitySet.has("focus") ||
        entitySet.has("notes")
      ) {
        notifyTasksChanged();
      }
      if (entitySet.has("categories") || entitySet.has("tags")) {
        notifyCategoriesChanged();
      }
      onWorkspaceMutated?.(mutatedEntities);
    },
    [onWorkspaceMutated],
  );

  const submitCommand = useCallback(
    async (rawText: string, source: "voice" | "text" = "text") => {
      const trimmed = rawText.trim();
      if (!trimmed || sending) return;

      setRequestError(null);
      setSpeechError(null);
      setLastFailedCommand(null);
      setInputValue("");
      setInterimTranscript("");

      const historyPayload: AssistantHistoryMessage[] = messagesRef.current
        .slice(-10)
        .map((m) => ({ role: m.role, text: m.text }));

      const userMsg: ChatMessage = {
        id: createMessageId(),
        role: "user",
        text: trimmed,
        source,
      };
      setMessages((prev) => [...prev, userMsg]);
      setSending(true);

      try {
        const result = await assistantService.sendCommand({
          message: trimmed,
          history: historyPayload,
          currentRoute: location.pathname,
        });

        const assistantMsg: ChatMessage = {
          id: createMessageId(),
          role: "assistant",
          text: result.reply,
          actions: result.actions,
          mutatedEntities: result.mutatedEntities,
        };
        setMessages((prev) => [...prev, assistantMsg]);

        if (result.mutatedEntities.length > 0) {
          triggerWorkspaceRefresh(result.mutatedEntities);
        }
      } catch (err) {
        setRequestError(
          extractApiErrorMessage(
            err,
            "The assistant couldn't complete that request. Please try again.",
          ),
        );
        setLastFailedCommand(trimmed);
      } finally {
        setSending(false);
        window.setTimeout(() => {
          inputRef.current?.focus();
        }, 50);
      }
    },
    [location.pathname, sending, triggerWorkspaceRefresh],
  );

  const startVoiceCapture = useCallback(() => {
    if (sending) return;
    if (isListening) {
      stopVoiceCapture();
      return;
    }

    const RecognitionCtor = getSpeechRecognitionConstructor();
    if (!RecognitionCtor) {
      setSpeechError(
        "Voice input is not supported in this browser. Type your command below.",
      );
      return;
    }

    setSpeechError(null);
    setRequestError(null);

    try {
      const recognition = new RecognitionCtor();
      recognition.continuous = false;
      recognition.interimResults = true;
      recognition.maxAlternatives = 1;
      recognition.lang =
        typeof navigator !== "undefined" && navigator.language
          ? navigator.language
          : "en-US";

      let latestFinal = "";

      recognition.onstart = () => {
        setIsListening(true);
        setInterimTranscript("");
      };

      recognition.onresult = (event) => {
        const extracted = extractSpeechTranscript(event.results);
        if (extracted.combinedTranscript) {
          setInputValue(extracted.combinedTranscript);
        }
        setInterimTranscript(extracted.interimTranscript);
        if (extracted.hasFinal) {
          latestFinal = extracted.finalTranscript;
        }
      };

      recognition.onerror = (event) => {
        const friendly = formatSpeechErrorMessage(event.error);
        if (friendly) {
          setSpeechError(friendly);
        }
      };

      recognition.onend = () => {
        recognitionRef.current = null;
        setIsListening(false);
        setInterimTranscript("");
        if (latestFinal.trim().length > 0) {
          void submitCommand(latestFinal, "voice");
        }
      };

      recognitionRef.current = recognition;
      recognition.start();
    } catch {
      recognitionRef.current = null;
      setIsListening(false);
      setSpeechError(
        "Could not start voice input. Please check microphone permissions or type below.",
      );
    }
  }, [isListening, sending, stopVoiceCapture, submitCommand]);

  const handleFormSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isListening) {
      stopVoiceCapture();
    }
    void submitCommand(inputValue, "text");
  };

  const handleClearConversation = () => {
    stopVoiceCapture();
    setMessages([]);
    setRequestError(null);
    setSpeechError(null);
    setLastFailedCommand(null);
    inputRef.current?.focus();
  };

  return (
    <>
      {/* Floating Assistant Launcher */}
      <AnimatePresence>
        {!open && (
          <motion.button
            type="button"
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 8 }}
            whileTap={TACTILE_TAP}
            transition={{ duration: 0.18, ease: FOCUS_EASE }}
            onClick={() => setOpen(true)}
            aria-label="Open FocusFlow Assistant"
            aria-expanded={open}
            data-testid="assistant-launcher"
            className="fixed bottom-5 right-5 z-40 inline-flex h-11 cursor-pointer items-center gap-2 rounded-xl border border-zinc-200 bg-zinc-900 px-4 text-sm font-medium text-white shadow-lg shadow-zinc-900/15 whitespace-nowrap shrink-0 transition-colors hover:bg-zinc-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 focus-visible:ring-offset-2 dark:border-zinc-700 dark:bg-zinc-100 dark:text-zinc-950 dark:shadow-black/40 dark:hover:bg-white dark:focus-visible:ring-offset-zinc-950"
          >
            <MessageSquare className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>Assistant</span>
          </motion.button>
        )}
      </AnimatePresence>

      {/* Slide-over Assistant Drawer */}
      <AnimatePresence>
        {open && (
          <div
            className="fixed inset-0 z-50 flex justify-end"
            role="dialog"
            aria-modal="true"
            aria-label="FocusFlow Assistant"
            data-testid="assistant-drawer"
          >
            {/* Subtle Backdrop */}
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.18, ease: FOCUS_EASE }}
              onClick={closeDrawer}
              className="fixed inset-0 bg-zinc-950/35"
            />

            {/* Drawer Surface */}
            <motion.section
              initial={{ x: "100%" }}
              animate={{ x: 0 }}
              exit={{ x: "100%" }}
              transition={{ duration: 0.22, ease: FOCUS_EASE }}
              className="relative z-10 flex h-full w-full max-w-[400px] flex-col border-l border-zinc-200 bg-white shadow-2xl dark:border-zinc-800 dark:bg-zinc-900"
            >
              {/* Header */}
              <div className="flex items-start justify-between gap-3 border-b border-zinc-200 px-5 py-4 dark:border-zinc-800">
                <div className="min-w-0">
                  <h2
                    className="text-base font-semibold tracking-tight text-zinc-900 dark:text-zinc-100"
                    style={{ fontFamily: "var(--font-display)" }}
                  >
                    FocusFlow Assistant
                  </h2>
                  <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
                    Voice or text commands for your workspace
                  </p>
                </div>

                <div className="flex shrink-0 items-center gap-1">
                  {messages.length > 0 && (
                    <button
                      type="button"
                      onClick={handleClearConversation}
                      aria-label="Clear assistant conversation"
                      title="Clear conversation"
                      className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-lg text-zinc-500 transition-colors hover:bg-zinc-100 hover:text-zinc-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
                    >
                      <RotateCcw className="h-4 w-4" aria-hidden="true" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={closeDrawer}
                    aria-label="Close FocusFlow Assistant"
                    className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-lg text-zinc-500 transition-colors hover:bg-zinc-100 hover:text-zinc-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
                  >
                    <X className="h-4 w-4" aria-hidden="true" />
                  </button>
                </div>
              </div>

              {/* Conversation Body */}
              <div
                className="flex-1 overflow-y-auto px-5 py-4"
                data-testid="assistant-messages"
              >
                {messages.length === 0 ? (
                  <div className="flex h-full flex-col justify-between gap-6">
                    <div className="space-y-4">
                      <p className="text-sm leading-relaxed text-zinc-600 dark:text-zinc-300">
                        Speak or type a natural-language command to create or
                        update tasks, check in habits, jot down notes, or
                        control your focus timer.
                      </p>

                      <div className="space-y-2">
                        <p className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
                          Try asking
                        </p>
                        <div className="space-y-1.5">
                          {STARTER_COMMANDS.map((cmd) => (
                            <button
                              key={cmd}
                              type="button"
                              disabled={sending}
                              onClick={() => void submitCommand(cmd, "text")}
                              className="flex min-h-[40px] w-full cursor-pointer items-center rounded-lg border border-zinc-200 bg-zinc-50/70 px-3 py-2 text-left text-xs font-medium text-zinc-700 transition-colors hover:border-teal-600/40 hover:bg-teal-50/50 hover:text-zinc-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 disabled:opacity-50 dark:border-zinc-800 dark:bg-zinc-800/40 dark:text-zinc-200 dark:hover:border-teal-500/40 dark:hover:bg-teal-950/30 dark:hover:text-zinc-100"
                            >
                              {cmd}
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>

                    <p className="text-xs text-zinc-400 dark:text-zinc-500">
                      {speechSupported
                        ? "Tap the microphone to speak, or type a command below."
                        : "Voice input isn't supported in this browser — type a command below."}
                    </p>
                  </div>
                ) : (
                  <div className="space-y-4">
                    {messages.map((msg) => {
                      const isUser = msg.role === "user";
                      const completedActions =
                        msg.actions?.filter((a) => a.status === "ok") ?? [];
                      return (
                        <div
                          key={msg.id}
                          className={`flex flex-col ${isUser ? "items-end" : "items-start"}`}
                        >
                          <div
                            data-testid={isUser ? "assistant-user-message" : "assistant-reply"}
                            className={`max-w-[88%] rounded-xl px-3.5 py-2.5 text-sm leading-relaxed ${
                              isUser
                                ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950"
                                : "border border-zinc-200/80 bg-zinc-50 text-zinc-900 dark:border-zinc-800 dark:bg-zinc-800/70 dark:text-zinc-100"
                            }`}
                          >
                            <p className="whitespace-pre-wrap break-words">
                              {msg.text}
                            </p>
                          </div>

                          {isUser && msg.source === "voice" && (
                            <span className="mt-1 text-[11px] text-zinc-400 dark:text-zinc-500">
                              Voice command
                            </span>
                          )}

                          {!isUser && completedActions.length > 0 && (
                            <div
                              data-testid="assistant-action-summary"
                              className="mt-1.5 flex max-w-[92%] items-start gap-1.5 text-xs text-zinc-500 dark:text-zinc-400"
                            >
                              <Check
                                className="mt-0.5 h-3.5 w-3.5 shrink-0 text-teal-700 dark:text-teal-400"
                                aria-hidden="true"
                              />
                              <span className="leading-snug">
                                {completedActions
                                  .map((a) => a.summary)
                                  .join(" · ")}
                              </span>
                            </div>
                          )}
                        </div>
                      );
                    })}

                    {sending && (
                      <div
                        role="status"
                        aria-live="polite"
                        className="flex items-center gap-2 text-xs text-zinc-500 dark:text-zinc-400"
                      >
                        <Loader2
                          className="h-3.5 w-3.5 animate-spin text-teal-700 dark:text-teal-400"
                          aria-hidden="true"
                        />
                        <span>Working on your workspace…</span>
                      </div>
                    )}

                    {requestError && (
                      <div
                        role="alert"
                        className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300"
                      >
                        <div className="flex items-start gap-2">
                          <AlertCircle
                            className="mt-0.5 h-4 w-4 shrink-0"
                            aria-hidden="true"
                          />
                          <div className="min-w-0 flex-1 space-y-1.5">
                            <p>{requestError}</p>
                            {lastFailedCommand && (
                              <button
                                type="button"
                                onClick={() =>
                                  void submitCommand(lastFailedCommand, "text")
                                }
                                className="cursor-pointer font-medium text-red-800 underline underline-offset-2 hover:text-red-950 dark:text-red-200 dark:hover:text-white"
                              >
                                Retry last command
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    )}

                    <div ref={scrollAnchorRef} />
                  </div>
                )}
              </div>

              {/* Input Dock */}
              <div className="border-t border-zinc-200 bg-white px-4 py-3.5 dark:border-zinc-800 dark:bg-zinc-900">
                {isListening && (
                  <div
                    role="status"
                    aria-live="polite"
                    className="mb-2.5 flex items-center justify-between gap-2 rounded-lg border border-teal-200 bg-teal-50/80 px-3 py-2 text-xs text-teal-800 dark:border-teal-900/70 dark:bg-teal-950/50 dark:text-teal-300"
                  >
                    <span className="truncate font-medium">
                      {interimTranscript
                        ? `Hearing: "${interimTranscript}"`
                        : "Listening — speak your command"}
                    </span>
                    <button
                      type="button"
                      onClick={stopVoiceCapture}
                      className="shrink-0 cursor-pointer font-medium underline underline-offset-2 hover:text-teal-950 dark:hover:text-teal-100"
                    >
                      Stop
                    </button>
                  </div>
                )}

                {speechError && (
                  <p
                    role="alert"
                    className="mb-2 text-xs text-amber-700 dark:text-amber-400"
                  >
                    {speechError}
                  </p>
                )}

                <form
                  onSubmit={handleFormSubmit}
                  className="flex items-center gap-2"
                >
                  <button
                    type="button"
                    onClick={startVoiceCapture}
                    disabled={!speechSupported || sending}
                    aria-label={
                      isListening ? "Stop voice input" : "Start voice input"
                    }
                    aria-pressed={isListening}
                    title={
                      !speechSupported
                        ? "Voice input is unavailable in this browser"
                        : isListening
                          ? "Stop listening"
                          : "Speak a command"
                    }
                    className={`flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-lg border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 disabled:cursor-not-allowed disabled:opacity-45 ${
                      isListening
                        ? "border-teal-600 bg-teal-700 text-white hover:bg-teal-800 dark:border-teal-500 dark:bg-teal-600"
                        : "border-zinc-300 bg-white text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
                    }`}
                  >
                    {isListening ? (
                      <MicOff className="h-4 w-4" aria-hidden="true" />
                    ) : (
                      <Mic className="h-4 w-4" aria-hidden="true" />
                    )}
                  </button>

                  <label htmlFor="assistant-command-input" className="sr-only">
                    Ask FocusFlow Assistant
                  </label>
                  <input
                    ref={inputRef}
                    id="assistant-command-input"
                    type="text"
                    value={inputValue}
                    onChange={(event) => setInputValue(event.target.value)}
                    placeholder={
                      isListening
                        ? "Listening…"
                        : "Type a command (e.g. Add task…)"
                    }
                    disabled={sending}
                    autoComplete="off"
                    className="h-10 min-w-0 flex-1 rounded-lg border border-zinc-300 bg-white px-3 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-teal-600 focus:outline-none focus:ring-2 focus:ring-teal-600/20 disabled:opacity-60 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 dark:placeholder:text-zinc-500 dark:focus:border-teal-500"
                  />

                  <Button
                    type="submit"
                    size="md"
                    disabled={sending || inputValue.trim().length === 0}
                    loading={sending}
                    aria-label="Send command"
                    className="px-3.5"
                  >
                    {!sending && <Send className="h-4 w-4" aria-hidden="true" />}
                    <span className="sr-only">Send</span>
                  </Button>
                </form>
              </div>
            </motion.section>
          </div>
        )}
      </AnimatePresence>
    </>
  );
}
