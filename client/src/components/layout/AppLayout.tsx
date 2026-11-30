import React, { useCallback, useEffect, useRef, useState } from "react";
import { NavLink, useLocation, useNavigate } from "react-router-dom";
import { AnimatePresence, motion } from "framer-motion";
import {
  Calendar,
  CheckSquare,
  FileText,
  Flame,
  Keyboard,
  LayoutDashboard,
  LogOut,
  Menu,
  Moon,
  Settings,
  Sun,
  Timer,
  X,
  Zap,
} from "lucide-react";
import { useAuth } from "../../context/AuthContext";
import { taskService } from "../../features/tasks/services/taskService";
import type { AutomationTriggeredSseEvent } from "../../features/automations/services/automationService";
import { getActiveAuthToken } from "../../lib/api";
import { subscribeToSse } from "../../lib/sseClient";
import type {
  Category,
  CreateTaskPayload,
  Tag,
  Task,
} from "../../features/tasks/types";
import {
  isEditableElement,
  matchGlobalShortcut,
  notifyTasksChanged,
} from "../../utils/shortcuts";
import { TaskFormModal } from "../TaskFormModal";
import { ShortcutsHelpModal } from "../ShortcutsHelpModal";
import { useToast } from "../../context/toastContextValue";
import { FOCUS_EASE, SPRING_TAB } from "../motion/motionTokens";
import { AssistantWidget } from "../../features/assistant/components/AssistantWidget";
import type { AssistantEntityType } from "../../features/assistant/services/assistantService";
import { shouldRemountRouteForEntities } from "../../utils/speechRecognition";

const NAV_ITEMS = [
  { to: "/dashboard", label: "Dashboard", icon: LayoutDashboard, chord: "D" },
  { to: "/tasks", label: "Tasks", icon: CheckSquare, chord: "T" },
  { to: "/habits", label: "Habits", icon: Flame, chord: "H" },
  { to: "/focus", label: "Focus", icon: Timer, chord: "F" },
  { to: "/schedule", label: "Schedule", icon: Calendar, chord: "C" },
  { to: "/notes", label: "Notes", icon: FileText, chord: "N" },
  { to: "/automations", label: "Automations", icon: Zap, chord: "A" },
  { to: "/settings", label: "Settings", icon: Settings, chord: "S" },
];

