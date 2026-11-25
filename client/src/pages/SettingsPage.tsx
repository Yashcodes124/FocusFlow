import React, { useEffect, useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { AnimatePresence, motion } from "framer-motion";
import {
  Bell,
  Calendar,
  Check,
  CheckCircle2,
  Copy,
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
import type { Category, Tag } from "../features/tasks/types";
import { extractApiErrorMessage } from "../lib/api";
import { useToast } from "../context/toastContextValue";
import { Button } from "../components/ui/Button";
import { InputField, SelectField } from "../components/ui/FormFields";
import { ErrorBanner } from "../components/ui/States";
import { FOCUS_EASE, TACTILE_TAP } from "../components/motion/motionTokens";

const SWATCHES = ["#2563EB", "#0D9488", "#16A34A", "#D97706", "#DC2626", "#475569"];

export function SettingsPage() {
  const { user, updateProfile } = useAuth();
  const toast = useToast();
  const [profileSaved, setProfileSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Taxonomy state
  const [categories, setCategories] = useState<Category[]>([]);
  const [tags, setTags] = useState<Tag[]>([]);
  const [newCategoryName, setNewCategoryName] = useState("");
  const [newCategoryColor, setNewCategoryColor] = useState("#2563EB");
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

  const {
    register,
    handleSubmit,
    reset,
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
    },
  });

  useEffect(() => {
    if (!user) return;
    reset({
      name: user.name,
      timezone: user.timezone,
      theme: user.theme,
      focusDurationMinutes: user.focusDurationMinutes,
      shortBreakMinutes: user.shortBreakMinutes,
      longBreakMinutes: user.longBreakMinutes,
    });
  }, [user, reset]);

  useEffect(() => {
    let active = true;
    Promise.all([
      taskService.listCategories(),
      taskService.listTags(),
      notificationPreferencesService.get().catch(() => null),
    ])
      .then(([cats, tagList, prefs]) => {
        if (!active) return;
        setCategories(cats);
        setTags(tagList);
        if (prefs) {
          setNotifPrefs(prefs);
          setEmailRemindersEnabled(prefs.emailRemindersEnabled);
          setDailyDigestHour(prefs.dailyDigestHour);
          setNotifTimezone(prefs.timezone);
        }
      })
      .catch((err) => {
        if (!active) return;
        setError(
          extractApiErrorMessage(err, "Failed to load settings data."),
        );
      });
    return () => {
      active = false;
    };
  }, []);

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
      });
      setProfileSaved(true);
      toast.success("Preferences saved", {
        description: "Your profile and timer defaults are up to date.",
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
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
          Settings
        </h1>
        <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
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
      <section className="rounded-xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
        <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
          Profile &amp; focus preferences
        </h2>
        <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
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

          <div className="flex justify-end">
            <Button type="submit" loading={isSubmitting}>
              Save preferences
            </Button>
          </div>
        </form>
      </section>

      {/* Calendar Feed & Email Reminders Card */}
      <section
        aria-labelledby="calendar-reminders-heading"
        data-testid="calendar-reminders-settings-card"
        className="rounded-xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900"
      >
        <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <h2
              id="calendar-reminders-heading"
              className="flex items-center gap-2 text-base font-semibold text-slate-900 dark:text-slate-100"
            >
              <Calendar
                className="h-4 w-4 text-blue-600 dark:text-blue-400"
                aria-hidden="true"
              />
              Calendar feed &amp; email reminders
            </h2>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              Subscribe to your live iCal feed in Google, Apple, or Outlook
              Calendar and control opt-in email reminders &amp; morning briefings.
            </p>
          </div>
        </div>

        <form onSubmit={handleSaveNotifPrefs} className="mt-5 space-y-5">
          <div className="flex items-center justify-between gap-4 rounded-lg border border-slate-200 bg-slate-50/70 px-4 py-3 dark:border-slate-800 dark:bg-slate-950/50">
            <div className="min-w-0">
              <p className="flex items-center gap-1.5 text-sm font-medium text-slate-900 dark:text-slate-100">
                <Bell className="h-3.5 w-3.5 text-slate-500" aria-hidden="true" />
                Enable opt-in email reminders &amp; morning briefing
              </p>
              <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                Only tasks where you explicitly opt into email reminders will send
                alerts, plus your daily summary.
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
              <span className="h-6 w-11 rounded-full bg-slate-300 transition-colors peer-checked:bg-blue-600 peer-focus-visible:ring-2 peer-focus-visible:ring-blue-600 peer-focus-visible:ring-offset-2 dark:bg-slate-700" />
              <span className="pointer-events-none absolute left-0.5 top-0.5 h-5 w-5 rounded-full bg-white shadow-xs transition-transform peer-checked:translate-x-5" />
            </label>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <label
                htmlFor="daily-digest-hour"
                className="block text-sm font-medium text-slate-700 dark:text-slate-200"
              >
                Daily morning briefing hour
              </label>
              <select
                id="daily-digest-hour"
                value={dailyDigestHour}
                onChange={(e) =>
                  setDailyDigestHour(Number.parseInt(e.target.value, 10))
                }
                className="min-h-[40px] w-full rounded-lg border border-slate-300 bg-white px-3 font-mono text-sm tabular-nums text-slate-900 focus:border-blue-600 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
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

          {/* Personal Subscribable Calendar Feed URL */}
          <div className="space-y-2.5 border-t border-slate-200 pt-5 dark:border-slate-800">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                  Personal Calendar Feed URL
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Private subscribable iCal feed with 15-minute VALARM alerts for
                  pending tasks &amp; deep-work blocks.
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

            <div className="flex flex-col gap-2 sm:flex-row">
              <label htmlFor="calendar-feed-url" className="sr-only">
                Personal Calendar Feed URL
              </label>
              <input
                id="calendar-feed-url"
                type="text"
                readOnly
                value={webcalFeedUrl || "Loading personal feed URL…"}
                className="min-h-[40px] flex-1 rounded-lg border border-slate-200 bg-slate-50 px-3 font-mono text-xs text-slate-700 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-300"
              />
              <motion.button
                type="button"
                whileTap={TACTILE_TAP}
                disabled={!webcalFeedUrl}
                onClick={() => handleCopyFeedUrl("webcal")}
                data-testid="copy-webcal-btn"
                className="inline-flex min-h-[40px] shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 text-xs font-medium text-slate-800 transition-colors hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:hover:bg-slate-800"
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
                className="inline-flex min-h-[40px] shrink-0 cursor-pointer items-center justify-center rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-50 hover:text-slate-900 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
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

      {/* Categories & Tags Management */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <section className="rounded-xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            Categories
          </h2>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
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
                className="min-h-[40px] flex-1 rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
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
                      ? "ring-2 ring-blue-600 ring-offset-2 dark:ring-offset-slate-900"
                      : ""
                  }`}
                  style={{ backgroundColor: hex }}
                />
              ))}
            </div>
          </form>

          <ul className="mt-5 divide-y divide-slate-200 border-t border-slate-200 dark:divide-slate-800 dark:border-slate-800">
            {categories.length === 0 ? (
              <li className="py-4 text-xs text-slate-500 dark:text-slate-400">
                No categories created yet.
              </li>
            ) : (
              categories.map((cat) => (
                <li
                  key={cat.id}
                  className="flex items-center justify-between py-2.5 text-sm"
                >
                  <span className="inline-flex items-center gap-2.5 font-medium text-slate-800 dark:text-slate-200">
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
                    className="flex h-8 w-8 items-center justify-center rounded-md text-slate-400 hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950/40 dark:hover:text-red-400"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </li>
              ))
            )}
          </ul>
        </section>

        <section className="rounded-xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            Tags
          </h2>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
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
              className="min-h-[40px] flex-1 rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            />
            <Button type="submit" size="md" loading={taxonomyBusy}>
              <Plus className="h-4 w-4" aria-hidden="true" />
              Add
            </Button>
          </form>

          <ul className="mt-5 divide-y divide-slate-200 border-t border-slate-200 dark:divide-slate-800 dark:border-slate-800">
            {tags.length === 0 ? (
              <li className="py-4 text-xs text-slate-500 dark:text-slate-400">
                No tags created yet.
              </li>
            ) : (
              tags.map((tag) => (
                <li
                  key={tag.id}
                  className="flex items-center justify-between py-2.5 text-sm"
                >
                  <span className="font-medium text-slate-800 dark:text-slate-200">
                    #{tag.name}
                  </span>
                  <button
                    type="button"
                    onClick={() => handleDeleteTag(tag.id)}
                    aria-label={`Delete tag "${tag.name}"`}
                    className="flex h-8 w-8 items-center justify-center rounded-md text-slate-400 hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950/40 dark:hover:text-red-400"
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
