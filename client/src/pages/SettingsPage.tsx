import React, { useEffect, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { AnimatePresence, motion } from "framer-motion";
import {
  Calendar,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  ExternalLink,
  Gauge,
  Mail,
  Plus,
  RefreshCw,
  Trash2,
} from "lucide-react";
import { useAuth } from "../context/AuthContext";
import {
  profileFormSchema,
  type ProfileFormValues,
} from "../features/auth/validation";
import { taskService } from "../features/tasks/services/taskService";
import {
  notificationPreferencesService,
  type NotificationPreferences,
} from "../features/settings/services/notificationPreferencesService";
import {
  calibrationService,
  type CalibrationConfidence,
  type VelocityProfileDTO,
} from "../features/calibration/services/calibrationService";
import type { Category, Tag } from "../features/tasks/types";
import { extractApiErrorMessage } from "../lib/api";
import { buildGoogleCalendarSubscribeUrl } from "../utils/googleCalendar";
import { useToast } from "../context/toastContextValue";
import { Button } from "../components/ui/Button";
import { InputField, SelectField } from "../components/ui/FormFields";
import { ErrorBanner } from "../components/ui/States";
import { IntegrationsPanel } from "../features/integrations/components/IntegrationsPanel";
import { FOCUS_EASE, TACTILE_TAP } from "../components/motion/motionTokens";

const SWATCHES = ["#0F766E", "#16A34A", "#D97706", "#DC2626", "#6D28D9", "#3F3F46"];
const BUDGET_PRESETS = [120, 180, 240, 300, 360] as const;

const CONFIDENCE_META: Record<
  CalibrationConfidence,
  { label: string; className: string }
> = {
  COLD_START: {
    label: "Cold Start",
    className: "text-zinc-500 dark:text-zinc-400",
  },
  LOW: {
    label: "Low",
    className: "text-amber-600 dark:text-amber-400",
  },
  MEDIUM: {
    label: "Medium",
    className: "text-teal-700 dark:text-teal-400",
  },
  HIGH: {
    label: "High",
    className: "text-emerald-600 dark:text-emerald-400",
  },
};

function formatHour12(hour: number): string {
  const normalized = ((hour % 24) + 24) % 24;
  const suffix = normalized >= 12 ? "PM" : "AM";
  const display = normalized % 12 === 0 ? 12 : normalized % 12;
  return `${display}:00 ${suffix}`;
}

export function SettingsPage() {
  const { user, updateProfile } = useAuth();
  const toast = useToast();
  const [profileSaved, setProfileSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Taxonomy state
  const [categories, setCategories] = useState<Category[]>([]);
  const [tags, setTags] = useState<Tag[]>([]);
  const [newCategoryName, setNewCategoryName] = useState("");
  const [newCategoryColor, setNewCategoryColor] = useState("#0F766E");
  const [newTagName, setNewTagName] = useState("");
  const [taxonomyBusy, setTaxonomyBusy] = useState(false);

  // Calendar feed & email reminder preferences
  const [notifPrefs, setNotifPrefs] = useState<NotificationPreferences | null>(
    null,
  );
  const [emailRemindersEnabled, setEmailRemindersEnabled] = useState(true);
  const [dailyDigestHour, setDailyDigestHour] = useState(8);
  const [notifTimezone, setNotifTimezone] = useState(
    () => user?.timezone ?? "UTC",
  );
  const [savingNotif, setSavingNotif] = useState(false);
  const [rotatingToken, setRotatingToken] = useState(false);
  const [copiedFeedKind, setCopiedFeedKind] = useState<"webcal" | "https" | null>(
    null,
  );

  // Personal Velocity & Peak Focus Hours state
  const [velocityProfile, setVelocityProfile] =
    useState<VelocityProfileDTO | null>(null);
  const [velocityLoading, setVelocityLoading] = useState(true);
  const [recomputingVelocity, setRecomputingVelocity] = useState(false);

  const {
    register,
    handleSubmit,
    reset,
    control,
    setValue,
    formState: { errors, isSubmitting },
  } = useForm<ProfileFormValues>({
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    resolver: zodResolver(profileFormSchema) as any,
    defaultValues: {
      name: user?.name ?? "",
      timezone: user?.timezone ?? "UTC",
      theme: user?.theme ?? "light",
      focusDurationMinutes: user?.focusDurationMinutes ?? 25,
      shortBreakMinutes: user?.shortBreakMinutes ?? 5,
      longBreakMinutes: user?.longBreakMinutes ?? 15,
      dailyFocusBudgetMinutes: user?.dailyFocusBudgetMinutes ?? 240,
      workdayStartHour: user?.workdayStartHour ?? 9,
      workdayEndHour: user?.workdayEndHour ?? 18,
    },
  });

  const watchedBudgetRaw = useWatch({
    control,
    name: "dailyFocusBudgetMinutes",
  });
  const watchedBudget = Number(watchedBudgetRaw ?? 240);

  useEffect(() => {
    if (!user) return;
    reset({
      name: user.name,
      timezone: user.timezone,
      theme: user.theme,
      focusDurationMinutes: user.focusDurationMinutes,
      shortBreakMinutes: user.shortBreakMinutes,
      longBreakMinutes: user.longBreakMinutes,
      dailyFocusBudgetMinutes: user.dailyFocusBudgetMinutes ?? 240,
      workdayStartHour: user.workdayStartHour ?? 9,
      workdayEndHour: user.workdayEndHour ?? 18,
    });
  }, [user, reset]);

  useEffect(() => {
    let active = true;
    Promise.all([
      taskService.listCategories(),
      taskService.listTags(),
      notificationPreferencesService.get().catch(() => null),
      calibrationService.getVelocityProfile().catch(() => null),
    ])
      .then(([cats, tagList, prefs, velocity]) => {
        if (!active) return;
        setCategories(cats);
        setTags(tagList);
        if (prefs) {
          setNotifPrefs(prefs);
          setEmailRemindersEnabled(prefs.emailRemindersEnabled);
          setDailyDigestHour(prefs.dailyDigestHour);
          setNotifTimezone(prefs.timezone);
        }
        if (velocity) {
          setVelocityProfile(velocity);
        }
        setVelocityLoading(false);
      })
      .catch((err) => {
        if (!active) return;
        setVelocityLoading(false);
        setError(
          extractApiErrorMessage(err, "Failed to load settings data."),
        );
      });
    return () => {
      active = false;
    };
  }, []);

  const handleRecomputeVelocity = async () => {
    setRecomputingVelocity(true);
    setError(null);
    try {
      const updated = await calibrationService.recomputeVelocityProfile();
      setVelocityProfile(updated);
      toast.success("Velocity profile recalculated", {
        description: `Global multiplier: ${updated.global.multiplier.toFixed(2)}x (${updated.global.sampleCount} ${updated.global.sampleCount === 1 ? "task" : "tasks"}).`,
      });
    } catch (err) {
      const msg = extractApiErrorMessage(
        err,
        "Could not recalculate velocity profile.",
      );
      setError(msg);
      toast.error("Recalculation failed", { description: msg });
    } finally {
      setRecomputingVelocity(false);
    }
  };

  const onSaveProfile = async (values: ProfileFormValues) => {
    setError(null);
    setProfileSaved(false);
    try {
      await updateProfile({
        name: values.name,
        timezone: values.timezone,
        theme: values.theme,
        focusDurationMinutes: Number(values.focusDurationMinutes),
        shortBreakMinutes: Number(values.shortBreakMinutes),
        longBreakMinutes: Number(values.longBreakMinutes),
        dailyFocusBudgetMinutes: Number(values.dailyFocusBudgetMinutes),
        workdayStartHour: Number(values.workdayStartHour),
        workdayEndHour: Number(values.workdayEndHour),
      });
      setProfileSaved(true);
      toast.success("Preferences saved", {
        description:
          "Your profile, timer defaults, working hours, and daily focus budget are up to date.",
      });
    } catch (err) {
      const msg = extractApiErrorMessage(err, "Could not update profile.");
      setError(msg);
      toast.error("Save failed", { description: msg });
    }
  };

  const handleAddCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newCategoryName.trim()) return;
    setTaxonomyBusy(true);
    setError(null);
    try {
      const created = await taskService.createCategory(
        newCategoryName.trim(),
        newCategoryColor,
      );
      setCategories((prev) => [...prev, created]);
      setNewCategoryName("");
      toast.success("Category created", { description: created.name });
    } catch (err) {
      const msg = extractApiErrorMessage(err, "Could not create category.");
      setError(msg);
      toast.error("Could not create category", { description: msg });
    } finally {
      setTaxonomyBusy(false);
    }
  };

  const handleDeleteCategory = async (id: string) => {
    setError(null);
    const target = categories.find((c) => c.id === id);
    try {
      await taskService.deleteCategory(id);
      setCategories((prev) => prev.filter((c) => c.id !== id));
      toast.info("Category deleted", { description: target?.name });
    } catch (err) {
      const msg = extractApiErrorMessage(err, "Could not delete category.");
      setError(msg);
      toast.error("Could not delete category", { description: msg });
    }
  };

  const handleAddTag = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTagName.trim()) return;
    setTaxonomyBusy(true);
    setError(null);
    try {
      const created = await taskService.createTag(newTagName.trim(), "#475569");
      setTags((prev) => [...prev, created]);
      setNewTagName("");
      toast.success("Tag created", { description: `#${created.name}` });
    } catch (err) {
      const msg = extractApiErrorMessage(err, "Could not create tag.");
      setError(msg);
      toast.error("Could not create tag", { description: msg });
    } finally {
      setTaxonomyBusy(false);
    }
  };

  const handleDeleteTag = async (id: string) => {
    setError(null);
    const target = tags.find((t) => t.id === id);
    try {
      await taskService.deleteTag(id);
      setTags((prev) => prev.filter((t) => t.id !== id));
      toast.info("Tag deleted", {
        description: target ? `#${target.name}` : undefined,
      });
    } catch (err) {
      const msg = extractApiErrorMessage(err, "Could not delete tag.");
      setError(msg);
      toast.error("Could not delete tag", { description: msg });
    }
  };

  const handleSaveNotifPrefs = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingNotif(true);
    setError(null);
    try {
      const updated = await notificationPreferencesService.update({
        emailRemindersEnabled,
        dailyDigestHour,
        timezone: notifTimezone.trim() || "UTC",
      });
      setNotifPrefs(updated);
      toast.success("Reminder & calendar settings saved", {
        description: updated.emailRemindersEnabled
          ? `Morning briefing scheduled for ${String(updated.dailyDigestHour).padStart(2, "0")}:00 (${updated.timezone}).`
          : "Email reminders are paused.",
      });
    } catch (err) {
      const msg = extractApiErrorMessage(
        err,
        "Could not save reminder preferences.",
      );
      setError(msg);
      toast.error("Save failed", { description: msg });
    } finally {
      setSavingNotif(false);
    }
  };

  const handleRotateFeedToken = async () => {
    setRotatingToken(true);
    setError(null);
    try {
      const updated = await notificationPreferencesService.rotateFeedToken();
      setNotifPrefs(updated);
      toast.info("Calendar feed URL regenerated", {
        description: "Update your calendar subscription with the new private link.",
      });
    } catch (err) {
      const msg = extractApiErrorMessage(err, "Could not rotate calendar link.");
      setError(msg);
      toast.error("Rotation failed", { description: msg });
    } finally {
      setRotatingToken(false);
    }
  };

  const origin =
    typeof window !== "undefined" ? window.location.origin : "http://localhost:3000";
  const httpFeedUrl = notifPrefs
    ? `${origin}/api/calendar/feed/${notifPrefs.calendarFeedToken}.ics`
    : "";
  const webcalFeedUrl = httpFeedUrl
    ? httpFeedUrl.replace(/^https?:\/\//i, "webcal://")
    : "";

  const copyTextSafely = async (value: string): Promise<boolean> => {
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
        await navigator.clipboard.writeText(value);
        return true;
      }
    } catch {
      // Fallback below for iframe / restricted Clipboard API contexts
    }
    try {
      const textarea = document.createElement("textarea");
      textarea.value = value;
      textarea.setAttribute("readonly", "");
      textarea.style.position = "fixed";
      textarea.style.opacity = "0";
      textarea.style.pointerEvents = "none";
      document.body.appendChild(textarea);
      textarea.focus();
      textarea.select();
      const copied = document.execCommand("copy");
      document.body.removeChild(textarea);
      return copied;
    } catch {
      return false;
    }
  };

  const handleCopyFeedUrl = async (kind: "webcal" | "https") => {
    const value = kind === "webcal" ? webcalFeedUrl : httpFeedUrl;
    if (!value) return;
    const ok = await copyTextSafely(value);
    if (ok) {
      setCopiedFeedKind(kind);
      toast.success("Calendar feed URL copied", {
        description:
          kind === "webcal"
            ? "Paste into Apple Calendar, Outlook, or Google Calendar."
            : "HTTPS subscription URL copied to clipboard.",
      });
      window.setTimeout(() => {
        setCopiedFeedKind((prev) => (prev === kind ? null : prev));
      }, 2400);
    } else {
      toast.error("Could not copy to clipboard");
    }
  };

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
          Settings
        </h1>
        <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
          Manage your profile, default Pomodoro durations, and task organization.
        </p>
      </div>

      {error && <ErrorBanner message={error} />}

      {profileSaved && (
        <div
          role="status"
          className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm font-medium text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-200"
        >
          <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>Preferences saved.</span>
        </div>
      )}

      {/* Profile & Focus Defaults */}
      <section className="rounded-xl border border-zinc-200 bg-white p-6 dark:border-zinc-800 dark:bg-zinc-900">
        <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
          Profile &amp; focus preferences
        </h2>
        <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
          Signed in as {user?.email}
        </p>

        <form
          onSubmit={handleSubmit(onSaveProfile)}
          className="mt-5 space-y-5"
          noValidate
        >
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <InputField
              label="Display name"
              error={errors.name?.message}
              {...register("name")}
            />

            <SelectField
              label="Appearance"
              error={errors.theme?.message}
              {...register("theme")}
            >
              <option value="light">Light</option>
              <option value="dark">Dark</option>
            </SelectField>
          </div>

          <InputField
            label="Timezone (IANA)"
            helperText="Used for accurate daily habit streaks and dashboard dates."
            error={errors.timezone?.message}
            {...register("timezone")}
          />

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <InputField
              label="Focus length (min)"
              type="number"
              min={5}
              max={120}
              error={errors.focusDurationMinutes?.message}
              {...register("focusDurationMinutes")}
            />
            <InputField
              label="Short break (min)"
              type="number"
              min={1}
              max={30}
              error={errors.shortBreakMinutes?.message}
              {...register("shortBreakMinutes")}
            />
            <InputField
              label="Long break (min)"
              type="number"
              min={5}
              max={60}
              error={errors.longBreakMinutes?.message}
              {...register("longBreakMinutes")}
            />
          </div>

          {/* Daily Focus Budget (minutes) */}
          <div className="rounded-lg border border-zinc-200 bg-zinc-50/70 p-4 dark:border-zinc-800 dark:bg-zinc-950/40">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
              <div className="w-full sm:max-w-[220px]">
                <InputField
                  label="Daily focus budget (min)"
                  type="number"
                  min={30}
                  max={720}
                  helperText="Used to guard against daily overcommitment (30–720m)."
                  error={errors.dailyFocusBudgetMinutes?.message}
                  data-testid="daily-focus-budget-input"
                  {...register("dailyFocusBudgetMinutes")}
                />
              </div>

              <div className="flex flex-wrap items-center gap-1.5 sm:pb-6">
                {BUDGET_PRESETS.map((preset) => {
                  const active = watchedBudget === preset;
                  return (
                    <button
                      key={preset}
                      type="button"
                      onClick={() =>
                        setValue("dailyFocusBudgetMinutes", preset, {
                          shouldDirty: true,
                          shouldValidate: true,
                        })
                      }
                      className={`min-h-[34px] cursor-pointer rounded-md border px-2.5 py-1 font-mono text-xs font-medium tabular-nums transition-colors ${
                        active
                          ? "border-teal-700 bg-teal-700 text-white dark:border-teal-500 dark:bg-teal-600"
                          : "border-zinc-200 bg-white text-zinc-700 hover:border-zinc-300 hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
                      }`}
                    >
                      {preset}m
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Working Hours (Schedule Timeline Window) */}
          <div className="rounded-lg border border-zinc-200 bg-zinc-50/70 p-4 dark:border-zinc-800 dark:bg-zinc-950/40">
            <div className="mb-3">
              <p className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
                Working hours
              </p>
              <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
                Defines the visible day timeline window and auto-plan scheduling bounds.
              </p>
            </div>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <SelectField
                label="Workday start hour"
                error={errors.workdayStartHour?.message}
                data-testid="workday-start-hour-select"
                {...register("workdayStartHour", { valueAsNumber: true })}
              >
                {Array.from({ length: 23 }, (_, hour) => (
                  <option key={hour} value={hour}>
                    {formatHour12(hour)}
                  </option>
                ))}
              </SelectField>

              <SelectField
                label="Workday end hour"
                error={errors.workdayEndHour?.message}
                data-testid="workday-end-hour-select"
                {...register("workdayEndHour", { valueAsNumber: true })}
              >
                {Array.from({ length: 23 }, (_, idx) => {
                  const hour = idx + 1;
                  return (
                    <option key={hour} value={hour}>
                      {formatHour12(hour)}
                    </option>
                  );
                })}
              </SelectField>
            </div>
          </div>

          <div className="flex justify-end">
            <Button type="submit" loading={isSubmitting}>
              Save preferences
            </Button>
          </div>
        </form>
      </section>

      {/* Personal Velocity & Peak Focus Hours Card */}
      <section
        aria-labelledby="velocity-profile-heading"
        data-testid="velocity-profile-card"
        className="rounded-xl border border-zinc-200 bg-white p-6 dark:border-zinc-800 dark:bg-zinc-900"
      >
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <h2
              id="velocity-profile-heading"
              className="flex items-center gap-2 text-base font-semibold text-zinc-900 dark:text-zinc-100"
            >
              <Gauge
                className="h-4 w-4 text-teal-700 dark:text-teal-400"
                aria-hidden="true"
              />
              Personal velocity &amp; peak focus hours
            </h2>
            <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
              Learned from completed timed tasks and focus sessions to calibrate
              estimates and daily capacity.
            </p>
          </div>

          <Button
            type="button"
            variant="secondary"
            size="sm"
            loading={recomputingVelocity}
            onClick={handleRecomputeVelocity}
            data-testid="recalculate-velocity-btn"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            Recalculate Velocity
          </Button>
        </div>

        {velocityLoading && !velocityProfile ? (
          <div className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="h-24 animate-pulse rounded-lg bg-zinc-100 dark:bg-zinc-800" />
            <div className="h-24 animate-pulse rounded-lg bg-zinc-100 dark:bg-zinc-800" />
          </div>
        ) : velocityProfile ? (
          <div className="mt-5 space-y-5">
            {/* Global Multiplier & Confidence */}
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="rounded-lg border border-zinc-200 bg-zinc-50/70 p-4 dark:border-zinc-800 dark:bg-zinc-950/50">
                <p className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
                  Global velocity multiplier
                </p>
                <div className="mt-1.5 flex items-baseline gap-2.5">
                  <span
                    data-testid="global-velocity-multiplier"
                    className="font-mono text-2xl font-semibold tabular-nums text-zinc-900 dark:text-zinc-100"
                  >
                    {velocityProfile.global.multiplier.toFixed(2)}x
                  </span>
                  <span
                    className={`text-xs font-medium ${CONFIDENCE_META[velocityProfile.global.confidence].className}`}
                  >
                    {CONFIDENCE_META[velocityProfile.global.confidence].label} confidence
                  </span>
                </div>
                <p className="mt-1.5 text-xs text-zinc-500 dark:text-zinc-400">
                  {velocityProfile.global.sampleCount > 0 ? (
                    <>
                      Based on{" "}
                      <span className="font-mono tabular-nums">
                        {velocityProfile.global.sampleCount}
                      </span>{" "}
                      completed timed{" "}
                      {velocityProfile.global.sampleCount === 1
                        ? "task"
                        : "tasks"}{" "}
                      (avg{" "}
                      <span className="font-mono tabular-nums">
                        {velocityProfile.global.avgEstimatedPomodoros.toFixed(1)}
                      </span>{" "}
                      est →{" "}
                      <span className="font-mono tabular-nums">
                        {velocityProfile.global.avgActualPomodoros.toFixed(1)}
                      </span>{" "}
                      actual Pom).
                    </>
                  ) : (
                    "Complete 2+ tasks with timed focus sessions to build your personal multiplier."
                  )}
                </p>
              </div>

              {/* Peak Focus Hours Summary */}
              <div className="rounded-lg border border-zinc-200 bg-zinc-50/70 p-4 dark:border-zinc-800 dark:bg-zinc-950/50">
                <p className="flex items-center gap-1.5 text-xs font-medium text-zinc-500 dark:text-zinc-400">
                  <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                  Peak focus hours
                </p>
                {velocityProfile.peakHours.length > 0 ? (
                  <div className="mt-2.5 space-y-2">
                    {velocityProfile.peakHours.map((hour) => {
                      const bucket = velocityProfile.chronotype.find(
                        (item) => item.hour === hour,
                      );
                      const pct = bucket
                        ? Math.round(bucket.completionRate * 100)
                        : 100;
                      return (
                        <div key={hour} className="space-y-1">
                          <div className="flex items-center justify-between text-xs">
                            <span className="font-mono font-medium tabular-nums text-zinc-900 dark:text-zinc-100">
                              {formatHour12(hour)}
                            </span>
                            <span className="font-mono tabular-nums text-zinc-500 dark:text-zinc-400">
                              {pct}% completion
                              {bucket
                                ? ` · ${bucket.completedCount} ${
                                    bucket.completedCount === 1
                                      ? "session"
                                      : "sessions"
                                  }`
                                : ""}
                            </span>
                          </div>
                          <div className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800">
                            <div
                              className="h-full rounded-full bg-teal-700 dark:bg-teal-600"
                              style={{ width: `${Math.min(100, Math.max(8, pct))}%` }}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <p className="mt-2 text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
                    Not enough session history yet. Finish at least 2 focus
                    sessions in an hour block to surface your peak focus windows.
                  </p>
                )}
              </div>
            </div>

            {/* Per-category Multiplier Breakdown */}
            <div>
              <h3 className="text-xs font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
                Velocity by category
              </h3>
              {velocityProfile.byCategory.length > 0 ? (
                <div className="mt-2.5 divide-y divide-zinc-200 overflow-hidden rounded-lg border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
                  {velocityProfile.byCategory.map((cat) => (
                    <div
                      key={cat.categoryId ?? cat.categoryName}
                      className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-sm"
                    >
                      <div className="flex items-center gap-2">
                        <span className="font-medium text-zinc-900 dark:text-zinc-100">
                          {cat.categoryName}
                        </span>
                        <span
                          className={`text-xs ${CONFIDENCE_META[cat.confidence].className}`}
                        >
                          · {CONFIDENCE_META[cat.confidence].label}
                        </span>
                      </div>
                      <div className="flex items-center gap-2 font-mono text-xs tabular-nums">
                        <span className="font-semibold text-zinc-900 dark:text-zinc-100">
                          {cat.multiplier.toFixed(2)}x
                        </span>
                        <span className="text-zinc-400" aria-hidden="true">
                          ·
                        </span>
                        <span className="text-zinc-500 dark:text-zinc-400">
                          {cat.sampleCount}{" "}
                          {cat.sampleCount === 1 ? "task" : "tasks"}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="mt-2 text-xs text-zinc-500 dark:text-zinc-400">
                  Category-specific multipliers appear automatically once you
                  complete timed tasks tagged with a category.
                </p>
              )}
            </div>
          </div>
        ) : (
          <p className="mt-4 text-xs text-zinc-500 dark:text-zinc-400">
            Velocity data is temporarily unavailable. Click Recalculate Velocity
            to refresh.
          </p>
        )}
      </section>

      {/* Calendar Feed & Email Reminders Card */}
      <section
        aria-labelledby="calendar-reminders-heading"
        data-testid="calendar-reminders-settings-card"
        className="rounded-xl border border-zinc-200 bg-white p-6 dark:border-zinc-800 dark:bg-zinc-900"
      >
        <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <h2
              id="calendar-reminders-heading"
              className="flex items-center gap-2 text-base font-semibold text-zinc-900 dark:text-zinc-100"
            >
              <Calendar
                className="h-4 w-4 text-teal-700 dark:text-teal-400"
                aria-hidden="true"
              />
              <span>Calendar sync &amp; email reminders</span>
            </h2>
            <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
              Subscribe with 1 click in Google Calendar, Apple, or Outlook, and
              control clean opt-in email reminders &amp; morning briefings.
            </p>
          </div>
        </div>

        <form onSubmit={handleSaveNotifPrefs} className="mt-5 space-y-5">
          <div className="flex items-center justify-between gap-4 rounded-lg border border-zinc-200 bg-zinc-50/70 px-4 py-3 dark:border-zinc-800 dark:bg-zinc-950/60">
            <div className="min-w-0">
              <p className="flex items-center gap-2 text-sm font-medium text-zinc-900 dark:text-zinc-100">
                <Mail
                  className="h-4 w-4 shrink-0 text-teal-700 dark:text-teal-400"
                  aria-hidden="true"
                />
                <span>Enable opt-in email reminders &amp; morning briefing</span>
              </p>
              <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
                Only tasks where you explicitly opt into email reminders will send
                clean, focused alerts with a Google Calendar &amp; .ics option.
              </p>
            </div>
            <label className="relative inline-flex shrink-0 cursor-pointer items-center">
              <input
                type="checkbox"
                checked={emailRemindersEnabled}
                onChange={(e) => setEmailRemindersEnabled(e.target.checked)}
                aria-label="Enable email reminders"
                className="peer sr-only"
              />
              <span className="h-6 w-11 rounded-full bg-zinc-300 transition-colors peer-checked:bg-teal-700 peer-focus-visible:ring-2 peer-focus-visible:ring-teal-600 peer-focus-visible:ring-offset-2 dark:bg-zinc-700 dark:peer-checked:bg-teal-500" />
              <span className="pointer-events-none absolute left-0.5 top-0.5 h-5 w-5 rounded-full bg-white shadow-xs transition-transform peer-checked:translate-x-5" />
            </label>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <label
                htmlFor="daily-digest-hour"
                className="flex items-center gap-1.5 text-sm font-medium text-zinc-700 dark:text-zinc-200"
              >
                <Mail className="h-3.5 w-3.5 text-zinc-400" aria-hidden="true" />
                <span>Daily morning briefing hour</span>
              </label>
              <select
                id="daily-digest-hour"
                value={dailyDigestHour}
                onChange={(e) =>
                  setDailyDigestHour(Number.parseInt(e.target.value, 10))
                }
                className="min-h-[40px] w-full rounded-lg border border-zinc-300 bg-white px-3 font-mono text-sm tabular-nums text-zinc-900 focus:border-teal-700 focus:outline-none dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
              >
                {Array.from({ length: 24 }, (_, hour) => (
                  <option key={hour} value={hour}>
                    {String(hour).padStart(2, "0")}:00
                  </option>
                ))}
              </select>
            </div>

            <InputField
              label="Reminder timezone (IANA)"
              value={notifTimezone}
              onChange={(e) => setNotifTimezone(e.target.value)}
              placeholder="UTC or America/New_York"
            />
          </div>

          {/* Personal Subscribable Calendar Feed & 1-Click Google Calendar */}
          <div className="space-y-3 border-t border-zinc-200 pt-5 dark:border-zinc-800">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="flex items-center gap-1.5 text-sm font-medium text-zinc-900 dark:text-zinc-100">
                  <Calendar
                    className="h-3.5 w-3.5 text-teal-700 dark:text-teal-400"
                    aria-hidden="true"
                  />
                  <span>Personal Calendar Feed</span>
                </p>
                <p className="text-xs text-zinc-500 dark:text-zinc-400">
                  Subscribe directly in Google Calendar or copy the private iCal
                  URL for Apple Calendar &amp; Outlook (includes 15m VALARM alerts).
                </p>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                loading={rotatingToken}
                onClick={handleRotateFeedToken}
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                Rotate link
              </Button>
            </div>

            {/* 1-Click Calendar Actions */}
            {webcalFeedUrl && (
              <div className="flex flex-wrap items-center gap-2">
                <a
                  href={buildGoogleCalendarSubscribeUrl(webcalFeedUrl)}
                  target="_blank"
                  rel="noopener noreferrer"
                  data-testid="google-calendar-subscribe-link"
                  className="inline-flex min-h-[38px] items-center gap-2 rounded-lg bg-teal-700 px-3.5 py-2 text-xs font-medium text-white transition-colors hover:bg-teal-800 whitespace-nowrap dark:bg-teal-600 dark:hover:bg-teal-500"
                >
                  <Calendar className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Add to Google Calendar</span>
                  <ExternalLink className="h-3 w-3 opacity-80" aria-hidden="true" />
                </a>
                <a
                  href={webcalFeedUrl}
                  data-testid="webcal-open-link"
                  className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-zinc-300 bg-white px-3.5 py-2 text-xs font-medium text-zinc-800 transition-colors hover:bg-zinc-50 whitespace-nowrap dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:hover:bg-zinc-800"
                >
                  <Calendar className="h-3.5 w-3.5 text-zinc-500" aria-hidden="true" />
                  <span>Open in Apple / Outlook</span>
                </a>
              </div>
            )}

            <div className="flex flex-col gap-2 sm:flex-row">
              <label htmlFor="calendar-feed-url" className="sr-only">
                Personal Calendar Feed URL
              </label>
              <input
                id="calendar-feed-url"
                type="text"
                readOnly
                value={webcalFeedUrl || "Loading personal feed URL…"}
                className="min-h-[40px] flex-1 rounded-lg border border-zinc-200 bg-zinc-50 px-3 font-mono text-xs text-zinc-700 focus:outline-none dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-300"
              />
              <motion.button
                type="button"
                whileTap={TACTILE_TAP}
                disabled={!webcalFeedUrl}
                onClick={() => handleCopyFeedUrl("webcal")}
                data-testid="copy-webcal-btn"
                className="inline-flex min-h-[40px] shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-zinc-300 bg-white px-3.5 text-xs font-medium text-zinc-800 transition-colors hover:bg-zinc-50 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:hover:bg-zinc-800"
              >
                <AnimatePresence mode="wait" initial={false}>
                  {copiedFeedKind === "webcal" ? (
                    <motion.span
                      key="copied"
                      initial={{ opacity: 0, y: 3 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: -3 }}
                      transition={{ duration: 0.16, ease: FOCUS_EASE }}
                      className="inline-flex items-center gap-1.5 text-emerald-700 dark:text-emerald-400"
                    >
                      <Check className="h-3.5 w-3.5" aria-hidden="true" />
                      Copied
                    </motion.span>
                  ) : (
                    <motion.span
                      key="copy"
                      initial={{ opacity: 0, y: 3 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: -3 }}
                      transition={{ duration: 0.16, ease: FOCUS_EASE }}
                      className="inline-flex items-center gap-1.5"
                    >
                      <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                      Copy webcal URL
                    </motion.span>
                  )}
                </AnimatePresence>
              </motion.button>
              <button
                type="button"
                disabled={!httpFeedUrl}
                onClick={() => handleCopyFeedUrl("https")}
                className="inline-flex min-h-[40px] shrink-0 cursor-pointer items-center justify-center rounded-lg border border-zinc-200 bg-white px-3 text-xs font-medium text-zinc-600 transition-colors hover:bg-zinc-50 hover:text-zinc-900 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300"
              >
                {copiedFeedKind === "https" ? "Copied HTTPS" : "Copy HTTPS"}
              </button>
            </div>
          </div>

          <div className="flex justify-end">
            <Button type="submit" loading={savingNotif}>
              Save reminder settings
            </Button>
          </div>
        </form>
      </section>

      {/* Developer & Integrations Hub */}
      <IntegrationsPanel />

      {/* Categories & Tags Management */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <section className="rounded-xl border border-zinc-200 bg-white p-6 dark:border-zinc-800 dark:bg-zinc-900">
          <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
            Categories
          </h2>
          <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
            Group tasks and notes by area of responsibility.
          </p>

          <form onSubmit={handleAddCategory} className="mt-4 space-y-3">
            <div className="flex gap-2">
              <label htmlFor="new-category-input" className="sr-only">
                New category name
              </label>
              <input
                id="new-category-input"
                type="text"
                value={newCategoryName}
                onChange={(e) => setNewCategoryName(e.target.value)}
                placeholder="e.g. Deep Work, Operations"
                className="min-h-[40px] flex-1 rounded-lg border border-zinc-300 bg-white px-3 text-sm text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
              />
              <Button type="submit" size="md" loading={taxonomyBusy}>
                <Plus className="h-4 w-4" aria-hidden="true" />
                Add
              </Button>
            </div>
            <div className="flex items-center gap-2">
              {SWATCHES.map((hex) => (
                <button
                  key={hex}
                  type="button"
                  onClick={() => setNewCategoryColor(hex)}
                  aria-label={`Category color ${hex}`}
                  className={`h-6 w-6 rounded-full ${
                    newCategoryColor === hex
                      ? "ring-2 ring-teal-600 ring-offset-2 dark:ring-offset-zinc-900"
                      : ""
                  }`}
                  style={{ backgroundColor: hex }}
                />
              ))}
            </div>
          </form>

          <ul className="mt-5 divide-y divide-zinc-200 border-t border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
            {categories.length === 0 ? (
              <li className="py-4 text-xs text-zinc-500 dark:text-zinc-400">
                No categories created yet.
              </li>
            ) : (
              categories.map((cat) => (
                <li
                  key={cat.id}
                  className="flex items-center justify-between py-2.5 text-sm"
                >
                  <span className="inline-flex items-center gap-2.5 font-medium text-zinc-800 dark:text-zinc-200">
                    <span
                      className="h-2.5 w-2.5 rounded-full"
                      style={{ backgroundColor: cat.color }}
                      aria-hidden="true"
                    />
                    {cat.name}
                  </span>
                  <button
                    type="button"
                    onClick={() => handleDeleteCategory(cat.id)}
                    aria-label={`Delete category "${cat.name}"`}
                    className="flex h-8 w-8 items-center justify-center rounded-md text-zinc-400 hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950/40 dark:hover:text-red-400"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </li>
              ))
            )}
          </ul>
        </section>

        <section className="rounded-xl border border-zinc-200 bg-white p-6 dark:border-zinc-800 dark:bg-zinc-900">
          <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
            Tags
          </h2>
          <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
            Cross-cutting labels that can be attached to multiple tasks.
          </p>

          <form onSubmit={handleAddTag} className="mt-4 flex gap-2">
            <label htmlFor="new-tag-input" className="sr-only">
              New tag name
            </label>
            <input
              id="new-tag-input"
              type="text"
              value={newTagName}
              onChange={(e) => setNewTagName(e.target.value)}
              placeholder="e.g. Q4, blocked, review"
              className="min-h-[40px] flex-1 rounded-lg border border-zinc-300 bg-white px-3 text-sm text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
            />
            <Button type="submit" size="md" loading={taxonomyBusy}>
              <Plus className="h-4 w-4" aria-hidden="true" />
              Add
            </Button>
          </form>

          <ul className="mt-5 divide-y divide-zinc-200 border-t border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
            {tags.length === 0 ? (
              <li className="py-4 text-xs text-zinc-500 dark:text-zinc-400">
                No tags created yet.
              </li>
            ) : (
              tags.map((tag) => (
                <li
                  key={tag.id}
                  className="flex items-center justify-between py-2.5 text-sm"
                >
                  <span className="font-medium text-zinc-800 dark:text-zinc-200">
                    #{tag.name}
                  </span>
                  <button
                    type="button"
                    onClick={() => handleDeleteTag(tag.id)}
                    aria-label={`Delete tag "${tag.name}"`}
                    className="flex h-8 w-8 items-center justify-center rounded-md text-zinc-400 hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950/40 dark:hover:text-red-400"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </li>
              ))
            )}
          </ul>
        </section>
      </div>
    </div>
  );
}
