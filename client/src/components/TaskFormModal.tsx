import { useRef, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { AnimatePresence, motion } from "framer-motion";
import {
  Bell,
  Calendar,
  CalendarPlus,
  Download,
  ExternalLink,
  FolderPlus,
  Mail,
  Paperclip,
  Plus,
  ShieldCheck,
  Timer,
  X,
} from "lucide-react";
import {
  taskFormSchema,
  type TaskFormValues,
} from "../features/tasks/validation";
import type {
  Category,
  CreateTaskPayload,
  Tag,
  Task,
  TaskAttachment,
} from "../features/tasks/types";
import { taskService } from "../features/tasks/services/taskService";
import { formatDateInputValue } from "../utils/dates";
import { buildGoogleCalendarEventUrl } from "../utils/googleCalendar";
import { notifyCategoriesChanged } from "../utils/shortcuts";
import {
  ATTACHMENT_ACCEPT,
  formatBytes,
  MAX_ATTACHMENTS_PER_TASK,
  triggerBlobDownload,
  triggerUrlDownload,
  validateAttachmentFile,
} from "../utils/attachments";
import { Modal } from "./ui/Modal";
import { Button } from "./ui/Button";
import { InputField, SelectField, TextAreaField } from "./ui/FormFields";
import { ErrorBanner } from "./ui/States";
import { PitfallsEditor } from "./PitfallsEditor";
import { extractApiErrorMessage } from "../lib/api";
import { useToast } from "../context/toastContextValue";
import { FOCUS_EASE, TACTILE_TAP } from "./motion/motionTokens";

const TASK_COLORS = [
  { hex: "#0F766E", label: "Pine Teal" },
  { hex: "#16A34A", label: "Emerald" },
  { hex: "#D97706", label: "Amber" },
  { hex: "#DC2626", label: "Crimson" },
  { hex: "#6D28D9", label: "Plum" },
  { hex: "#3F3F46", label: "Obsidian" },
];

const CATEGORY_SWATCHES = [
  "#0F766E",
  "#16A34A",
  "#D97706",
  "#DC2626",
  "#6D28D9",
  "#3F3F46",
];

function toDateTimeLocalValue(iso: string | null | undefined): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function buildPresetDateTimeLocal(
  preset: "15m" | "1h" | "tomorrow9",
  dueDateValue?: string,
): string {
  const now = new Date();
  let target: Date;

  if (preset === "tomorrow9") {
    target = new Date(now);
    target.setDate(target.getDate() + 1);
    target.setHours(9, 0, 0, 0);
  } else {
    const offsetMinutes = preset === "15m" ? 15 : 60;
    if (dueDateValue && /^\d{4}-\d{2}-\d{2}$/.test(dueDateValue)) {
      const [y, m, d] = dueDateValue.split("-").map(Number);
      const dueRef = new Date(y!, (m ?? 1) - 1, d!, 17, 0, 0, 0);
      if (dueRef.getTime() > now.getTime() + offsetMinutes * 60 * 1000) {
        target = new Date(dueRef.getTime() - offsetMinutes * 60 * 1000);
      } else {
        target = new Date(now.getTime() + offsetMinutes * 60 * 1000);
      }
    } else {
      target = new Date(now.getTime() + offsetMinutes * 60 * 1000);
    }
  }

  return toDateTimeLocalValue(target.toISOString());
}

interface TaskFormModalProps {
  open: boolean;
  onClose: () => void;
  task?: Task | null;
  categories: Category[];
  tags: Tag[];
  onSave: (
    payload: CreateTaskPayload,
    taskId?: string,
  ) => Promise<Task | void>;
  onSaveAndFocus?: (savedTask: Task) => void;
  onAttachmentsChanged?: () => Promise<void> | void;
  onCategoryCreated?: (category: Category) => void;
}

interface PendingAttachment {
  key: string;
  file: File;
}

export function TaskFormModal({
  open,
  onClose,
  task,
  categories,
  tags,
  onSave,
  onSaveAndFocus,
  onAttachmentsChanged,
  onCategoryCreated,
}: TaskFormModalProps) {
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={task ? "Edit task" : "Create task"}
      description={
        task
          ? "Update details, color, optional reminders, or mistakes to avoid."
          : "Capture a concrete action item with optional timing, reminders, and guardrails."
      }
      maxWidthClass="max-w-xl"
    >
      {open ? (
        <TaskFormBody
          key={task?.id ?? "new-task"}
          onClose={onClose}
          task={task}
          categories={categories}
          tags={tags}
          onSave={onSave}
          onSaveAndFocus={onSaveAndFocus}
          onAttachmentsChanged={onAttachmentsChanged}
          onCategoryCreated={onCategoryCreated}
        />
      ) : null}
    </Modal>
  );
}

