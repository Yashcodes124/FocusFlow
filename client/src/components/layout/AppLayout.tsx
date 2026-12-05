import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Search,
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
import { PageTransition } from "../motion/MotionPrimitives";
import { AssistantWidget } from "../../features/assistant/components/AssistantWidget";
import type { AssistantEntityType } from "../../features/assistant/services/assistantService";
import { shouldRemountRouteForEntities } from "../../utils/speechRecognition";
import { BrandMark } from "../ui/BrandMark";

const NAV_GROUPS = [
  {
    label: "Workspace",
    items: [
      { to: "/dashboard", label: "Dashboard", icon: LayoutDashboard, chord: "D" },
      { to: "/tasks", label: "Tasks", icon: CheckSquare, chord: "T" },
      { to: "/schedule", label: "Schedule", icon: Calendar, chord: "C" },
      { to: "/focus", label: "Focus", icon: Timer, chord: "F" },
    ],
  },
  {
    label: "Systems",
    items: [
      { to: "/habits", label: "Habits", icon: Flame, chord: "H" },
      { to: "/notes", label: "Notes", icon: FileText, chord: "N" },
      { to: "/automations", label: "Automations", icon: Zap, chord: "A" },
      { to: "/settings", label: "Settings", icon: Settings, chord: "S" },
    ],
  },
] as const;

const ALL_NAV_ITEMS = NAV_GROUPS.flatMap((group) => [...group.items]);

const SIDEBAR_STORAGE_KEY = "focusflow_sidebar_collapsed";