export function AppLayout({ children }: { children: React.ReactNode }) {
  const { user, theme, toggleTheme, logout } = useAuth();
  const toast = useToast();
  const navigate = useNavigate();
  const location = useLocation();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  // Global shortcut modals
  const [quickTaskOpen, setQuickTaskOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [categories, setCategories] = useState<Category[]>([]);
  const [tags, setTags] = useState<Tag[]>([]);
  const [chordPending, setChordPending] = useState(false);
  const [workspaceRefreshNonce, setWorkspaceRefreshNonce] = useState(0);

  const pendingChordRef = useRef<"g" | null>(null);
  const chordTimerRef = useRef<number | null>(null);
  const toastRef = useRef(toast);
  const lastAutomationToastKeyRef = useRef<string | null>(null);

  useEffect(() => {
    toastRef.current = toast;
  }, [toast]);

  // Global authenticated SSE subscription (shared with FocusPage & AutomationsPage via sseClient)
  useEffect(() => {
    if (!user) return;
    const apiBase = (import.meta.env.VITE_API_URL || "/api").replace(/\/+$/, "");

    return subscribeToSse({
      url: `${apiBase}/events/stream`,
      getToken: getActiveAuthToken,
      onEvent: ({ event, data }) => {
        if (event !== "automation.triggered") return;
        let parsed: AutomationTriggeredSseEvent;
        try {
          parsed = JSON.parse(data) as AutomationTriggeredSseEvent;
        } catch {
          return;
        }
        if (!parsed?.summary) return;

        const dedupeKey = `${parsed.ruleId}:${parsed.emittedAt ?? ""}:${parsed.summary}`;
        if (lastAutomationToastKeyRef.current === dedupeKey) return;
        lastAutomationToastKeyRef.current = dedupeKey;

        if (parsed.actionType === "ui.fatigue_nudge") {
          toastRef.current.warning(parsed.ruleName || "Recovery check-in", {
            description: parsed.suggestion || parsed.summary,
          });
        } else if (parsed.actionType === "habit.auto_checkin") {
          toastRef.current.success(parsed.ruleName || "Habit auto-checked", {
            description: parsed.summary,
          });
        } else {
          toastRef.current.info(parsed.ruleName || "Automation triggered", {
            description: parsed.summary,
          });
        }
      },
    });
  }, [user]);

  const openQuickTaskModal = useCallback(() => {
    setQuickTaskOpen(true);
    Promise.all([taskService.listCategories(), taskService.listTags()])
      .then(([cats, tagList]) => {
        setCategories(cats);
        setTags(tagList);
      })
      .catch(() => {
        // Non-fatal taxonomy load failure
      });
  }, []);

  const clearPendingChord = useCallback(() => {
    pendingChordRef.current = null;
    setChordPending(false);
    if (chordTimerRef.current !== null) {
      window.clearTimeout(chordTimerRef.current);
      chordTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.repeat) return;

      const anyDialogOpen =
        quickTaskOpen ||
        shortcutsOpen ||
        Boolean(document.querySelector('[role="dialog"]'));

      const action = matchGlobalShortcut(
        {
          key: event.key,
          ctrlKey: event.ctrlKey,
          metaKey: event.metaKey,
          altKey: event.altKey,
          shiftKey: event.shiftKey,
        },
        {
          pendingChord: pendingChordRef.current,
          isEditable: isEditableElement(event.target),
          modalOpen: anyDialogOpen,
        },
      );

      if (!action) {
        if (pendingChordRef.current && event.key.length === 1) {
          clearPendingChord();
        }
        return;
      }

      if (action.type === "START_CHORD") {
        pendingChordRef.current = action.prefix;
        setChordPending(true);
        if (chordTimerRef.current !== null) {
          window.clearTimeout(chordTimerRef.current);
        }
        chordTimerRef.current = window.setTimeout(() => {
          pendingChordRef.current = null;
          chordTimerRef.current = null;
          setChordPending(false);
        }, 850);
        return;
      }

      clearPendingChord();
      event.preventDefault();

      switch (action.type) {
        case "OPEN_NEW_TASK":
          openQuickTaskModal();
          break;
        case "FOCUS_SEARCH": {
          const searchEl = document.getElementById(
            "task-search",
          ) as HTMLInputElement | null;
          if (location.pathname === "/tasks" && searchEl) {
            searchEl.focus();
            searchEl.select();
          } else {
            navigate("/tasks?focusSearch=1");
          }
          break;
        }
        case "OPEN_AI_DECOMPOSE":
          if (location.pathname === "/tasks") {
            window.dispatchEvent(new CustomEvent("focusflow:open-ai-decompose"));
          } else {
            navigate("/tasks?aiDecompose=1");
          }
          break;
        case "TOGGLE_THEME":
          void toggleTheme();
          break;
        case "TOGGLE_HELP":
          setShortcutsOpen((prev) => !prev);
          break;
        case "NAVIGATE":
          if (location.pathname !== action.to) {
            navigate(action.to);
          }
          break;
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      clearPendingChord();
    };
  }, [
    clearPendingChord,
    location.pathname,
    navigate,
    openQuickTaskModal,
    quickTaskOpen,
    shortcutsOpen,
    toggleTheme,
  ]);

  const handleGlobalCreateTask = async (
    payload: CreateTaskPayload,
  ): Promise<Task> => {
    const created = await taskService.create(payload);
    notifyTasksChanged();
    toast.success("Task created", { description: created.title });
    return created;
  };

  const handleWorkspaceMutated = useCallback(
    (mutatedEntities: AssistantEntityType[]) => {
      if (shouldRemountRouteForEntities(location.pathname, mutatedEntities)) {
        setWorkspaceRefreshNonce((prev) => prev + 1);
      }
    },
    [location.pathname],
  );

  const handleLogout = async () => {
    await logout();
    toast.info("Signed out", { description: "Your session has ended safely." });
    navigate("/login", { replace: true });
  };

  const renderNavLinks = (
    layoutScope: "desktop" | "mobile",
    onNavigate?: () => void,
  ) => (
    <nav aria-label="Main navigation" className="space-y-1">
      {NAV_ITEMS.map((item) => {
        const Icon = item.icon;
        const isActive =
          location.pathname === item.to ||
          location.pathname.startsWith(`${item.to}/`);
        return (
          <NavLink
            key={item.to}
            to={item.to}
            onClick={onNavigate}
            className={`group relative flex min-h-[40px] items-center justify-between gap-2 rounded-lg px-3 py-2 text-sm font-medium whitespace-nowrap transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 ${
              isActive
                ? "text-teal-800 dark:text-teal-300"
                : "text-zinc-600 hover:bg-zinc-100/80 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800/70 dark:hover:text-zinc-100"
            }`}
          >
            {isActive && (
              <motion.span
                layoutId={`nav-active-pill-${layoutScope}`}
                transition={SPRING_TAB}
                aria-hidden="true"
                className="absolute inset-0 rounded-lg bg-teal-50/90 ring-1 ring-teal-200/80 dark:bg-teal-950/60 dark:ring-teal-900/70"
              />
            )}
            <span className="relative z-10 flex items-center gap-3">
              <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{item.label}</span>
            </span>
            <kbd
              aria-hidden="true"
              className={`relative z-10 hidden rounded px-1 py-0.5 font-mono text-[10px] transition-colors lg:inline ${
                chordPending
                  ? "bg-teal-100 text-teal-800 dark:bg-teal-900/60 dark:text-teal-300"
                  : "text-zinc-400 opacity-75 group-hover:opacity-100 dark:text-zinc-500"
              }`}
            >
              G {item.chord}
            </kbd>
          </NavLink>
        );
      })}
    </nav>
  );

  return (
    <div className="min-h-screen bg-zinc-50 text-zinc-900 dark:bg-zinc-950 dark:text-zinc-100">
      {/* Desktop Sidebar */}
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-60 flex-col border-r border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900 lg:flex">
        <div className="flex h-16 items-center px-5 border-b border-zinc-200 dark:border-zinc-800">
          <NavLink
            to="/dashboard"
            className="text-lg font-bold tracking-tight text-zinc-900 whitespace-nowrap dark:text-white"
            style={{ fontFamily: "var(--font-display)" }}
          >
            FocusFlow
          </NavLink>
        </div>

        <div className="flex-1 overflow-y-auto px-3 py-4">
          {renderNavLinks("desktop")}
        </div>

        <div className="border-t border-zinc-200 p-3 space-y-1.5 dark:border-zinc-800">
          <button
            type="button"
            onClick={() => setShortcutsOpen(true)}
            className="flex min-h-[38px] w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-sm font-medium text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 transition-colors dark:text-zinc-300 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
          >
            <span className="flex items-center gap-3">
              <Keyboard className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>Shortcuts</span>
            </span>
            <kbd className="rounded border border-zinc-200 bg-zinc-50 px-1.5 py-0.5 font-mono text-[11px] text-zinc-500 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-400">
              ?
            </kbd>
          </button>

          <button
            type="button"
            onClick={toggleTheme}
            className="flex min-h-[38px] w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-sm font-medium text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 transition-colors dark:text-zinc-300 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
          >
            <span className="flex items-center gap-3">
              {theme === "dark" ? (
                <Sun className="h-4 w-4 shrink-0" aria-hidden="true" />
              ) : (
                <Moon className="h-4 w-4 shrink-0" aria-hidden="true" />
              )}
              <span>{theme === "dark" ? "Light mode" : "Dark mode"}</span>
            </span>
            <kbd className="rounded border border-zinc-200 bg-zinc-50 px-1.5 py-0.5 font-mono text-[10px] text-zinc-500 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-400">
              Ctrl⇧D
            </kbd>
          </button>

          <div className="flex items-center justify-between gap-2 rounded-lg px-3 py-2">
            <div className="min-w-0">
              <p className="truncate text-sm font-medium text-zinc-900 dark:text-zinc-100">
                {user?.name}
              </p>
              <p className="truncate text-xs text-zinc-500 dark:text-zinc-400">
                {user?.email}
              </p>
            </div>
            <button
              type="button"
              onClick={handleLogout}
              aria-label="Sign out"
              title="Sign out"
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-zinc-500 hover:bg-zinc-100 hover:text-red-600 transition-colors dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-red-400"
            >
              <LogOut className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>
      </aside>

      {/* Mobile Header (compact 56px, well under 15% mobile sticky cap) */}
      <header className="sticky top-0 z-30 flex h-14 items-center justify-between border-b border-zinc-200 bg-white px-4 dark:border-zinc-800 dark:bg-zinc-900 lg:hidden">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => setMobileMenuOpen(true)}
            aria-label="Open navigation menu"
            className="flex h-10 w-10 items-center justify-center rounded-lg text-zinc-600 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800"
          >
            <Menu className="h-5 w-5" aria-hidden="true" />
          </button>
          <NavLink
            to="/dashboard"
            className="text-base font-bold tracking-tight text-zinc-900 whitespace-nowrap dark:text-white"
            style={{ fontFamily: "var(--font-display)" }}
          >
            FocusFlow
          </NavLink>
        </div>

        <NavLink
          to="/focus"
          className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-3 py-1.5 text-xs font-medium text-zinc-700 whitespace-nowrap hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
        >
          <Timer className="h-3.5 w-3.5 text-teal-700 dark:text-teal-400" aria-hidden="true" />
          <span>Focus</span>
        </NavLink>
      </header>

      {/* Mobile Navigation Drawer */}
      <AnimatePresence>
        {mobileMenuOpen && (
          <div
            className="fixed inset-0 z-50 flex lg:hidden"
            role="dialog"
            aria-modal="true"
            aria-label="Navigation menu"
          >
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.18, ease: FOCUS_EASE }}
              className="fixed inset-0 bg-zinc-950/45"
              onClick={() => setMobileMenuOpen(false)}
            />
            <motion.div
              initial={{ x: "-100%" }}
              animate={{ x: 0 }}
              exit={{ x: "-100%" }}
              transition={{ duration: 0.24, ease: FOCUS_EASE }}
              className="relative z-10 flex w-72 max-w-[85vw] flex-col bg-white shadow-xl dark:bg-zinc-900"
            >
              <div className="flex h-14 items-center justify-between border-b border-zinc-200 px-4 dark:border-zinc-800">
                <span
                  className="text-base font-bold tracking-tight text-zinc-900 dark:text-white"
                  style={{ fontFamily: "var(--font-display)" }}
                >
                  FocusFlow
                </span>
                <button
                  type="button"
                  onClick={() => setMobileMenuOpen(false)}
                  aria-label="Close navigation menu"
                  className="flex h-10 w-10 items-center justify-center rounded-lg text-zinc-500 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800"
                >
                  <X className="h-5 w-5" aria-hidden="true" />
                </button>
              </div>

              <div className="flex-1 overflow-y-auto px-3 py-4">
                {renderNavLinks("mobile", () => setMobileMenuOpen(false))}
              </div>

              <div className="border-t border-zinc-200 p-3 space-y-2 dark:border-zinc-800">
                <button
                  type="button"
                  onClick={() => {
                    setMobileMenuOpen(false);
                    setShortcutsOpen(true);
                  }}
                  className="flex min-h-[44px] w-full items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium text-zinc-700 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800"
                >
                  <Keyboard className="h-4 w-4" aria-hidden="true" />
                  <span>Keyboard shortcuts</span>
                </button>
                <button
                  type="button"
                  onClick={toggleTheme}
                  className="flex min-h-[44px] w-full items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium text-zinc-700 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800"
                >
                  {theme === "dark" ? (
                    <Sun className="h-4 w-4" aria-hidden="true" />
                  ) : (
                    <Moon className="h-4 w-4" aria-hidden="true" />
                  )}
                  <span>{theme === "dark" ? "Light mode" : "Dark mode"}</span>
                </button>
                <button
                  type="button"
                  onClick={handleLogout}
                  className="flex min-h-[44px] w-full items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium text-red-600 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/40"
                >
                  <LogOut className="h-4 w-4" aria-hidden="true" />
                  <span>Sign out ({user?.name})</span>
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Main Content Area */}
      <main className="flex min-h-screen flex-col lg:pl-60">
        <div className="mx-auto flex w-full max-w-6xl flex-1 flex-col px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
          <div key={workspaceRefreshNonce} className="flex-1">
            {children}
          </div>

          {/* Subtle always-visible keyboard shortcut tip (desktop) */}
          <footer
            aria-label="Keyboard shortcut tips"
            className="mt-10 hidden items-center justify-between gap-4 border-t border-zinc-200/70 pt-3.5 text-xs text-zinc-400 lg:flex lg:pr-36 dark:border-zinc-800/70 dark:text-zinc-500"
          >
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
              <button
                type="button"
                onClick={openQuickTaskModal}
                className="inline-flex items-center gap-1.5 transition-colors hover:text-zinc-700 dark:hover:text-zinc-300"
              >
                <kbd className="rounded border border-zinc-200 bg-white px-1.5 py-0.5 font-mono text-[10px] text-zinc-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-400">
                  N
                </kbd>
                <span>New task</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  const searchEl = document.getElementById(
                    "task-search",
                  ) as HTMLInputElement | null;
                  if (location.pathname === "/tasks" && searchEl) {
                    searchEl.focus();
                    searchEl.select();
                  } else {
                    navigate("/tasks?focusSearch=1");
                  }
                }}
                className="inline-flex items-center gap-1.5 transition-colors hover:text-zinc-700 dark:hover:text-zinc-300"
              >
                <kbd className="rounded border border-zinc-200 bg-white px-1.5 py-0.5 font-mono text-[10px] text-zinc-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-400">
                  Ctrl+K
                </kbd>
                <span>Search tasks</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  if (location.pathname === "/tasks") {
                    window.dispatchEvent(
                      new CustomEvent("focusflow:open-ai-decompose"),
                    );
                  } else {
                    navigate("/tasks?aiDecompose=1");
                  }
                }}
                className="inline-flex items-center gap-1.5 transition-colors hover:text-zinc-700 dark:hover:text-zinc-300"
              >
                <kbd className="rounded border border-zinc-200 bg-white px-1.5 py-0.5 font-mono text-[10px] text-zinc-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-400">
                  Alt+A
                </kbd>
                <span>AI breakdown</span>
              </button>
              <span
                className={`inline-flex items-center gap-1.5 transition-colors ${
                  chordPending ? "font-medium text-teal-700 dark:text-teal-400" : ""
                }`}
              >
                <kbd className="rounded border border-zinc-200 bg-white px-1.5 py-0.5 font-mono text-[10px] text-zinc-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-400">
                  G
                </kbd>
                <span>
                  {chordPending
                    ? "Press D, T, H, F, C, N, A, or S…"
                    : "+ key to jump pages"}
                </span>
              </span>
            </div>

            <button
              type="button"
              onClick={() => setShortcutsOpen(true)}
              className="inline-flex shrink-0 items-center gap-1.5 transition-colors hover:text-zinc-700 dark:hover:text-zinc-300"
            >
              <kbd className="rounded border border-zinc-200 bg-white px-1.5 py-0.5 font-mono text-[10px] text-zinc-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-400">
                ?
              </kbd>
              <span>All shortcuts</span>
            </button>
          </footer>
        </div>
      </main>

      {/* Global Quick Task Creation Modal (Ctrl+N / N) */}
      <TaskFormModal
        open={quickTaskOpen}
        onClose={() => setQuickTaskOpen(false)}
        categories={categories}
        tags={tags}
        onSave={handleGlobalCreateTask}
        onAttachmentsChanged={notifyTasksChanged}
        onCategoryCreated={(created) =>
          setCategories((prev) =>
            prev.some((c) => c.id === created.id) ? prev : [...prev, created],
          )
        }
      />

      {/* Keyboard Shortcuts Reference Modal (?) */}
      <ShortcutsHelpModal
        open={shortcutsOpen}
        onClose={() => setShortcutsOpen(false)}
      />

      {/* Voice & Text AI Workspace Assistant Drawer */}
      <AssistantWidget onWorkspaceMutated={handleWorkspaceMutated} />
    </div>
  );
}