function TaskFormBody({
  onClose,
  task,
  categories,
  tags,
  onSave,
  onSaveAndFocus,
  onAttachmentsChanged,
  onCategoryCreated,
}: Omit<TaskFormModalProps, "open">) {
  const toast = useToast();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [localCreatedCategories, setLocalCreatedCategories] = useState<
    Category[]
  >([]);
  const [creatingCategoryOpen, setCreatingCategoryOpen] = useState(false);
  const [newCategoryName, setNewCategoryName] = useState("");
  const [newCategoryColor, setNewCategoryColor] = useState(CATEGORY_SWATCHES[0]!);
  const [creatingCategoryBusy, setCreatingCategoryBusy] = useState(false);
  const [inlineCategoryError, setInlineCategoryError] = useState<string | null>(
    null,
  );

  const [selectedTagIds, setSelectedTagIds] = useState<string[]>(
    () => task?.tags.map((t) => t.id) ?? [],
  );
  const [pitfallsToAvoid, setPitfallsToAvoid] = useState<string[]>(
    () => task?.pitfallsToAvoid ?? [],
  );
  const [emailReminderOptIn, setEmailReminderOptIn] = useState<boolean>(
    () => Boolean(task?.emailReminderOptIn),
  );
  const [calendarReminderOptIn, setCalendarReminderOptIn] = useState<boolean>(
    () => Boolean(task?.calendarReminderOptIn),
  );
  const [permissionDismissed, setPermissionDismissed] = useState<boolean>(false);
  const [downloadingIcs, setDownloadingIcs] = useState(false);

  const [existingAttachments, setExistingAttachments] = useState<
    TaskAttachment[]
  >(() => task?.attachments ?? []);
  const [pendingAttachments, setPendingAttachments] = useState<
    PendingAttachment[]
  >([]);
  const [attachmentError, setAttachmentError] = useState<string | null>(null);
  const [removingAttachmentId, setRemovingAttachmentId] = useState<
    string | null
  >(null);
  const [uploadProgressMap, setUploadProgressMap] = useState<
    Record<string, number>
  >({});
  const [submitError, setSubmitError] = useState<string | null>(null);

  const mergedCategories = [
    ...categories,
    ...localCreatedCategories.filter(
      (localCat) => !categories.some((existing) => existing.id === localCat.id),
    ),
  ];

  const {
    register,
    handleSubmit,
    control,
    setValue,
    formState: { errors, isSubmitting },
  } = useForm<TaskFormValues>({
    resolver: zodResolver(taskFormSchema),
    defaultValues: task
      ? {
          title: task.title,
          description: task.description ?? "",
          priority: task.priority,
          status: task.status,
          color: task.color || "#0F766E",
          dueDate: formatDateInputValue(task.dueDate),
          reminderAt: toDateTimeLocalValue(task.reminderAt ?? task.reminderTime),
          categoryId: task.categoryId ?? "",
          estimatedMinutes: task.estimatedMinutes
            ? String(task.estimatedMinutes)
            : "",
          isImportant: task.isImportant,
        }
      : {
          title: "",
          description: "",
          priority: "MEDIUM",
          status: "TODO",
          color: "#0F766E",
          dueDate: "",
          reminderAt: "",
          categoryId: "",
          estimatedMinutes: "",
          isImportant: false,
        },
  });

  const watchedTitle = useWatch({ control, name: "title" });
  const watchedDescription = useWatch({ control, name: "description" });
  const watchedPriority = useWatch({ control, name: "priority" });
  const selectedColor = useWatch({ control, name: "color" });
  const watchedDueDate = useWatch({ control, name: "dueDate" });
  const watchedReminderAt = useWatch({ control, name: "reminderAt" });
  const watchedEstimatedMinutes = useWatch({ control, name: "estimatedMinutes" });

  const hasReminderDate = Boolean(watchedReminderAt?.trim());
  const needsReminderPermission =
    hasReminderDate &&
    !emailReminderOptIn &&
    !calendarReminderOptIn &&
    !permissionDismissed;

  const googleCalendarUrl = buildGoogleCalendarEventUrl(
    {
      taskId: task?.id,
      title: watchedTitle || task?.title || "FocusFlow Session",
      description: watchedDescription || task?.description,
      priority: watchedPriority || task?.priority,
      dueDate: watchedDueDate || null,
      reminderAt: watchedReminderAt || null,
      estimatedMinutes: watchedEstimatedMinutes
        ? Number.parseInt(watchedEstimatedMinutes, 10)
        : task?.estimatedMinutes,
      pitfallsToAvoid,
    },
    {
      appOrigin:
        typeof window !== "undefined" ? window.location.origin : undefined,
    },
  );

  const totalAttachments =
    existingAttachments.length + pendingAttachments.length;
  const remainingSlots = Math.max(
    0,
    MAX_ATTACHMENTS_PER_TASK - totalAttachments,
  );

  const toggleTag = (id: string) => {
    setSelectedTagIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  };

  const applyReminderPreset = (preset: "15m" | "1h" | "tomorrow9") => {
    const formatted = buildPresetDateTimeLocal(preset, watchedDueDate);
    setValue("reminderAt", formatted, { shouldDirty: true });
    setPermissionDismissed(false);
  };

  const handleCreateInlineCategory = async () => {
    const trimmed = newCategoryName.trim();
    if (!trimmed) {
      setInlineCategoryError("Enter a category name.");
      return;
    }
    setInlineCategoryError(null);
    setCreatingCategoryBusy(true);
    try {
      const created = await taskService.createCategory(
        trimmed,
        newCategoryColor,
      );
      setLocalCreatedCategories((prev) => [...prev, created]);
      setValue("categoryId", created.id, { shouldDirty: true });
      setNewCategoryName("");
      setCreatingCategoryOpen(false);
      onCategoryCreated?.(created);
      notifyCategoriesChanged();
      toast.success("Category created", {
        description: `"${created.name}" selected for this task.`,
      });
    } catch (err) {
      setInlineCategoryError(
        extractApiErrorMessage(err, "Could not create category."),
      );
    } finally {
      setCreatingCategoryBusy(false);
    }
  };

  const handleDownloadIcs = async () => {
    if (!task) return;
    setDownloadingIcs(true);
    try {
      const blob = await taskService.downloadInviteIcs(task.id);
      const slug =
        task.title
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-+|-+$/g, "")
          .slice(0, 40) || "focusflow-task";
      triggerBlobDownload(blob, `${slug}.ics`);
      toast.success("Calendar invite downloaded", {
        description: "Import the .ics file into Google, Apple, or Outlook Calendar.",
      });
    } catch (err) {
      toast.error("Could not download calendar invite", {
        description: extractApiErrorMessage(err),
      });
    } finally {
      setDownloadingIcs(false);
    }
  };

  const handleFileSelection = (e: React.ChangeEvent<HTMLInputElement>) => {
    setAttachmentError(null);
    const files = Array.from(e.target.files ?? []);
    e.target.value = "";
    if (files.length === 0) return;

    if (files.length > remainingSlots) {
      setAttachmentError(
        `You can attach up to ${MAX_ATTACHMENTS_PER_TASK} files (max 15 MB each) per task.`,
      );
    }

    const accepted: PendingAttachment[] = [];
    for (const file of files.slice(0, remainingSlots)) {
      const validationError = validateAttachmentFile(file);
      if (validationError) {
        setAttachmentError(validationError);
        continue;
      }
      accepted.push({
        key: `${file.name}-${file.size}-${Date.now()}-${Math.random()}`,
        file,
      });
    }

    if (accepted.length > 0) {
      setPendingAttachments((prev) => [...prev, ...accepted]);
    }
  };

  const handleRemoveExistingAttachment = async (attachment: TaskAttachment) => {
    if (!task) return;
    setAttachmentError(null);
    setRemovingAttachmentId(attachment.id);
    try {
      await taskService.deleteAttachment(task.id, attachment.id);
      setExistingAttachments((prev) =>
        prev.filter((item) => item.id !== attachment.id),
      );
      toast.info("Attachment removed", { description: attachment.fileName });
      await onAttachmentsChanged?.();
    } catch (err) {
      const msg = extractApiErrorMessage(err, "Could not remove attachment.");
      setAttachmentError(msg);
      toast.error("Could not remove attachment", { description: msg });
    } finally {
      setRemovingAttachmentId(null);
    }
  };

  const handleDownloadExistingAttachment = async (
    attachment: TaskAttachment,
  ) => {
    if (!task) return;
    setAttachmentError(null);
    try {
      const result = await taskService.downloadAttachment(
        task.id,
        attachment.id,
      );
      if (result.kind === "url") {
        triggerUrlDownload(result.url, attachment.fileName);
      } else {
        triggerBlobDownload(result.blob, attachment.fileName);
      }
      toast.info("Download started", { description: attachment.fileName });
    } catch (err) {
      const msg = extractApiErrorMessage(err, "Could not download attachment.");
      setAttachmentError(msg);
      toast.error("Download failed", { description: msg });
    }
  };

  const submitTask = async (values: TaskFormValues, launchFocus: boolean) => {
    setSubmitError(null);
    setAttachmentError(null);
    const parsedMinutes =
      values.estimatedMinutes && values.estimatedMinutes.trim() !== ""
        ? Number.parseInt(values.estimatedMinutes, 10)
        : null;

    if (
      parsedMinutes !== null &&
      (Number.isNaN(parsedMinutes) || parsedMinutes < 1 || parsedMinutes > 1440)
    ) {
      setSubmitError("Estimated minutes must be between 1 and 1440.");
      return;
    }

    let reminderIso: string | null = null;
    if (values.reminderAt && values.reminderAt.trim() !== "") {
      const parsedReminder = new Date(values.reminderAt);
      if (Number.isNaN(parsedReminder.getTime())) {
        setSubmitError("Please pick a valid reminder date and time.");
        return;
      }
      reminderIso = parsedReminder.toISOString();
    }

    const derivedPomodoros =
      parsedMinutes !== null
        ? Math.max(1, Math.min(20, Math.round(parsedMinutes / 25)))
        : undefined;

    try {
      const savedTask = await onSave(
        {
          title: values.title.trim(),
          description: values.description?.trim() || null,
          priority: values.priority,
          status: values.status,
          color: values.color || "#0F766E",
          dueDate: values.dueDate ? values.dueDate : null,
          reminderAt: reminderIso,
          emailReminderOptIn: reminderIso ? emailReminderOptIn : false,
          calendarReminderOptIn: reminderIso ? calendarReminderOptIn : false,
          pitfallsToAvoid,
          categoryId: values.categoryId || null,
          estimatedMinutes: parsedMinutes,
          ...(derivedPomodoros !== undefined
            ? { estimatedPomodoros: derivedPomodoros }
            : {}),
          isImportant: Boolean(values.isImportant),
          tagIds: selectedTagIds,
        },
        task?.id,
      );

      const targetTaskId = savedTask?.id ?? task?.id;
      if (targetTaskId && pendingAttachments.length > 0) {
        for (const pending of pendingAttachments) {
          setUploadProgressMap((prev) => ({ ...prev, [pending.key]: 1 }));
          await taskService.uploadAttachmentPresigned(
            targetTaskId,
            pending.file,
            (pct) => {
              setUploadProgressMap((prev) => ({ ...prev, [pending.key]: pct }));
            },
          );
        }
        setUploadProgressMap({});
        await onAttachmentsChanged?.();
      }

      onClose();
      if (launchFocus && savedTask && onSaveAndFocus) {
        onSaveAndFocus(savedTask);
      }
    } catch (error) {
      setSubmitError(extractApiErrorMessage(error, "Could not save task."));
    }
  };

  return (
    <form
      onSubmit={handleSubmit((values) => submitTask(values, false))}
      className="space-y-4"
      noValidate
    >
      {submitError && <ErrorBanner message={submitError} />}

      <InputField
        label="Title"
        placeholder="Draft Q4 roadmap milestones"
        autoFocus={!task}
        error={errors.title?.message}
        {...register("title")}
      />

      <TextAreaField
        label="Description (optional)"
        rows={2}
        placeholder="Add context, acceptance criteria, or notes…"
        error={errors.description?.message}
        {...register("description")}
      />

      {/* Task Color Picker */}
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium text-zinc-700 dark:text-zinc-200">
          Task color
        </legend>
        <div className="flex flex-wrap items-center gap-2.5">
          {TASK_COLORS.map((swatch) => {
            const active = selectedColor === swatch.hex;
            return (
              <motion.button
                key={swatch.hex}
                type="button"
                whileTap={TACTILE_TAP}
                onClick={() => setValue("color", swatch.hex)}
                aria-label={`Select task color ${swatch.label}`}
                aria-pressed={active}
                className={`h-7 w-7 cursor-pointer rounded-full transition-transform ${
                  active
                    ? "ring-2 ring-zinc-900 ring-offset-2 dark:ring-zinc-100 dark:ring-offset-zinc-900"
                    : "hover:scale-105"
                }`}
                style={{ backgroundColor: swatch.hex }}
              />
            );
          })}
        </div>
      </fieldset>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <SelectField
          label="Priority"
          error={errors.priority?.message}
          {...register("priority")}
        >
          <option value="LOW">Low</option>
          <option value="MEDIUM">Medium</option>
          <option value="HIGH">High</option>
        </SelectField>

        <SelectField
          label="Status"
          error={errors.status?.message}
          {...register("status")}
        >
          <option value="TODO">To do</option>
          <option value="IN_PROGRESS">In progress</option>
          <option value="COMPLETED">Completed</option>
        </SelectField>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <InputField
          label="Due date (optional)"
          type="date"
          error={errors.dueDate?.message}
          {...register("dueDate")}
        />

        <InputField
          label="Time needed in minutes (optional)"
          type="number"
          min={1}
          max={1440}
          placeholder="Leave blank if flexible"
          error={errors.estimatedMinutes?.message}
          {...register("estimatedMinutes")}
        />
      </div>

      {/* Optional Smart Reminder & Calendar Controls */}
      <div className="space-y-3 rounded-lg border border-zinc-200 bg-zinc-50/80 p-3.5 dark:border-zinc-800 dark:bg-zinc-950/60">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-sm font-medium text-zinc-800 dark:text-zinc-200">
            <Bell
              className="h-3.5 w-3.5 text-teal-700 dark:text-teal-400"
              aria-hidden="true"
            />
            <span>Reminders &amp; calendar (optional)</span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <a
              href={googleCalendarUrl}
              target="_blank"
              rel="noopener noreferrer"
              data-testid="task-form-google-cal-link"
              className="inline-flex min-h-[32px] items-center gap-1.5 rounded-md border border-teal-200 bg-white px-2.5 text-xs font-medium text-teal-800 transition-colors hover:bg-teal-50 whitespace-nowrap dark:border-teal-900/70 dark:bg-zinc-900 dark:text-teal-300 dark:hover:bg-teal-950/50"
            >
              <Calendar className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Google Calendar</span>
              <ExternalLink className="h-3 w-3 opacity-70" aria-hidden="true" />
            </a>
            {task && (
              <motion.button
                type="button"
                whileTap={TACTILE_TAP}
                disabled={downloadingIcs}
                onClick={handleDownloadIcs}
                className="inline-flex min-h-[32px] cursor-pointer items-center gap-1.5 rounded-md border border-zinc-200 bg-white px-2.5 text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-100 disabled:opacity-50 whitespace-nowrap dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
              >
                <CalendarPlus className="h-3.5 w-3.5" aria-hidden="true" />
                <span>.ics file</span>
              </motion.button>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              { id: "15m", label: "15m before" },
              { id: "1h", label: "1h before" },
              { id: "tomorrow9", label: "Tomorrow 9:00 AM" },
            ] as const
          ).map((preset) => (
            <motion.button
              key={preset.id}
              type="button"
              whileTap={TACTILE_TAP}
              onClick={() => applyReminderPreset(preset.id)}
              className="cursor-pointer rounded-md border border-zinc-200 bg-white px-2.5 py-1 text-xs font-medium text-zinc-700 transition-colors hover:border-teal-400 hover:text-teal-800 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:border-teal-700 dark:hover:text-teal-300"
            >
              {preset.label}
            </motion.button>
          ))}
          {hasReminderDate && (
            <button
              type="button"
              onClick={() => {
                setValue("reminderAt", "");
                setEmailReminderOptIn(false);
                setCalendarReminderOptIn(false);
                setPermissionDismissed(false);
              }}
              className="cursor-pointer px-2 py-1 text-xs text-zinc-500 hover:text-red-600"
            >
              Clear
            </button>
          )}
        </div>

        <InputField
          label="Custom reminder date & time"
          type="datetime-local"
          error={errors.reminderAt?.message}
          {...register("reminderAt")}
        />

        {/* Explicit opt-in toggles for Email & Calendar reminders */}
        <div className="flex flex-wrap items-center gap-4 pt-0.5 text-xs text-zinc-700 dark:text-zinc-300">
          <label className="inline-flex cursor-pointer items-center gap-2">
            <input
              type="checkbox"
              checked={emailReminderOptIn}
              onChange={(e) => {
                setEmailReminderOptIn(e.target.checked);
                if (e.target.checked && !hasReminderDate) {
                  applyReminderPreset("15m");
                }
              }}
              className="h-4 w-4 rounded border-zinc-300 text-teal-700 focus:ring-teal-600"
            />
            <Mail
              className="h-3.5 w-3.5 text-zinc-500 dark:text-zinc-400"
              aria-hidden="true"
            />
            <span>Send email reminder</span>
          </label>
          <label className="inline-flex cursor-pointer items-center gap-2">
            <input
              type="checkbox"
              checked={calendarReminderOptIn}
              onChange={(e) => {
                setCalendarReminderOptIn(e.target.checked);
                if (e.target.checked && !hasReminderDate) {
                  applyReminderPreset("15m");
                }
              }}
              className="h-4 w-4 rounded border-zinc-300 text-teal-700 focus:ring-teal-600"
            />
            <Calendar
              className="h-3.5 w-3.5 text-zinc-500 dark:text-zinc-400"
              aria-hidden="true"
            />
            <span>Include in calendar feed</span>
          </label>
        </div>

        {/* Permission prompt when user sets a reminder date without opting into delivery yet */}
        <AnimatePresence>
          {needsReminderPermission && (
            <motion.div
              initial={{ opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, height: 0 }}
              transition={{ duration: 0.18, ease: FOCUS_EASE }}
              role="region"
              aria-label="Reminder delivery permission"
              className="space-y-2 rounded-lg border border-teal-200 bg-white p-3 text-xs text-zinc-700 dark:border-teal-900/60 dark:bg-zinc-900 dark:text-zinc-200"
            >
              <div className="flex items-start gap-2">
                <ShieldCheck
                  className="mt-0.5 h-4 w-4 shrink-0 text-teal-700 dark:text-teal-400"
                  aria-hidden="true"
                />
                <p>
                  <span className="font-medium text-zinc-900 dark:text-zinc-100">
                    Permission to send reminders?
                  </span>{" "}
                  Reminders are strictly opt-in. Choose whether FocusFlow may send
                  you an email or calendar alert at this time.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 pl-6">
                <motion.button
                  type="button"
                  whileTap={TACTILE_TAP}
                  onClick={() => {
                    setEmailReminderOptIn(true);
                    setCalendarReminderOptIn(true);
                  }}
                  className="cursor-pointer rounded-md bg-teal-700 px-2.5 py-1 text-xs font-medium text-white hover:bg-teal-800 dark:bg-teal-600 dark:hover:bg-teal-500"
                >
                  Allow email &amp; calendar
                </motion.button>
                <motion.button
                  type="button"
                  whileTap={TACTILE_TAP}
                  onClick={() => {
                    setEmailReminderOptIn(true);
                  }}
                  className="cursor-pointer rounded-md border border-zinc-200 bg-white px-2.5 py-1 text-xs font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200"
                >
                  Email only
                </motion.button>
                <button
                  type="button"
                  onClick={() => setPermissionDismissed(true)}
                  className="cursor-pointer px-2 py-1 text-xs text-zinc-500 hover:text-zinc-800 dark:text-zinc-400"
                >
                  No thanks, keep silent
                </button>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {/* Previous Mistakes to Avoid Guardrail */}
      <PitfallsEditor
        items={pitfallsToAvoid}
        onChange={setPitfallsToAvoid}
        placeholder="e.g. Getting pulled into Slack before finishing the first draft…"
      />

      {/* Category Picker + Inline Category Creator */}
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-sm font-medium text-zinc-700 dark:text-zinc-200">
            Category (optional)
          </span>
          <button
            type="button"
            data-testid="toggle-inline-category-btn"
            onClick={() => {
              setCreatingCategoryOpen((prev) => !prev);
              setInlineCategoryError(null);
            }}
            className="inline-flex cursor-pointer items-center gap-1 text-xs font-medium text-teal-700 hover:text-teal-800 dark:text-teal-400 dark:hover:text-teal-300"
          >
            <FolderPlus className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{creatingCategoryOpen ? "Cancel" : "New category"}</span>
          </button>
        </div>

        <select
          aria-label="Category (optional)"
          className={`block min-h-[40px] w-full rounded-lg border bg-white px-3 py-2 text-sm text-zinc-900 transition-colors focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-600/20 dark:bg-zinc-900 dark:text-zinc-100 dark:focus:border-teal-500 ${
            errors.categoryId
              ? "border-red-500 dark:border-red-500"
              : "border-zinc-300 dark:border-zinc-700"
          }`}
          {...register("categoryId")}
        >
          <option value="">No category</option>
          {mergedCategories.map((cat) => (
            <option key={cat.id} value={cat.id}>
              {cat.name}
            </option>
          ))}
        </select>
        {errors.categoryId?.message && (
          <p role="alert" className="text-xs font-medium text-red-600 dark:text-red-400">
            {errors.categoryId.message}
          </p>
        )}

        <AnimatePresence initial={false}>
          {creatingCategoryOpen && (
            <motion.div
              initial={{ opacity: 0, y: -4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              transition={{ duration: 0.16, ease: FOCUS_EASE }}
              className="space-y-2.5 rounded-lg border border-zinc-200 bg-zinc-50/90 p-3 dark:border-zinc-800 dark:bg-zinc-950/70"
            >
              <div className="flex flex-col gap-2 sm:flex-row">
                <label htmlFor="inline-category-name" className="sr-only">
                  New category name
                </label>
                <input
                  id="inline-category-name"
                  type="text"
                  data-testid="inline-category-name-input"
                  value={newCategoryName}
                  onChange={(e) => {
                    setNewCategoryName(e.target.value);
                    if (inlineCategoryError) setInlineCategoryError(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      void handleCreateInlineCategory();
                    }
                  }}
                  placeholder="e.g. Deep Work, Product, Research"
                  className="min-h-[36px] flex-1 rounded-lg border border-zinc-300 bg-white px-3 text-xs text-zinc-900 placeholder:text-zinc-400 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-600/20 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
                />
                <Button
                  type="button"
                  size="sm"
                  loading={creatingCategoryBusy}
                  data-testid="inline-category-submit-btn"
                  onClick={() => void handleCreateInlineCategory()}
                >
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  Create &amp; select
                </Button>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="text-[11px] text-zinc-500 dark:text-zinc-400">
                    Color
                  </span>
                  {CATEGORY_SWATCHES.map((hex) => (
                    <button
                      key={hex}
                      type="button"
                      onClick={() => setNewCategoryColor(hex)}
                      aria-label={`Select new category color ${hex}`}
                      aria-pressed={newCategoryColor === hex}
                      className={`h-5 w-5 cursor-pointer rounded-full transition-transform ${
                        newCategoryColor === hex
                          ? "ring-2 ring-zinc-900 ring-offset-2 dark:ring-zinc-100 dark:ring-offset-zinc-950"
                          : "hover:scale-105"
                      }`}
                      style={{ backgroundColor: hex }}
                    />
                  ))}
                </div>
                {inlineCategoryError && (
                  <span
                    role="alert"
                    className="text-xs font-medium text-red-600 dark:text-red-400"
                  >
                    {inlineCategoryError}
                  </span>
                )}
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {tags.length > 0 && (
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium text-zinc-700 dark:text-zinc-200">
            Tags
          </legend>
          <div className="flex flex-wrap gap-2">
            {tags.map((tag) => {
              const active = selectedTagIds.includes(tag.id);
              return (
                <button
                  key={tag.id}
                  type="button"
                  onClick={() => toggleTag(tag.id)}
                  aria-pressed={active}
                  className={`min-h-[34px] rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${
                    active
                      ? "border-teal-700 bg-teal-50 text-teal-800 dark:border-teal-500 dark:bg-teal-950/60 dark:text-teal-300"
                      : "border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
                  }`}
                >
                  #{tag.name}
                </button>
              );
            })}
          </div>
        </fieldset>
      )}

      {/* Direct-to-storage attachments (up to 5 files, <= 15 MB each) */}
      <div className="space-y-2 rounded-lg border border-zinc-200 bg-zinc-50/70 p-3 dark:border-zinc-800 dark:bg-zinc-950/60">
        <div className="flex items-center justify-between gap-2">
          <div>
            <p className="text-sm font-medium text-zinc-700 dark:text-zinc-200">
              Attachments{" "}
              <span className="font-mono text-xs font-normal tabular-nums text-zinc-500 dark:text-zinc-400">
                ({totalAttachments}/{MAX_ATTACHMENTS_PER_TASK})
              </span>
            </p>
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              Up to 5 files, 15 MB each (PDF, PNG, JPG, DOCX, XLSX, ZIP, TXT,
              MD, CSV, JSON).
            </p>
          </div>
          <input
            ref={fileInputRef}
            type="file"
            accept={ATTACHMENT_ACCEPT}
            multiple={remainingSlots > 1}
            onChange={handleFileSelection}
            aria-label="Choose attachment file"
            className="sr-only"
          />
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={remainingSlots === 0 || isSubmitting}
            onClick={() => fileInputRef.current?.click()}
          >
            <Paperclip className="h-3.5 w-3.5" aria-hidden="true" />
            Attach file
          </Button>
        </div>

        {attachmentError && (
          <p role="alert" className="text-xs text-red-600 dark:text-red-400">
            {attachmentError}
          </p>
        )}

        {(existingAttachments.length > 0 || pendingAttachments.length > 0) && (
          <ul className="space-y-1.5 pt-1">
            {existingAttachments.map((att) => (
              <li
                key={att.id}
                className="flex items-center justify-between gap-2 rounded-md border border-zinc-200 bg-white px-2.5 py-1.5 text-xs dark:border-zinc-800 dark:bg-zinc-900"
              >
                <span className="min-w-0 truncate font-medium text-zinc-700 dark:text-zinc-200">
                  {att.fileName}{" "}
                  <span className="font-mono font-normal tabular-nums text-zinc-400">
                    ({formatBytes(att.sizeBytes)})
                  </span>
                </span>
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    onClick={() => handleDownloadExistingAttachment(att)}
                    aria-label={`Download ${att.fileName}`}
                    className="flex h-7 w-7 items-center justify-center rounded text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
                  >
                    <Download className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    disabled={removingAttachmentId === att.id}
                    onClick={() => handleRemoveExistingAttachment(att)}
                    aria-label={`Remove ${att.fileName}`}
                    className="flex h-7 w-7 items-center justify-center rounded text-zinc-500 hover:bg-red-50 hover:text-red-600 dark:text-zinc-400 dark:hover:bg-red-950/40 dark:hover:text-red-400"
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
              </li>
            ))}
            {pendingAttachments.map((pending) => {
              const pct = uploadProgressMap[pending.key];
              return (
                <li
                  key={pending.key}
                  className="space-y-1.5 rounded-md border border-teal-200 bg-teal-50/50 px-2.5 py-1.5 text-xs dark:border-teal-900/60 dark:bg-teal-950/30"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="min-w-0 truncate font-medium text-zinc-800 dark:text-zinc-200">
                      {pending.file.name}{" "}
                      <span className="font-mono font-normal tabular-nums text-zinc-500 dark:text-zinc-400">
                        ({formatBytes(pending.file.size)} ·{" "}
                        {pct !== undefined ? `${pct}%` : "Ready"})
                      </span>
                    </span>
                    <button
                      type="button"
                      disabled={isSubmitting}
                      onClick={() =>
                        setPendingAttachments((prev) =>
                          prev.filter((item) => item.key !== pending.key),
                        )
                      }
                      aria-label={`Remove ${pending.file.name}`}
                      className="flex h-7 w-7 shrink-0 items-center justify-center rounded text-zinc-500 hover:bg-red-50 hover:text-red-600 disabled:opacity-50 dark:text-zinc-400 dark:hover:bg-red-950/40 dark:hover:text-red-400"
                    >
                      <X className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                  {pct !== undefined && (
                    <div
                      role="progressbar"
                      aria-valuenow={pct}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-label={`Uploading ${pending.file.name}`}
                      className="h-1.5 w-full overflow-hidden rounded-full bg-teal-200/70 dark:bg-teal-950"
                    >
                      <div
                        className="h-full bg-teal-700 transition-all duration-150 dark:bg-teal-500"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <label className="flex items-center gap-2.5 pt-1 text-sm text-zinc-700 dark:text-zinc-300">
        <input
          type="checkbox"
          className="h-4 w-4 rounded border-zinc-300 text-teal-700 focus:ring-teal-600"
          {...register("isImportant")}
        />
        <span>Mark as important</span>
      </label>

      <div className="flex flex-wrap items-center justify-end gap-2.5 border-t border-zinc-200 pt-4 dark:border-zinc-800">
        <Button variant="secondary" onClick={onClose}>
          Cancel
        </Button>
        {onSaveAndFocus && (
          <Button
            type="button"
            variant="secondary"
            loading={isSubmitting}
            onClick={handleSubmit((values) => submitTask(values, true))}
          >
            <Timer className="h-4 w-4" aria-hidden="true" />
            Save &amp; Focus
          </Button>
        )}
        <Button type="submit" loading={isSubmitting}>
          {task ? "Save changes" : "Create task"}
        </Button>
      </div>
    </form>
  );
}
