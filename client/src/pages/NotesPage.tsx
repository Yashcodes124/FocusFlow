import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { AnimatePresence, motion } from "framer-motion";
import {
  CheckCircle2,
  Eye,
  Link2,
  ListPlus,
  Pencil,
  Pin,
  Plus,
  Save,
  Search,
  Sparkles,
  Trash2,
} from "lucide-react";
import {
  noteService,
  type Note,
} from "../features/notes/services/noteService";
import { taskService } from "../features/tasks/services/taskService";
import type { Category } from "../features/tasks/types";
import { extractApiErrorMessage } from "../lib/api";
import { useToast } from "../context/toastContextValue";
import { Button } from "../components/ui/Button";
import { EmptyState, ErrorBanner } from "../components/ui/States";
import { AiUniversalBreakdownModal } from "../components/AiUniversalBreakdownModal";
import {
  ListRowMotion,
  ScrollReveal,
} from "../components/motion/MotionPrimitives";
import { FOCUS_EASE, SPRING_TAB } from "../components/motion/motionTokens";

const ACTION_LINE_RE =
  /^\s*(?:[-*+]\s*)?(?:\[\s\]\s+|(?:TODO|ACTION|TASK|FOLLOW[\s-]?UP)\s*:\s*)(.+)$/i;

const TASK_SYNC_MARKER_TEST_RE =
  /<!--\s*ff:task:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\s*-->/i;

const TASK_SYNC_MARKER_GLOBAL_RE =
  /<!--\s*ff:task:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\s*-->/gi;

function hasTaskSyncMarker(line: string): boolean {
  return TASK_SYNC_MARKER_TEST_RE.test(line);
}

function countDetectedActionLines(content: string): number {
  return content
    .split(/\r?\n/)
    .filter((line) => !hasTaskSyncMarker(line) && ACTION_LINE_RE.test(line))
    .length;
}

function countSyncedTaskMarkers(content: string): number {
  const ids = new Set<string>();
  for (const match of content.matchAll(TASK_SYNC_MARKER_GLOBAL_RE)) {
    if (match[1]) ids.add(match[1].toLowerCase());
  }
  return ids.size;
}

function stripTaskSyncMarkers(content: string): string {
  return content
    .replace(TASK_SYNC_MARKER_GLOBAL_RE, "")
    .replace(/[ \t]+\n/g, "\n")
    .trim();
}

