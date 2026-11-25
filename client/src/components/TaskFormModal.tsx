import { useRef, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { AnimatePresence, motion } from "framer-motion";
import {
  Bell,
  CalendarPlus,
  Download,
  Paperclip,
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
import {
  ATTACHMENT_ACCEPT,
  formatBytes,
  MAX_ATTACHMENTS_PER_TASK,
  readFileAsBase64,
  triggerBlobDownload,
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
  { hex: "#2563EB", label: "Blue" },
  { hex: "#0D9488", label: "Teal" },
  { hex: "#16A34A", label: "Green" },
  { hex: "#D97706", label: "Amber" },
  { hex: "#DC2626", label: "Red" },
  { hex: "#475569", label: "Slate" },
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
}: Omit<TaskFormModalProps, "open">) {
  const toast = useToast();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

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
  const [submitError, setSubmitError] = useState<string | null>(null);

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
          color: task.color || "#2563EB",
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
          color: "#2563EB",
          dueDate: "",
          reminderAt: "",
          categoryId: "",
          estimatedMinutes: "",
          isImportant: false,
        },
  });

  const selectedColor = useWatch({ control, name: "color" });
  const watchedDueDate = useWatch({ control, name: "dueDate" });
  const watchedReminderAt = useWatch({ control, name: "reminderAt" });

  const hasReminderDate = Boolean(watchedReminderAt?.trim());
  const needsReminderPermission =
    hasReminderDate &&
    !emailReminderOptIn &&
    !calendarReminderOptIn &&
    !permissionDismissed;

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
        `You can attach up to ${MAX_ATTACHMENTS_PER_TASK} small files per task.`,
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
      const blob = await taskService.downloadAttachment(task.id, attachment.id);
      triggerBlobDownload(blob, attachment.fileName);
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

    try {
      const savedTask = await onSave(
        {
          title: values.title.trim(),
          description: values.description?.trim() || null,
          priority: values.priority,
          status: values.status,
          color: values.color || "#2563EB",
          dueDate: values.dueDate ? values.dueDate : null,
          reminderAt: reminderIso,
          emailReminderOptIn: reminderIso ? emailReminderOptIn : false,
          calendarReminderOptIn: reminderIso ? calendarReminderOptIn : false,
          pitfallsToAvoid,
          categoryId: values.categoryId || null,
          estimatedMinutes: parsedMinutes,
          isImportant: Boolean(values.isImportant),
          tagIds: selectedTagIds,
        },
        task?.id,
      );

      const targetTaskId = savedTask?.id ?? task?.id;
      if (targetTaskId && pendingAttachments.length > 0) {
        for (const pending of pendingAttachments) {
          const dataBase64 = await readFileAsBase64(pending.file);
          await taskService.uploadAttachment(targetTaskId, {
            fileName: pending.file.name,
            mimeType: pending.file.type || "application/octet-stream",
            dataBase64,
          });
        }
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
        <legend className="text-sm font-medium text-slate-700 dark:text-slate-200">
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
                    ? "ring-2 ring-slate-900 ring-offset-2 dark:ring-slate-100 dark:ring-offset-slate-900"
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
      <div className="space-y-3 rounded-lg border border-slate-200 bg-slate-50/70 p-3.5 dark:border-slate-800 dark:bg-slate-950/50">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-sm font-medium text-slate-800 dark:text-slate-200">
            <Bell className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" aria-hidden="true" />
            <span>Reminders &amp; calendar (optional)</span>
          </div>
          {task && (
            <motion.button
              type="button"
              whileTap={TACTILE_TAP}
              disabled={downloadingIcs}
              onClick={handleDownloadIcs}
              className="inline-flex min-h-[32px] cursor-pointer items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
            >
              <CalendarPlus className="h-3.5 w-3.5" aria-hidden="true" />
              Add to Calendar (.ics)
            </motion.button>
          )}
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
              className="cursor-pointer rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 transition-colors hover:border-blue-300 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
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
              className="cursor-pointer px-2 py-1 text-xs text-slate-500 hover:text-red-600"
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
        <div className="flex flex-wrap items-center gap-4 pt-0.5 text-xs text-slate-700 dark:text-slate-300">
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
              className="h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-600"
            />
            <span>Send email reminder (optional)</span>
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
              className="h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-600"
            />
            <span>Include in calendar reminder feed</span>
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
              className="space-y-2 rounded-lg border border-blue-200 bg-white p-3 text-xs text-slate-700 dark:border-blue-900/60 dark:bg-slate-900 dark:text-slate-200"
            >
              <div className="flex items-start gap-2">
                <ShieldCheck
                  className="mt-0.5 h-4 w-4 shrink-0 text-blue-600 dark:text-blue-400"
                  aria-hidden="true"
                />
                <p>
                  <span className="font-medium text-slate-900 dark:text-slate-100">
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
                  className="cursor-pointer rounded-md bg-blue-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-blue-700"
                >
                  Allow email &amp; calendar
                </motion.button>
                <motion.button
                  type="button"
                  whileTap={TACTILE_TAP}
                  onClick={() => {
                    setEmailReminderOptIn(true);
                  }}
                  className="cursor-pointer rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                >
                  Email only
                </motion.button>
                <button
                  type="button"
                  onClick={() => setPermissionDismissed(true)}
                  className="cursor-pointer px-2 py-1 text-xs text-slate-500 hover:text-slate-800 dark:text-slate-400"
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

      <SelectField
        label="Category (optional)"
        error={errors.categoryId?.message}
        {...register("categoryId")}
      >
        <option value="">No category</option>
        {categories.map((cat) => (
          <option key={cat.id} value={cat.id}>
            {cat.name}
          </option>
        ))}
      </SelectField>

      {tags.length > 0 && (
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium text-slate-700 dark:text-slate-200">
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
                      ? "border-blue-600 bg-blue-50 text-blue-700 dark:border-blue-500 dark:bg-blue-950/60 dark:text-blue-300"
                      : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800"
                  }`}
                >
                  #{tag.name}
                </button>
              );
            })}
          </div>
        </fieldset>
      )}

      {/* Quick lightweight attachments (up to 2 files, <= 512 KB each) */}
      <div className="space-y-2 rounded-lg border border-slate-200 bg-slate-50/60 p-3 dark:border-slate-800 dark:bg-slate-950/50">
        <div className="flex items-center justify-between gap-2">
          <div>
            <p className="text-sm font-medium text-slate-700 dark:text-slate-200">
              Quick attachments{" "}
              <span className="font-mono text-xs font-normal text-slate-500 dark:text-slate-400">
                ({totalAttachments}/{MAX_ATTACHMENTS_PER_TASK})
              </span>
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Up to 2 small files (max 512 KB each: PNG, JPG, PDF, TXT, MD, CSV,
              JSON).
            </p>
          </div>
          <input
            ref={fileInputRef}
            type="file"
            accept={ATTACHMENT_ACCEPT}
            multiple={remainingSlots > 1}
            onChange={handleFileSelection}
            aria-label="Choose quick attachment file"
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
                className="flex items-center justify-between gap-2 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs dark:border-slate-800 dark:bg-slate-900"
              >
                <span className="min-w-0 truncate font-medium text-slate-700 dark:text-slate-200">
                  {att.fileName}{" "}
                  <span className="font-mono font-normal text-slate-400">
                    ({formatBytes(att.sizeBytes)})
                  </span>
                </span>
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    onClick={() => handleDownloadExistingAttachment(att)}
                    aria-label={`Download ${att.fileName}`}
                    className="flex h-7 w-7 items-center justify-center rounded text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
                  >
                    <Download className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    disabled={removingAttachmentId === att.id}
                    onClick={() => handleRemoveExistingAttachment(att)}
                    aria-label={`Remove ${att.fileName}`}
                    className="flex h-7 w-7 items-center justify-center rounded text-slate-500 hover:bg-red-50 hover:text-red-600 dark:text-slate-400 dark:hover:bg-red-950/40 dark:hover:text-red-400"
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
              </li>
            ))}
            {pendingAttachments.map((pending) => (
              <li
                key={pending.key}
                className="flex items-center justify-between gap-2 rounded-md border border-blue-200 bg-blue-50/50 px-2.5 py-1.5 text-xs dark:border-blue-900/60 dark:bg-blue-950/30"
              >
                <span className="min-w-0 truncate font-medium text-slate-800 dark:text-slate-200">
                  {pending.file.name}{" "}
                  <span className="font-mono font-normal text-slate-500 dark:text-slate-400">
                    ({formatBytes(pending.file.size)} · Ready)
                  </span>
                </span>
                <button
                  type="button"
                  onClick={() =>
                    setPendingAttachments((prev) =>
                      prev.filter((item) => item.key !== pending.key),
                    )
                  }
                  aria-label={`Remove ${pending.file.name}`}
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded text-slate-500 hover:bg-red-50 hover:text-red-600 dark:text-slate-400 dark:hover:bg-red-950/40 dark:hover:text-red-400"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <label className="flex items-center gap-2.5 pt-1 text-sm text-slate-700 dark:text-slate-300">
        <input
          type="checkbox"
          className="h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-600"
          {...register("isImportant")}
        />
        <span>Mark as important</span>
      </label>

      <div className="flex flex-wrap items-center justify-end gap-2.5 border-t border-slate-200 pt-4 dark:border-slate-800">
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
