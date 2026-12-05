import React, { useEffect, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { AnimatePresence, motion } from "framer-motion";
import {
  Calendar,
  Check,
  CheckCircle2,
  Clock,
  Code2,
  Copy,
  ExternalLink,
  Gauge,
  Mail,
  Plus,
  RefreshCw,
  SlidersHorizontal,
  Tags,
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

  const SETTINGS_SECTIONS = [
    { id: "settings-profile", label: "Profile & Focus", icon: SlidersHorizontal },
    { id: "settings-velocity", label: "Velocity & Peak Hours", icon: Gauge },
    { id: "settings-calendar", label: "Calendar & Reminders", icon: Calendar },
    { id: "settings-integrations", label: "Developer & MCP", icon: Code2 },
    { id: "settings-taxonomy", label: "Categories & Tags", icon: Tags },
  ] as const;

  return (
    <div className="space-y-6">
      <header className="border-b border-line pb-5">
        <h1 className="text-2xl font-bold tracking-tight text-ink sm:text-[26px]">
          Settings
        </h1>
        <p className="mt-1 text-sm text-ink-secondary">
          Manage your profile, focus durations, personal velocity calibration,
          integrations, and task organization.
        </p>

        {/* Compact Mobile / Tablet Section Jump Bar */}
        <nav
          aria-label="Settings sections"
          className="mt-4 flex items-center gap-1.5 overflow-x-auto pb-1 lg:hidden"
        >
          {SETTINGS_SECTIONS.map((sec) => {
            const Icon = sec.icon;
            return (
              <a
                key={sec.id}
                href={`#${sec.id}`}
                className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-line bg-surface px-3 py-1.5 text-xs font-medium text-ink-secondary transition-colors hover:border-line-strong hover:text-ink"
              >
                <Icon className="h-3.5 w-3.5 text-brand" aria-hidden="true" />
                {sec.label}
              </a>
            );
          })}
        </nav>
      </header>

      {error && <ErrorBanner message={error} />}

      {profileSaved && (
        <div
          role="status"
          className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50/90 px-4 py-2.5 text-sm font-medium text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/35 dark:text-emerald-200"
        >
          <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>Preferences saved.</span>
        </div>
      )}

      <div className="grid grid-cols-1 gap-8 lg:grid-cols-12">
        {/* Desktop Sticky Section Navigation Rail */}
        <aside className="hidden lg:col-span-3 lg:block">
          <nav
            aria-label="Settings navigation"
            className="sticky top-20 space-y-1"
          >
            <p className="px-3 pb-1.5 text-[11px] font-semibold uppercase tracking-wider text-ink-muted">
              Sections
            </p>
            {SETTINGS_SECTIONS.map((sec) => {
              const Icon = sec.icon;
              return (
                <a
                  key={sec.id}
                  href={`#${sec.id}`}
                  className="flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium text-ink-secondary transition-colors hover:bg-surface-hover hover:text-ink"
                >
                  <Icon
                    className="h-4 w-4 shrink-0 text-ink-muted"
                    aria-hidden="true"
                  />
                  <span className="truncate">{sec.label}</span>
                </a>
              );
            })}
          </nav>
        </aside>

        {/* Main Settings Content Column */}
        <div className="space-y-8 lg:col-span-9">
          {/* Profile & Focus Defaults */}
          <section
            id="settings-profile"
            className="surface-card scroll-mt-20 rounded-xl p-6"
          >
            <h2 className="text-base font-semibold text-ink">
              Profile &amp; focus preferences
            </h2>
            <p className="mt-1 text-xs text-ink-secondary">
              Signed in as <span className="font-mono">{user?.email}</span>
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
              <div className="rounded-lg border border-line bg-subtle/60 p-4">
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
                              ? "border-teal-700 bg-teal-700 text-white dark:border-teal-500 dark:bg-teal-500 dark:text-slate-950"
                              : "border-line-strong bg-surface text-ink-secondary hover:bg-surface-hover hover:text-ink"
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
              <div className="rounded-lg border border-line bg-subtle/60 p-4">
                <div className="mb-3">
                  <p className="text-sm font-medium text-ink">Working hours</p>
                  <p className="mt-0.5 text-xs text-ink-secondary">
                    Defines the visible day timeline window and auto-plan
                    scheduling bounds.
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

              <div className="flex justify-end border-t border-line pt-4">
                <Button type="submit" variant="accent" loading={isSubmitting}>
                  Save preferences
                </Button>
              </div>
            </form>
          </section>

          {/* Personal Velocity & Peak Focus Hours Card */}
          <section
            id="settings-velocity"
            aria-labelledby="velocity-profile-heading"
            data-testid="velocity-profile-card"
            className="surface-card scroll-mt-20 rounded-xl p-6"
          >
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
              <div>
                <h2
                  id="velocity-profile-heading"
                  className="flex items-center gap-2 text-base font-semibold text-ink"
                >
                  <Gauge className="h-4 w-4 text-brand" aria-hidden="true" />
                  Personal velocity &amp; peak focus hours
                </h2>
                <p className="mt-1 text-xs text-ink-secondary">
                  Learned from completed timed tasks and focus sessions to
                  calibrate estimates and daily capacity.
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
                <div className="h-24 animate-pulse rounded-lg bg-subtle" />
                <div className="h-24 animate-pulse rounded-lg bg-subtle" />
              </div>
            ) : velocityProfile ? (
              <div className="mt-5 space-y-5">
                {/* Global Multiplier & Confidence */}
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div className="rounded-lg border border-line bg-subtle/60 p-4">
                    <p className="text-xs font-medium text-ink-muted">
                      Global velocity multiplier
                    </p>
                    <div className="mt-1.5 flex items-baseline gap-2.5">
                      <span
                        data-testid="global-velocity-multiplier"
                        className="font-mono text-2xl font-semibold tabular-nums text-ink"
                      >
                        {velocityProfile.global.multiplier.toFixed(2)}x
                      </span>
                      <span
                        className={`text-xs font-medium ${CONFIDENCE_META[velocityProfile.global.confidence].className}`}
                      >
                        {CONFIDENCE_META[velocityProfile.global.confidence].label}{" "}
                        confidence
                      </span>
                    </div>
                    <p className="mt-1.5 text-xs text-ink-secondary">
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
                            {velocityProfile.global.avgEstimatedPomodoros.toFixed(
                              1,
                            )}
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
                  <div className="rounded-lg border border-line bg-subtle/60 p-4">
                    <p className="flex items-center gap-1.5 text-xs font-medium text-ink-muted">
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
                                <span className="font-mono font-medium tabular-nums text-ink">
                                  {formatHour12(hour)}
                                </span>
                                <span className="font-mono tabular-nums text-ink-secondary">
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
                              <div className="h-1.5 w-full overflow-hidden rounded-full bg-line">
                                <div
                                  className="h-full rounded-full bg-teal-700 dark:bg-teal-500"
                                  style={{
                                    width: `${Math.min(100, Math.max(8, pct))}%`,
                                  }}
                                />
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                      <p className="mt-2 text-xs leading-relaxed text-ink-secondary">
                        Not enough session history yet. Finish at least 2 focus
                        sessions in an hour block to surface your peak focus
                        windows.
                      </p>
                    )}
                  </div>
                </div>

                {/* Per-category Multiplier Breakdown */}
                <div>
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-ink-muted">
                    Velocity by category
                  </h3>
                  {velocityProfile.byCategory.length > 0 ? (
                    <div className="mt-2.5 divide-y divide-line overflow-hidden rounded-lg border border-line bg-surface">
                      {velocityProfile.byCategory.map((cat) => (
                        <div
                          key={cat.categoryId ?? cat.categoryName}
                          className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-sm"
                        >
                          <div className="flex items-center gap-2">
                            <span className="font-medium text-ink">
                              {cat.categoryName}
                            </span>
                            <span
                              className={`text-xs ${CONFIDENCE_META[cat.confidence].className}`}
                            >
                              · {CONFIDENCE_META[cat.confidence].label}
                            </span>
                          </div>
                          <div className="flex items-center gap-2 font-mono text-xs tabular-nums">
                            <span className="font-semibold text-ink">
                              {cat.multiplier.toFixed(2)}x
                            </span>
                            <span className="text-ink-muted" aria-hidden="true">
                              ·
                            </span>
                            <span className="text-ink-secondary">
                              {cat.sampleCount}{" "}
                              {cat.sampleCount === 1 ? "task" : "tasks"}
                            </span>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="mt-2 text-xs text-ink-secondary">
                      Category-specific multipliers appear automatically once you
                      complete timed tasks tagged with a category.
                    </p>
                  )}
                </div>
              </div>
            ) : (
              <p className="mt-4 text-xs text-ink-secondary">
                Velocity data is temporarily unavailable. Click Recalculate
                Velocity to refresh.
              </p>
            )}
          </section>

          {/* Calendar Feed & Email Reminders Card */}
          <section
            id="settings-calendar"
            aria-labelledby="calendar-reminders-heading"
            data-testid="calendar-reminders-settings-card"
            className="surface-card scroll-mt-20 rounded-xl p-6"
          >
            <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
              <div>
                <h2
                  id="calendar-reminders-heading"
                  className="flex items-center gap-2 text-base font-semibold text-ink"
                >
                  <Calendar className="h-4 w-4 text-brand" aria-hidden="true" />
                  <span>Calendar sync &amp; email reminders</span>
                </h2>
                <p className="mt-1 text-xs text-ink-secondary">
                  Subscribe with 1 click in Google Calendar, Apple, or Outlook,
                  and control clean opt-in email reminders &amp; morning
                  briefings.
                </p>
              </div>
            </div>

            <form onSubmit={handleSaveNotifPrefs} className="mt-5 space-y-5">
              <div className="flex items-center justify-between gap-4 rounded-lg border border-line bg-subtle/60 px-4 py-3">
                <div className="min-w-0">
                  <p className="flex items-center gap-2 text-sm font-medium text-ink">
                    <Mail
                      className="h-4 w-4 shrink-0 text-brand"
                      aria-hidden="true"
                    />
                    <span>
                      Enable opt-in email reminders &amp; morning briefing
                    </span>
                  </p>
                  <p className="mt-0.5 text-xs text-ink-secondary">
                    Only tasks where you explicitly opt into email reminders
                    will send clean, focused alerts with a Google Calendar &amp;
                    .ics option.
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
                  <span className="h-6 w-11 rounded-full bg-slate-300 transition-colors peer-checked:bg-teal-700 peer-focus-visible:ring-2 peer-focus-visible:ring-teal-600 peer-focus-visible:ring-offset-2 dark:bg-slate-700 dark:peer-checked:bg-teal-500" />
                  <span className="pointer-events-none absolute left-0.5 top-0.5 h-5 w-5 rounded-full bg-white shadow-xs transition-transform peer-checked:translate-x-5" />
                </label>
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <label
                    htmlFor="daily-digest-hour"
                    className="flex items-center gap-1.5 text-sm font-medium text-ink"
                  >
                    <Mail
                      className="h-3.5 w-3.5 text-ink-muted"
                      aria-hidden="true"
                    />
                    <span>Daily morning briefing hour</span>
                  </label>
                  <select
                    id="daily-digest-hour"
                    value={dailyDigestHour}
                    onChange={(e) =>
                      setDailyDigestHour(Number.parseInt(e.target.value, 10))
                    }
                    className="min-h-[40px] w-full rounded-lg border border-line-strong bg-surface px-3 font-mono text-sm tabular-nums text-ink focus:border-teal-600 focus:outline-none focus:ring-2 focus:ring-teal-600/15 dark:focus:border-teal-400"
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
              <div className="space-y-3 border-t border-line pt-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="flex items-center gap-1.5 text-sm font-medium text-ink">
                      <Calendar
                        className="h-3.5 w-3.5 text-brand"
                        aria-hidden="true"
                      />
                      <span>Personal Calendar Feed</span>
                    </p>
                    <p className="text-xs text-ink-secondary">
                      Subscribe directly in Google Calendar or copy the private
                      iCal URL for Apple Calendar &amp; Outlook (includes 15m
                      VALARM alerts).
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
                      className="inline-flex min-h-[38px] items-center gap-2 whitespace-nowrap rounded-lg bg-teal-700 px-3.5 py-2 text-xs font-medium text-white transition-colors hover:bg-teal-800 dark:bg-teal-500 dark:text-slate-950 dark:hover:bg-teal-400"
                    >
                      <Calendar className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Add to Google Calendar</span>
                      <ExternalLink
                        className="h-3 w-3 opacity-80"
                        aria-hidden="true"
                      />
                    </a>
                    <a
                      href={webcalFeedUrl}
                      data-testid="webcal-open-link"
                      className="inline-flex min-h-[38px] items-center gap-1.5 whitespace-nowrap rounded-lg border border-line-strong bg-surface px-3.5 py-2 text-xs font-medium text-ink transition-colors hover:bg-surface-hover"
                    >
                      <Calendar
                        className="h-3.5 w-3.5 text-ink-muted"
                        aria-hidden="true"
                      />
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
                    className="min-h-[40px] flex-1 rounded-lg border border-line bg-subtle px-3 font-mono text-xs text-ink-secondary focus:outline-none"
                  />
                  <motion.button
                    type="button"
                    whileTap={TACTILE_TAP}
                    disabled={!webcalFeedUrl}
                    onClick={() => handleCopyFeedUrl("webcal")}
                    data-testid="copy-webcal-btn"
                    className="inline-flex min-h-[40px] shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-line-strong bg-surface px-3.5 text-xs font-medium text-ink transition-colors hover:bg-surface-hover disabled:opacity-50"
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
                    className="inline-flex min-h-[40px] shrink-0 cursor-pointer items-center justify-center rounded-lg border border-line bg-surface px-3 text-xs font-medium text-ink-secondary transition-colors hover:bg-surface-hover hover:text-ink disabled:opacity-50"
                  >
                    {copiedFeedKind === "https" ? "Copied HTTPS" : "Copy HTTPS"}
                  </button>
                </div>
              </div>

              <div className="flex justify-end border-t border-line pt-4">
                <Button type="submit" loading={savingNotif}>
                  Save reminder settings
                </Button>
              </div>
            </form>
          </section>

          {/* Developer & Integrations Hub */}
          <div id="settings-integrations" className="scroll-mt-20">
            <IntegrationsPanel />
          </div>

          {/* Categories & Tags Management */}
          <div
            id="settings-taxonomy"
            className="grid scroll-mt-20 grid-cols-1 gap-6 md:grid-cols-2"
          >
            <section className="surface-card rounded-xl p-6">
              <h2 className="text-base font-semibold text-ink">Categories</h2>
              <p className="mt-1 text-xs text-ink-secondary">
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
                    className="min-h-[40px] flex-1 rounded-lg border border-line-strong bg-surface px-3 text-sm text-ink placeholder:text-ink-muted focus:border-teal-600 focus:outline-none dark:focus:border-teal-400"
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
                      className={`h-6 w-6 cursor-pointer rounded-full transition-transform hover:scale-105 ${
                        newCategoryColor === hex
                          ? "ring-2 ring-teal-600 ring-offset-2 dark:ring-offset-slate-900"
                          : ""
                      }`}
                      style={{ backgroundColor: hex }}
                    />
                  ))}
                </div>
              </form>

              <ul className="mt-5 divide-y divide-line border-t border-line">
                {categories.length === 0 ? (
                  <li className="py-4 text-xs text-ink-muted">
                    No categories created yet.
                  </li>
                ) : (
                  categories.map((cat) => (
                    <li
                      key={cat.id}
                      className="flex items-center justify-between py-2.5 text-sm"
                    >
                      <span className="inline-flex items-center gap-2.5 font-medium text-ink">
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
                        className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-md text-ink-muted transition-colors hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/40 dark:hover:text-rose-400"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </li>
                  ))
                )}
              </ul>
            </section>

            <section className="surface-card rounded-xl p-6">
              <h2 className="text-base font-semibold text-ink">Tags</h2>
              <p className="mt-1 text-xs text-ink-secondary">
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
                  className="min-h-[40px] flex-1 rounded-lg border border-line-strong bg-surface px-3 text-sm text-ink placeholder:text-ink-muted focus:border-teal-600 focus:outline-none dark:focus:border-teal-400"
                />
                <Button type="submit" size="md" loading={taxonomyBusy}>
                  <Plus className="h-4 w-4" aria-hidden="true" />
                  Add
                </Button>
              </form>

              <ul className="mt-5 divide-y divide-line border-t border-line">
                {tags.length === 0 ? (
                  <li className="py-4 text-xs text-ink-muted">
                    No tags created yet.
                  </li>
                ) : (
                  tags.map((tag) => (
                    <li
                      key={tag.id}
                      className="flex items-center justify-between py-2.5 text-sm"
                    >
                      <span className="font-mono text-xs font-medium text-ink">
                        #{tag.name}
                      </span>
                      <button
                        type="button"
                        onClick={() => handleDeleteTag(tag.id)}
                        aria-label={`Delete tag "${tag.name}"`}
                        className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-md text-ink-muted transition-colors hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/40 dark:hover:text-rose-400"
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
      </div>
    </div>
  );
}