export function NotesPage() {
  const navigate = useNavigate();
  const toast = useToast();
  const [notes, setNotes] = useState<Note[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Editor state
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [saving, setSaving] = useState(false);
  const [extracting, setExtracting] = useState(false);
  const [aiBreakdownOpen, setAiBreakdownOpen] = useState(false);
  const [editorView, setEditorView] = useState<"write" | "preview">("write");

  const selectedNote = useMemo(
    () => notes.find((n) => n.id === selectedId) ?? null,
    [notes, selectedId],
  );

  const applySelectedNote = useCallback((note: Note | null) => {
    setSelectedId(note?.id ?? null);
    setTitle(note?.title ?? "");
    setContent(note?.content ?? "");
    setCategoryId(note?.categoryId ?? "");
  }, []);

  const loadNotes = useCallback(async () => {
    setError(null);
    try {
      const [noteRows, cats] = await Promise.all([
        noteService.list({ search: search.trim() || undefined }),
        taskService.listCategories(),
      ]);
      setNotes(noteRows);
      setCategories(cats);
      setSelectedId((prev) => {
        const current =
          (prev && noteRows.find((n) => n.id === prev)) || noteRows[0] || null;
        if (!prev || !noteRows.some((n) => n.id === prev)) {
          setTitle(current?.title ?? "");
          setContent(current?.content ?? "");
          setCategoryId(current?.categoryId ?? "");
        }
        return current?.id ?? null;
      });
    } catch (err) {
      setError(extractApiErrorMessage(err, "Failed to load notes."));
    } finally {
      setLoading(false);
    }
  }, [search]);

  useEffect(() => {
    const t = window.setTimeout(() => loadNotes(), 150);
    return () => window.clearTimeout(t);
  }, [loadNotes]);

  const handleCreateNote = async () => {
    setError(null);
    setNotice(null);
    try {
      const created = await noteService.create({
        title: "Untitled note",
        content: "- [ ] ",
      });
      setNotes((prev) => [created, ...prev]);
      applySelectedNote(created);
      toast.success("Note created", { description: created.title });
    } catch (err) {
      const msg = extractApiErrorMessage(err, "Could not create note.");
      setError(msg);
      toast.error("Could not create note", { description: msg });
    }
  };

  const handleSave = async () => {
    if (!selectedNote) return;
    if (!title.trim()) {
      setError("Note title cannot be empty.");
      toast.warning("Missing title", {
        description: "Enter a title before saving your note.",
      });
      return;
    }
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const updated = await noteService.update(selectedNote.id, {
        title: title.trim(),
        content,
        categoryId: categoryId || null,
      });
      setNotes((prev) => prev.map((n) => (n.id === updated.id ? updated : n)));
      setNotice("Note saved.");
      toast.success("Note saved", { description: updated.title });
    } catch (err) {
      const msg = extractApiErrorMessage(err, "Could not save note.");
      setError(msg);
      toast.error("Could not save note", { description: msg });
    } finally {
      setSaving(false);
    }
  };

  const handleTogglePin = async (note: Note) => {
    try {
      const updated = await noteService.update(note.id, {
        isPinned: !note.isPinned,
      });
      setNotes((prev) =>
        prev
          .map((n) => (n.id === updated.id ? updated : n))
          .sort((a, b) => Number(b.isPinned) - Number(a.isPinned)),
      );
      toast.info(updated.isPinned ? "Note pinned" : "Note unpinned", {
        description: updated.title,
      });
    } catch (err) {
      const msg = extractApiErrorMessage(err, "Could not update pin state.");
      setError(msg);
      toast.error("Pin update failed", { description: msg });
    }
  };

  const handleDelete = async (note: Note) => {
    setError(null);
    setNotice(null);
    try {
      await noteService.remove(note.id);
      setNotes((prev) => {
        const remaining = prev.filter((n) => n.id !== note.id);
        if (selectedId === note.id) {
          applySelectedNote(remaining[0] ?? null);
        }
        return remaining;
      });
      toast.info("Note deleted", { description: note.title });
    } catch (err) {
      const msg = extractApiErrorMessage(err, "Could not delete note.");
      setError(msg);
      toast.error("Could not delete note", { description: msg });
    }
  };

  const handleExtractTasks = async () => {
    if (!selectedNote) return;
    setExtracting(true);
    setError(null);
    setNotice(null);
    try {
      // Save latest editor changes first so extraction uses up-to-date content
      await noteService.update(selectedNote.id, {
        title: title.trim() || selectedNote.title,
        content,
        categoryId: categoryId || null,
      });
      const result = await noteService.extractTasks(selectedNote.id, {
        categoryId: categoryId || null,
      });
      if (typeof result.updatedContent === "string") {
        setContent(result.updatedContent);
        setNotes((prev) =>
          prev.map((n) =>
            n.id === selectedNote.id
              ? { ...n, content: result.updatedContent! }
              : n,
          ),
        );
      }
      if (result.extractedCount > 0) {
        const msg = `Created ${result.extractedCount} synced task${result.extractedCount === 1 ? "" : "s"} in your Tasks list.`;
        setNotice(msg);
        toast.success("Tasks extracted & synced", {
          description: msg,
          action: {
            label: "Open tasks",
            onClick: () => navigate("/tasks"),
          },
        });
      } else {
        const msg =
          'No new unsynced action lines found. Prefix lines with "- [ ] " or "TODO: " to extract them as tasks.';
        setNotice(msg);
        toast.info("No new action items found", { description: msg });
      }
    } catch (err) {
      const msg = extractApiErrorMessage(err, "Could not extract tasks.");
      setError(msg);
      toast.error("Extraction failed", { description: msg });
    } finally {
      setExtracting(false);
    }
  };

  const detectedCount = countDetectedActionLines(content);
  const syncedTaskCount = countSyncedTaskMarkers(content);
  const wordCount = useMemo(() => {
    const clean = stripTaskSyncMarkers(content);
    return clean ? clean.split(/\s+/).filter(Boolean).length : 0;
  }, [content]);

  return (
    <div className="space-y-6">
      <ScrollReveal immediate yOffset={10}>
        <div className="flex flex-col gap-4 border-b border-line pb-5 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-ink sm:text-[26px]">
              Notes
            </h1>
            <p className="mt-1 text-sm text-ink-secondary">
              Capture meeting notes and turn{" "}
              <code className="rounded bg-subtle px-1 py-0.5 font-mono text-xs text-ink">
                - [ ]
              </code>{" "}
              or{" "}
              <code className="rounded bg-subtle px-1 py-0.5 font-mono text-xs text-ink">
                TODO:
              </code>{" "}
              lines into synced tasks.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setAiBreakdownOpen(true)}
            >
              <Sparkles
                className="h-4 w-4 text-brand"
                aria-hidden="true"
              />
              AI Break Down Note
            </Button>
            <Button size="sm" variant="accent" onClick={handleCreateNote}>
              <Plus className="h-4 w-4" aria-hidden="true" />
              New note
            </Button>
          </div>
        </div>
      </ScrollReveal>

      {error && <ErrorBanner message={error} onRetry={loadNotes} />}
      <AnimatePresence>
        {notice && (
          <motion.div
            key={notice}
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={{ duration: 0.2, ease: FOCUS_EASE }}
            role="status"
            className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50/90 px-4 py-2.5 text-sm font-medium text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/35 dark:text-emerald-200"
          >
            <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{notice}</span>
          </motion.div>
        )}
      </AnimatePresence>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Sidebar List */}
        <ScrollReveal immediate delay={0.04} className="space-y-3 lg:col-span-4">
          <div className="relative">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-muted"
              aria-hidden="true"
            />
            <label htmlFor="notes-search" className="sr-only">
              Search notes
            </label>
            <input
              id="notes-search"
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search notes…"
              className="min-h-[40px] w-full rounded-lg border border-line-strong bg-surface pl-9 pr-3 text-sm text-ink placeholder:text-ink-muted focus:border-teal-600 focus:outline-none focus:ring-2 focus:ring-teal-600/15 dark:focus:border-teal-400"
            />
          </div>

          {loading ? (
            <div className="surface-card rounded-xl p-4 text-sm text-ink-muted">
              Loading notes…
            </div>
          ) : notes.length === 0 ? (
            <EmptyState
              title="No notes yet"
              description="Create a note to capture ideas, meeting summaries, or project plans."
              action={
                <Button size="sm" onClick={handleCreateNote}>
                  Create first note
                </Button>
              }
            />
          ) : (
            <div className="surface-card divide-y divide-line overflow-hidden rounded-xl">
              <AnimatePresence initial={false}>
                {notes.map((note, idx) => {
                  const active = note.id === selectedId;
                  return (
                    <ListRowMotion
                      key={note.id}
                      delay={Math.min(idx * 0.04, 0.2)}
                      className={`relative flex items-start justify-between gap-2 px-3.5 py-3 transition-colors ${
                        active ? "" : "hover:bg-surface-hover/70"
                      }`}
                    >
                      {active && (
                        <motion.span
                          layoutId="notes-active-item-bg"
                          transition={SPRING_TAB}
                          aria-hidden="true"
                          className="pointer-events-none absolute inset-0 bg-teal-50/75 dark:bg-teal-950/35"
                        />
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          applySelectedNote(note);
                          setNotice(null);
                        }}
                        className="relative z-10 min-w-0 flex-1 cursor-pointer text-left focus-visible:outline-none"
                      >
                        <p className="truncate text-sm font-medium text-ink">
                          {note.title}
                        </p>
                        <p className="mt-0.5 truncate text-xs text-ink-secondary">
                          {stripTaskSyncMarkers(note.content) || "Empty note"}
                        </p>
                        <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-[11px] tabular-nums text-ink-muted">
                          <span>
                            {new Date(note.updatedAt).toLocaleDateString()}
                            {note.category ? ` · ${note.category.name}` : ""}
                          </span>
                          {countSyncedTaskMarkers(note.content) > 0 && (
                            <span className="inline-flex items-center gap-1 font-sans text-[11px] font-medium text-brand">
                              <Link2 className="h-3 w-3" aria-hidden="true" />
                              {countSyncedTaskMarkers(note.content)} synced
                            </span>
                          )}
                        </div>
                      </button>

                      <button
                        type="button"
                        onClick={() => handleTogglePin(note)}
                        aria-label={
                          note.isPinned
                            ? `Unpin "${note.title}"`
                            : `Pin "${note.title}"`
                        }
                        className={`relative z-10 flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-md transition-colors ${
                          note.isPinned
                            ? "text-brand"
                            : "text-ink-muted hover:bg-surface-hover hover:text-ink"
                        }`}
                      >
                        <Pin className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </ListRowMotion>
                  );
                })}
              </AnimatePresence>
            </div>
          )}
        </ScrollReveal>

        {/* Editor Panel */}
        <ScrollReveal immediate delay={0.08} className="lg:col-span-8">
          <AnimatePresence mode="wait">
            {selectedNote ? (
              <motion.div
                key={selectedNote.id}
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={{ duration: 0.2, ease: FOCUS_EASE }}
                className="surface-card space-y-4 rounded-xl p-5 sm:p-6"
              >
                <div className="flex flex-col gap-3 border-b border-line pb-4 sm:flex-row sm:items-center sm:justify-between">
                  <label htmlFor="note-title-input" className="sr-only">
                    Note title
                  </label>
                  <input
                    id="note-title-input"
                    type="text"
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder="Note title"
                    className="flex-1 bg-transparent text-xl font-bold tracking-tight text-ink placeholder:text-ink-muted focus:outline-none"
                  />

                  <div className="flex flex-wrap items-center gap-2">
                    {syncedTaskCount > 0 && (
                      <button
                        type="button"
                        onClick={() => navigate("/tasks")}
                        data-testid="note-synced-tasks-badge"
                        className="inline-flex min-h-[32px] cursor-pointer items-center gap-1.5 rounded-lg border border-teal-200 bg-teal-50/80 px-2.5 text-xs font-medium text-teal-800 transition-colors hover:bg-teal-100 dark:border-teal-900/60 dark:bg-teal-950/40 dark:text-teal-300 dark:hover:bg-teal-950/70"
                      >
                        <Link2 className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Synced with Tasks ({syncedTaskCount})</span>
                      </button>
                    )}

                    <div
                      role="tablist"
                      aria-label="Editor view mode"
                      className="inline-flex rounded-lg border border-line bg-subtle p-0.5"
                    >
                      <button
                        type="button"
                        role="tab"
                        aria-selected={editorView === "write"}
                        onClick={() => setEditorView("write")}
                        className={`inline-flex min-h-[30px] cursor-pointer items-center gap-1 rounded-md px-2.5 text-xs font-medium transition-colors ${
                          editorView === "write"
                            ? "bg-surface text-ink shadow-2xs"
                            : "text-ink-secondary hover:text-ink"
                        }`}
                      >
                        <Pencil className="h-3 w-3" aria-hidden="true" />
                        Write
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={editorView === "preview"}
                        onClick={() => setEditorView("preview")}
                        data-testid="note-preview-tab"
                        className={`inline-flex min-h-[30px] cursor-pointer items-center gap-1 rounded-md px-2.5 text-xs font-medium transition-colors ${
                          editorView === "preview"
                            ? "bg-surface text-ink shadow-2xs"
                            : "text-ink-secondary hover:text-ink"
                        }`}
                      >
                        <Eye className="h-3 w-3" aria-hidden="true" />
                        Preview
                      </button>
                    </div>

                    <select
                      aria-label="Note category"
                      value={categoryId}
                      onChange={(e) => setCategoryId(e.target.value)}
                      className="min-h-[36px] rounded-lg border border-line-strong bg-surface px-2.5 text-xs font-medium text-ink-secondary focus:border-teal-600 focus:outline-none dark:focus:border-teal-400"
                    >
                      <option value="">No category</option>
                      {categories.map((cat) => (
                        <option key={cat.id} value={cat.id}>
                          {cat.name}
                        </option>
                      ))}
                    </select>

                    <Button size="sm" loading={saving} onClick={handleSave}>
                      <Save className="h-3.5 w-3.5" aria-hidden="true" />
                      Save
                    </Button>
                  </div>
                </div>

                {editorView === "write" ? (
                  <div className="space-y-2">
                    <label htmlFor="note-content-input" className="sr-only">
                      Note content
                    </label>
                    <textarea
                      id="note-content-input"
                      rows={13}
                      value={content}
                      onChange={(e) => setContent(e.target.value)}
                      placeholder={
                        'Write notes here…\n\nTip: Lines starting with "- [ ] " or "TODO: " can be extracted and kept bidirectionally synced with Tasks.'
                      }
                      className="w-full resize-y rounded-lg border border-line bg-subtle/60 p-4 font-sans text-sm leading-6 text-ink placeholder:text-ink-muted focus:border-teal-600 focus:bg-surface focus:outline-none focus:ring-2 focus:ring-teal-600/15 dark:focus:border-teal-400"
                    />
                    <div className="flex items-center justify-between font-mono text-[11px] tabular-nums text-ink-muted">
                      <span>
                        {wordCount} {wordCount === 1 ? "word" : "words"}
                      </span>
                      <span>
                        {detectedCount > 0
                          ? `${detectedCount} unsynced action ${detectedCount === 1 ? "line" : "lines"}`
                          : "Use - [ ] or TODO: for task sync"}
                      </span>
                    </div>
                  </div>
                ) : (
                  <div
                    data-testid="note-clean-preview"
                    className="min-h-[320px] space-y-2 rounded-lg border border-line bg-subtle/50 p-4 text-sm leading-6 text-ink"
                  >
                    {content.trim() ? (
                      content.split(/\r?\n/).map((line, i) => {
                        const checkboxMatch = line.match(
                          /^\s*[-*+]\s+\[([ xX])\]\s+(.*)$/,
                        );
                        const isSyncedLine = hasTaskSyncMarker(line);
                        const cleanLine = stripTaskSyncMarkers(line);

                        if (checkboxMatch) {
                          const checked = checkboxMatch[1].toLowerCase() === "x";
                          const label = stripTaskSyncMarkers(checkboxMatch[2]);
                          return (
                            <div
                              key={i}
                              className="flex items-center gap-2.5 py-0.5"
                            >
                              <span
                                aria-hidden="true"
                                className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border text-[10px] ${
                                  checked
                                    ? "border-teal-600 bg-teal-600 text-white dark:border-teal-500 dark:bg-teal-500 dark:text-slate-950"
                                    : "border-line-strong bg-surface"
                                }`}
                              >
                                {checked ? "✓" : ""}
                              </span>
                              <span
                                className={
                                  checked
                                    ? "text-ink-muted line-through"
                                    : "text-ink"
                                }
                              >
                                {label}
                              </span>
                              {isSyncedLine && (
                                <span className="ml-auto inline-flex items-center gap-1 font-mono text-[11px] font-medium text-brand">
                                  <Link2 className="h-3 w-3" aria-hidden="true" />
                                  Synced
                                </span>
                              )}
                            </div>
                          );
                        }

                        if (!cleanLine) {
                          return <div key={i} className="h-2" />;
                        }

                        return (
                          <p key={i} className="whitespace-pre-wrap text-ink">
                            {cleanLine}
                          </p>
                        );
                      })
                    ) : (
                      <p className="text-ink-muted">Nothing written yet.</p>
                    )}
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      variant="secondary"
                      size="sm"
                      loading={extracting}
                      onClick={handleExtractTasks}
                    >
                      <ListPlus className="h-4 w-4" aria-hidden="true" />
                      Extract tasks{" "}
                      {detectedCount > 0 ? `(${detectedCount} detected)` : ""}
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => setAiBreakdownOpen(true)}
                    >
                      <Sparkles
                        className="h-4 w-4 text-brand"
                        aria-hidden="true"
                      />
                      AI Break Down Note
                    </Button>
                  </div>

                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => handleDelete(selectedNote)}
                    className="text-rose-600 hover:bg-rose-50 hover:text-rose-700 dark:text-rose-400 dark:hover:bg-rose-950/40"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    Delete note
                  </Button>
                </div>
              </motion.div>
            ) : (
              <motion.div
                key="notes-empty-editor"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.18, ease: FOCUS_EASE }}
              >
                <EmptyState
                  title="Select or create a note"
                  description="Choose a note from the list or start a new one to write and extract tasks."
                />
              </motion.div>
            )}
          </AnimatePresence>
        </ScrollReveal>
      </div>

      <AiUniversalBreakdownModal
        open={aiBreakdownOpen}
        onClose={() => setAiBreakdownOpen(false)}
        contextType="note"
        initialPrompt={[title.trim(), content.trim()].filter(Boolean).join("\n\n")}
        onCreateTasks={(count) => {
          const msg = `Created ${count} ${count === 1 ? "task" : "tasks"} from your AI note breakdown.`;
          setNotice(msg);
          toast.success("AI note breakdown added", {
            description: msg,
            action: {
              label: "Open tasks",
              onClick: () => navigate("/tasks"),
            },
          });
        }}
      />
    </div>
  );
}