function getUserInitials(name?: string | null, email?: string | null): string {
  const source = (name || email || "U").trim();
  const parts = source.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0]![0]}${parts[1]![0]}`.toUpperCase();
  }
  return source.slice(0, 2).toUpperCase();
}

export function AppLayout({ children }: { children: React.ReactNode }) {
  const { user, theme, toggleTheme, logout } = useAuth();
  const toast = useToast();
  const navigate = useNavigate();
  const location = useLocation();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem(SIDEBAR_STORAGE_KEY) === "1";
    } catch {
      return false;
    }
  });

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

  const toggleSidebarCollapsed = () => {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(SIDEBAR_STORAGE_KEY, next ? "1" : "0");
      } catch {
        // Ignore storage errors
      }
      return next;
    });
  };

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

  const triggerTaskSearch = useCallback(() => {
    const searchEl = document.getElementById(
      "task-search",
    ) as HTMLInputElement | null;
    if (location.pathname === "/tasks" && searchEl) {
      searchEl.focus();
      searchEl.select();
    } else {
      navigate("/tasks?focusSearch=1");
    }
  }, [location.pathname, navigate]);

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
        case "FOCUS_SEARCH":
          triggerTaskSearch();
          break;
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
    triggerTaskSearch,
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

  const activeNavItem = useMemo(
    () =>
      ALL_NAV_ITEMS.find(
        (item) =>
          location.pathname === item.to ||
          location.pathname.startsWith(`${item.to}/`),
      ),
    [location.pathname],
  );

  const todayFormatted = useMemo(
    () =>
      new Intl.DateTimeFormat(undefined, {
        weekday: "short",
        month: "short",
        day: "numeric",
      }).format(new Date()),
    [],
  );

  const initials = getUserInitials(user?.name, user?.email);

  const renderNavLinks = (
    layoutScope: "desktop" | "mobile",
    collapsed: boolean,
    onNavigate?: () => void,
  ) => (
    <nav aria-label="Main navigation" className="space-y-5">
      {NAV_GROUPS.map((group, groupIdx) => (
        <div key={group.label} className="space-y-1">
          {!collapsed ? (
            <p className="px-3 pb-1 text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-muted">
              {group.label}
            </p>
          ) : groupIdx > 0 ? (
            <div className="mx-2 my-2 border-t border-line" aria-hidden="true" />
          ) : null}

          {group.items.map((item) => {
            const Icon = item.icon;
            const isActive =
              location.pathname === item.to ||
              location.pathname.startsWith(`${item.to}/`);
            return (
              <NavLink
                key={item.to}
                to={item.to}
                onClick={onNavigate}
                title={collapsed ? `${item.label} (G ${item.chord})` : undefined}
                aria-label={collapsed ? item.label : undefined}
                className={`group relative flex min-h-[38px] items-center rounded-lg text-[13.5px] font-medium whitespace-nowrap transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/70 ${
                  collapsed ? "justify-center px-2" : "justify-between gap-2 px-3"
                } ${
                  isActive
                    ? "text-ink"
                    : "text-ink-secondary hover:bg-surface-hover/80 hover:text-ink"
                }`}
              >
                {isActive && (
                  <motion.span
                    layoutId={`nav-active-pill-${layoutScope}`}
                    transition={SPRING_TAB}
                    aria-hidden="true"
                    className="absolute inset-0 rounded-lg bg-surface shadow-2xs ring-1 ring-line"
                  />
                )}
                <span className="relative z-10 flex items-center gap-2.5">
                  <Icon
                    className={`h-4 w-4 shrink-0 transition-colors ${
                      isActive
                        ? "text-brand"
                        : "text-ink-muted group-hover:text-ink-secondary"
                    }`}
                    aria-hidden="true"
                  />
                  {!collapsed && <span>{item.label}</span>}
                </span>
                {!collapsed && (
                  <kbd
                    aria-hidden="true"
                    className={`relative z-10 hidden rounded px-1 py-0.5 font-mono text-[10px] transition-colors lg:inline ${
                      chordPending
                        ? "bg-teal-100 text-teal-800 dark:bg-teal-900/60 dark:text-teal-300"
                        : "text-ink-muted/70 opacity-0 group-hover:opacity-100"
                    }`}
                  >
                    G {item.chord}
                  </kbd>
                )}
              </NavLink>
            );
          })}
        </div>
      ))}
    </nav>
  );

  return (
    <div className="min-h-screen bg-canvas text-ink">
      {/* Desktop Sidebar */}
      <aside
        className={`fixed inset-y-0 left-0 z-30 hidden flex-col border-r border-line bg-sidebar transition-[width] duration-200 ease-out lg:flex ${
          sidebarCollapsed ? "w-[70px]" : "w-64"
        }`}
      >
        <div
          className={`flex h-14 items-center border-b border-line ${
            sidebarCollapsed ? "justify-center px-2" : "justify-between px-4"
          }`}
        >
          <NavLink
            to="/dashboard"
            aria-label="FocusFlow Dashboard"
            className="focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/70 rounded-lg"
          >
            <BrandMark size="sm" showWordmark={!sidebarCollapsed} />
          </NavLink>
          {!sidebarCollapsed && (
            <button
              type="button"
              onClick={toggleSidebarCollapsed}
              aria-label="Collapse sidebar"
              title="Collapse sidebar"
              className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-ink-muted transition-colors hover:bg-surface-hover hover:text-ink"
            >
              <PanelLeftClose className="h-4 w-4" aria-hidden="true" />
            </button>
          )}
        </div>

        {sidebarCollapsed && (
          <div className="flex justify-center pt-2.5">
            <button
              type="button"
              onClick={toggleSidebarCollapsed}
              aria-label="Expand sidebar"
              title="Expand sidebar"
              className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-ink-muted transition-colors hover:bg-surface-hover hover:text-ink"
            >
              <PanelLeftOpen className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        )}

        <div className="flex-1 overflow-y-auto px-3 py-4">
          {renderNavLinks("desktop", sidebarCollapsed)}
        </div>

        <div className="space-y-1 border-t border-line p-3">
          <button
            type="button"
            onClick={() => setShortcutsOpen(true)}
            title={sidebarCollapsed ? "Keyboard shortcuts (?)" : undefined}
            className={`flex min-h-[36px] w-full cursor-pointer items-center rounded-lg text-[13px] font-medium text-ink-secondary transition-colors hover:bg-surface-hover hover:text-ink ${
              sidebarCollapsed ? "justify-center px-2" : "justify-between gap-2 px-3"
            }`}
          >
            <span className="flex items-center gap-2.5">
              <Keyboard className="h-4 w-4 shrink-0 text-ink-muted" aria-hidden="true" />
              {!sidebarCollapsed && <span>Shortcuts</span>}
            </span>
            {!sidebarCollapsed && (
              <kbd className="rounded border border-line bg-surface px-1.5 py-0.5 font-mono text-[10px] text-ink-muted">
                ?
              </kbd>
            )}
          </button>

          <button
            type="button"
            onClick={toggleTheme}
            title={
              sidebarCollapsed
                ? theme === "dark"
                  ? "Switch to light mode"
                  : "Switch to dark mode"
                : undefined
            }
            className={`flex min-h-[36px] w-full cursor-pointer items-center rounded-lg text-[13px] font-medium text-ink-secondary transition-colors hover:bg-surface-hover hover:text-ink ${
              sidebarCollapsed ? "justify-center px-2" : "justify-between gap-2 px-3"
            }`}
          >
            <span className="flex items-center gap-2.5">
              {theme === "dark" ? (
                <Sun className="h-4 w-4 shrink-0 text-amber-400" aria-hidden="true" />
              ) : (
                <Moon className="h-4 w-4 shrink-0 text-ink-muted" aria-hidden="true" />
              )}
              {!sidebarCollapsed && (
                <span>{theme === "dark" ? "Light mode" : "Dark mode"}</span>
              )}
            </span>
            {!sidebarCollapsed && (
              <kbd className="rounded border border-line bg-surface px-1.5 py-0.5 font-mono text-[10px] text-ink-muted">
                Ctrl⇧D
              </kbd>
            )}
          </button>

          <div
            className={`mt-2 flex items-center rounded-lg border border-line bg-surface/80 p-2 ${
              sidebarCollapsed ? "flex-col gap-2" : "justify-between gap-2"
            }`}
          >
            <div className="flex min-w-0 items-center gap-2.5">
              <span
                aria-hidden="true"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-subtle font-mono text-xs font-semibold text-ink ring-1 ring-line"
              >
                {initials}
              </span>
              {!sidebarCollapsed && (
                <div className="min-w-0">
                  <p className="truncate text-[13px] font-medium leading-tight text-ink">
                    {user?.name}
                  </p>
                  <p className="truncate text-[11px] text-ink-muted">
                    {user?.email}
                  </p>
                </div>
              )}
            </div>
            <button
              type="button"
              onClick={handleLogout}
              aria-label="Sign out"
              title="Sign out"
              className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-md text-ink-muted transition-colors hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950/40 dark:hover:text-red-400"
            >
              <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>
      </aside>

      {/* Mobile Header (compact 56px, well under 15% mobile sticky cap) */}
      <header className="sticky top-0 z-30 flex h-14 items-center justify-between border-b border-line bg-surface/95 px-4 backdrop-blur-md lg:hidden">
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={() => setMobileMenuOpen(true)}
            aria-label="Open navigation menu"
            className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-lg text-ink-secondary hover:bg-subtle hover:text-ink"
          >
            <Menu className="h-5 w-5" aria-hidden="true" />
          </button>
          <NavLink to="/dashboard">
            <BrandMark size="sm" />
          </NavLink>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={openQuickTaskModal}
            aria-label="New task"
            className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-lg border border-line bg-surface text-ink-secondary hover:bg-subtle hover:text-ink"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
          </button>
          <NavLink
            to="/focus"
            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-line bg-surface px-3 py-1.5 text-xs font-medium text-ink whitespace-nowrap hover:bg-subtle"
          >
            <Timer className="h-3.5 w-3.5 text-brand" aria-hidden="true" />
            <span>Focus</span>
          </NavLink>
        </div>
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
              transition={{ duration: 0.16, ease: FOCUS_EASE }}
              className="fixed inset-0 bg-zinc-950/55 backdrop-blur-[1px]"
              onClick={() => setMobileMenuOpen(false)}
            />
            <motion.div
              initial={{ x: "-100%" }}
              animate={{ x: 0 }}
              exit={{ x: "-100%" }}
              transition={{ duration: 0.22, ease: FOCUS_EASE }}
              className="relative z-10 flex w-72 max-w-[85vw] flex-col border-r border-line bg-sidebar shadow-2xl"
            >
              <div className="flex h-14 items-center justify-between border-b border-line px-4">
                <BrandMark size="sm" />
                <button
                  type="button"
                  onClick={() => setMobileMenuOpen(false)}
                  aria-label="Close navigation menu"
                  className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-lg text-ink-muted hover:bg-surface-hover hover:text-ink"
                >
                  <X className="h-5 w-5" aria-hidden="true" />
                </button>
              </div>

              <div className="flex-1 overflow-y-auto px-3 py-4">
                {renderNavLinks("mobile", false, () => setMobileMenuOpen(false))}
              </div>

              <div className="space-y-1.5 border-t border-line p-3">
                <button
                  type="button"
                  onClick={() => {
                    setMobileMenuOpen(false);
                    setShortcutsOpen(true);
                  }}
                  className="flex min-h-[42px] w-full cursor-pointer items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium text-ink-secondary hover:bg-surface-hover hover:text-ink"
                >
                  <Keyboard className="h-4 w-4 text-ink-muted" aria-hidden="true" />
                  <span>Keyboard shortcuts</span>
                </button>
                <button
                  type="button"
                  onClick={toggleTheme}
                  className="flex min-h-[42px] w-full cursor-pointer items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium text-ink-secondary hover:bg-surface-hover hover:text-ink"
                >
                  {theme === "dark" ? (
                    <Sun className="h-4 w-4 text-amber-400" aria-hidden="true" />
                  ) : (
                    <Moon className="h-4 w-4 text-ink-muted" aria-hidden="true" />
                  )}
                  <span>{theme === "dark" ? "Light mode" : "Dark mode"}</span>
                </button>
                <button
                  type="button"
                  onClick={handleLogout}
                  className="flex min-h-[42px] w-full cursor-pointer items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium text-red-600 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/40"
                >
                  <LogOut className="h-4 w-4" aria-hidden="true" />
                  <span className="truncate">Sign out ({user?.name})</span>
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Main Content Area */}
      <main
        className={`flex min-h-screen flex-col transition-[padding] duration-200 ease-out ${
          sidebarCollapsed ? "lg:pl-[70px]" : "lg:pl-64"
        }`}
      >
        {/* Desktop Workspace Context Top Bar */}
        <header className="sticky top-0 z-20 hidden h-14 items-center justify-between gap-4 border-b border-line bg-canvas/90 px-8 backdrop-blur-md lg:flex">
          <div className="flex min-w-0 items-center gap-2.5 text-sm">
            <span className="font-display font-semibold tracking-tight text-ink">
              {activeNavItem?.label ?? "Workspace"}
            </span>
            <span className="text-line-strong" aria-hidden="true">
              /
            </span>
            <span className="font-mono text-xs text-ink-muted">
              {todayFormatted}
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={triggerTaskSearch}
              className="inline-flex h-8 cursor-pointer items-center gap-2.5 rounded-lg border border-line bg-surface px-3 text-xs text-ink-muted shadow-2xs transition-colors hover:border-line-strong hover:text-ink"
            >
              <Search className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Search tasks</span>
              <kbd className="rounded border border-line bg-subtle px-1.5 py-0.5 font-mono text-[10px] text-ink-muted">
                Ctrl K
              </kbd>
            </button>

            <button
              type="button"
              onClick={openQuickTaskModal}
              className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg bg-zinc-900 px-3 text-xs font-medium text-white shadow-2xs transition-colors hover:bg-zinc-800 whitespace-nowrap dark:bg-zinc-100 dark:text-zinc-950 dark:hover:bg-white"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              <span>New task</span>
              <kbd className="ml-0.5 rounded bg-white/15 px-1 py-0.2 font-mono text-[10px] dark:bg-zinc-900/15">
                N
              </kbd>
            </button>
          </div>
        </header>

        <div className="mx-auto flex w-full max-w-[1200px] flex-1 flex-col px-4 pt-6 pb-20 sm:px-6 lg:px-8 lg:py-7">
          <PageTransition
            routeKey={`${location.pathname}-${workspaceRefreshNonce}`}
            className="flex-1"
          >
            {children}
          </PageTransition>

          {/* Subtle always-visible keyboard shortcut tip (desktop) */}
          <footer
            aria-label="Keyboard shortcut tips"
            className="mt-10 hidden items-center justify-between gap-4 border-t border-line pt-3.5 text-xs text-ink-muted lg:flex lg:pr-36"
          >
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
              <button
                type="button"
                onClick={openQuickTaskModal}
                className="inline-flex cursor-pointer items-center gap-1.5 transition-colors hover:text-ink"
              >
                <kbd className="rounded border border-line bg-surface px-1.5 py-0.5 font-mono text-[10px] text-ink-muted">
                  N
                </kbd>
                <span>New task</span>
              </button>
              <button
                type="button"
                onClick={triggerTaskSearch}
                className="inline-flex cursor-pointer items-center gap-1.5 transition-colors hover:text-ink"
              >
                <kbd className="rounded border border-line bg-surface px-1.5 py-0.5 font-mono text-[10px] text-ink-muted">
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
                className="inline-flex cursor-pointer items-center gap-1.5 transition-colors hover:text-ink"
              >
                <kbd className="rounded border border-line bg-surface px-1.5 py-0.5 font-mono text-[10px] text-ink-muted">
                  Alt+A
                </kbd>
                <span>AI breakdown</span>
              </button>
              <span
                className={`inline-flex items-center gap-1.5 transition-colors ${
                  chordPending ? "font-medium text-brand" : ""
                }`}
              >
                <kbd className="rounded border border-line bg-surface px-1.5 py-0.5 font-mono text-[10px] text-ink-muted">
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
              className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 transition-colors hover:text-ink"
            >
              <kbd className="rounded border border-line bg-surface px-1.5 py-0.5 font-mono text-[10px] text-ink-muted">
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
