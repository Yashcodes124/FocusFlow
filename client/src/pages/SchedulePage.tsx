import React, { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import {
  AlertTriangle,
  ArrowRight,
  Calendar,
  Check,
  ChevronLeft,
  ChevronRight,
  Info,
  Lock,
  Plus,
  RefreshCw,
  Sparkles,
  Timer,
  Trash2,
  Unlink,
  Wand2,
  X,
} from "lucide-react";
import {
  scheduleService,
  type CalendarConnectionStatusDTO,
  type DayScheduleDTO,
  type ProposedBlockDTO,
  type RippleRebalancePreviewDTO,
  type UnscheduledTaskDTO,
} from "../features/schedule/services/scheduleService";
import { extractApiErrorMessage } from "../lib/api";
import { useToast } from "../context/toastContextValue";
import { Button } from "../components/ui/Button";
import { Modal } from "../components/ui/Modal";
import { ErrorBanner } from "../components/ui/States";

const HOUR_ROW_HEIGHT = 68; // px per hour

function toLocalDateKey(date: Date, timeZone?: string): string {
  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(date);
    const y = parts.find((p) => p.type === "year")?.value;
    const m = parts.find((p) => p.type === "month")?.value;
    const d = parts.find((p) => p.type === "day")?.value;
    if (y && m && d) return `${y}-${m}-${d}`;
  } catch {
    // fallback below
  }
  return date.toISOString().slice(0, 10);
}

function shiftDateKey(dateKey: string, deltaDays: number): string {
  const [y, m, d] = dateKey.split("-").map(Number);
  const dt = new Date(Date.UTC(y!, m! - 1, d!));
  dt.setUTCDate(dt.getUTCDate() + deltaDays);
  return dt.toISOString().slice(0, 10);
}

function formatDateHeading(dateKey: string): string {
  const [y, m, d] = dateKey.split("-").map(Number);
  const dt = new Date(Date.UTC(y!, m! - 1, d!, 12, 0, 0));
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "UTC",
    weekday: "long",
    month: "short",
    day: "numeric",
  }).format(dt);
}

function formatHourLabel(hour: number): string {
  const normalized = ((hour % 24) + 24) % 24;
  const suffix = normalized >= 12 ? "PM" : "AM";
  const display = normalized % 12 === 0 ? 12 : normalized % 12;
  return `${display} ${suffix}`;
}

function getMinutesOfDayInTimezone(iso: string, timeZone: string): number {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).formatToParts(new Date(iso));
    const h = Number.parseInt(
      parts.find((p) => p.type === "hour")?.value ?? "0",
      10,
    );
    const m = Number.parseInt(
      parts.find((p) => p.type === "minute")?.value ?? "0",
      10,
    );
    return (h === 24 ? 0 : h) * 60 + m;
  } catch {
    const d = new Date(iso);
    return d.getUTCHours() * 60 + d.getUTCMinutes();
  }
}

function formatTimeRange(startIso: string, endIso: string, timeZone: string): string {
  try {
    const fmt = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hour: "numeric",
      minute: "2-digit",
    });
    return `${fmt.format(new Date(startIso))} – ${fmt.format(new Date(endIso))}`;
  } catch {
    return `${startIso.slice(11, 16)} – ${endIso.slice(11, 16)}`;
  }
}

function buildZonedIso(dateKey: string, hhmm: string, timeZone: string): string {
  const [hStr, mStr] = hhmm.split(":");
  const hour = Number.parseInt(hStr ?? "9", 10) || 0;
  const minute = Number.parseInt(mStr ?? "0", 10) || 0;
  const [y, mo, d] = dateKey.split("-").map(Number);
  const guess = Date.UTC(y!, mo! - 1, d!, hour, minute, 0, 0);

  const wallMs = (epochMs: number): number => {
    try {
      const parts = new Intl.DateTimeFormat("en-US", {
        timeZone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hourCycle: "h23",
      }).formatToParts(new Date(epochMs));
      const map: Record<string, number> = {};
      for (const p of parts) {
        if (p.type !== "literal") map[p.type] = Number.parseInt(p.value, 10) || 0;
      }
      const hr = map.hour === 24 ? 0 : (map.hour ?? 0);
      return Date.UTC(
        map.year ?? y!,
        (map.month ?? mo!) - 1,
        map.day ?? d!,
        hr,
        map.minute ?? 0,
        map.second ?? 0,
      );
    } catch {
      return epochMs;
    }
  };

  let utcMs = guess;
  for (let i = 0; i < 2; i++) {
    const diff = guess - wallMs(utcMs);
    if (diff === 0) break;
    utcMs += diff;
  }
  return new Date(utcMs).toISOString();
}

export function SchedulePage() {
  const toast = useToast();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  const [selectedDate, setSelectedDate] = useState<string>(() =>
    toLocalDateKey(new Date()),
  );
  const [schedule, setSchedule] = useState<DayScheduleDTO | null>(null);
  const [calendarStatus, setCalendarStatus] =
    useState<CalendarConnectionStatusDTO | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Glass-Box Ghost Blocks state
  const [proposedBlocks, setProposedBlocks] = useState<ProposedBlockDTO[]>([]);
  const [unscheduledTasks, setUnscheduledTasks] = useState<UnscheduledTaskDTO[]>(
    [],
  );
  const [proposing, setProposing] = useState(false);
  const [locking, setLocking] = useState(false);

  // Ripple Rebalance modal state
  const [rebalancePreview, setRebalancePreview] =
    useState<RippleRebalancePreviewDTO | null>(null);
  const [loadingRebalance, setLoadingRebalance] = useState(false);
  const [committingRebalance, setCommittingRebalance] = useState(false);

  // Manual Meeting quick popover
  const [meetingPopoverOpen, setMeetingPopoverOpen] = useState(false);
  const [meetingTitle, setMeetingTitle] = useState("");
  const [meetingStart, setMeetingStart] = useState("10:00");
  const [meetingEnd, setMeetingEnd] = useState("11:00");
  const [savingMeeting, setSavingMeeting] = useState(false);

  // Google Calendar popover
  const [calendarPopoverOpen, setCalendarPopoverOpen] = useState(false);
  const [syncingCalendar, setSyncingCalendar] = useState(false);
  const [updatingWriteBack, setUpdatingWriteBack] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);

  // Current time tick (for Today indicator line)
  const [nowTick, setNowTick] = useState(() => Date.now());

  useEffect(() => {
    const timer = window.setInterval(() => setNowTick(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  // Show OAuth callback toast if redirected from Google
  useEffect(() => {
    const calParam = searchParams.get("calendar");
    if (!calParam) return;
    if (calParam === "connected") {
      toast.success("Google Calendar connected", {
        description: "Your meetings are syncing into FocusFlow.",
      });
    } else if (calParam === "error") {
      toast.error("Google Calendar connection failed", {
        description: "Please try connecting again or use manual busy blocks.",
      });
    }
    const next = new URLSearchParams(searchParams);
    next.delete("calendar");
    setSearchParams(next, { replace: true });
  }, [searchParams, setSearchParams, toast]);

  const fetchDayData = useCallback(async (dateKey: string) => {
    setError(null);
    try {
      const [dayData, calStatus] = await Promise.all([
        scheduleService.getDaySchedule(dateKey),
        scheduleService.getCalendarStatus().catch(() => null),
      ]);
      setSchedule(dayData);
      if (calStatus) setCalendarStatus(calStatus);
    } catch (err) {
      setError(extractApiErrorMessage(err, "Failed to load day schedule."));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    Promise.all([
      scheduleService.getDaySchedule(selectedDate),
      scheduleService.getCalendarStatus().catch(() => null),
    ])
      .then(([dayData, calStatus]) => {
        if (!active) return;
        setSchedule(dayData);
        if (calStatus) setCalendarStatus(calStatus);
        setError(null);
        setProposedBlocks([]);
        setUnscheduledTasks([]);
      })
      .catch((err) => {
        if (!active) return;
        setError(extractApiErrorMessage(err, "Failed to load day schedule."));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [selectedDate]);

  const timezone = schedule?.timezone || "UTC";
  const workdayStartHour = schedule?.workdayStartHour ?? 9;
  const workdayEndHour = schedule?.workdayEndHour ?? 18;
  const totalHours = Math.max(1, workdayEndHour - workdayStartHour);
  const gridHeightPx = totalHours * HOUR_ROW_HEIGHT;
  const todayKey = useMemo(
    () => toLocalDateKey(new Date(nowTick), timezone),
    [nowTick, timezone],
  );
  const isToday = selectedDate === todayKey;

  const hours = useMemo(
    () => Array.from({ length: totalHours }, (_, idx) => workdayStartHour + idx),
    [totalHours, workdayStartHour],
  );

  const conflictSet = useMemo(
    () => new Set(schedule?.conflicts ?? []),
    [schedule?.conflicts],
  );

  const computeVerticalPosition = useCallback(
    (startIso: string, endIso: string) => {
      const startMin = getMinutesOfDayInTimezone(startIso, timezone);
      const endMin = getMinutesOfDayInTimezone(endIso, timezone);
      const workStartMin = workdayStartHour * 60;
      const workEndMin = workdayEndHour * 60;
      const clippedStart = Math.max(workStartMin, Math.min(workEndMin, startMin));
      const clippedEnd = Math.max(clippedStart + 15, Math.min(workEndMin, endMin));
      const top = ((clippedStart - workStartMin) / 60) * HOUR_ROW_HEIGHT;
      const height = Math.max(
        34,
        ((clippedEnd - clippedStart) / 60) * HOUR_ROW_HEIGHT,
      );
      return { top, height };
    },
    [timezone, workdayStartHour, workdayEndHour],
  );

  const nowIndicatorTop = useMemo(() => {
    if (!isToday) return null;
    const nowMin = getMinutesOfDayInTimezone(
      new Date(nowTick).toISOString(),
      timezone,
    );
    const workStartMin = workdayStartHour * 60;
    const workEndMin = workdayEndHour * 60;
    if (nowMin < workStartMin || nowMin > workEndMin) return null;
    return ((nowMin - workStartMin) / 60) * HOUR_ROW_HEIGHT;
  }, [isToday, nowTick, timezone, workdayStartHour, workdayEndHour]);

  // --- Handlers ---

  const handleAutoPlan = async () => {
    setProposing(true);
    setError(null);
    try {
      const result = await scheduleService.proposeSchedule(selectedDate);
      setProposedBlocks(result.proposedBlocks);
      setUnscheduledTasks(result.unscheduledTasks);
      if (result.proposedBlocks.length === 0) {
        toast.info("No open tasks to schedule", {
          description:
            result.unscheduledTasks.length > 0
              ? `${result.unscheduledTasks.length} tasks did not fit remaining windows.`
              : "Add tasks due on or before this date to auto-plan.",
        });
      } else {
        toast.success(
          `Proposed ${result.proposedBlocks.length} focus ${result.proposedBlocks.length === 1 ? "block" : "blocks"}`,
          { description: "Review the dashed ghost blocks, then click Lock Plan." },
        );
      }
    } catch (err) {
      const msg = extractApiErrorMessage(err, "Failed to propose schedule.");
      setError(msg);
      toast.error("Auto-plan failed", { description: msg });
    } finally {
      setProposing(false);
    }
  };

  const handleLockPlan = async () => {
    if (proposedBlocks.length === 0) return;
    setLocking(true);
    setError(null);
    try {
      const locked = await scheduleService.lockBlocks(
        proposedBlocks.map((b) => ({
          taskId: b.taskId,
          title: b.title,
          startAt: b.startAt,
          endAt: b.endAt,
          windowType: b.windowType,
        })),
      );
      setProposedBlocks([]);
      setUnscheduledTasks([]);
      toast.success(
        `Locked ${locked.length} focus ${locked.length === 1 ? "block" : "blocks"}`,
      );
      await fetchDayData(selectedDate);
    } catch (err) {
      const msg = extractApiErrorMessage(err, "Could not lock proposed blocks.");
      setError(msg);
      toast.error("Lock plan failed", { description: msg });
    } finally {
      setLocking(false);
    }
  };

  const handleRemoveGhostBlock = (taskId: string, startAt: string) => {
    setProposedBlocks((prev) =>
      prev.filter((b) => !(b.taskId === taskId && b.startAt === startAt)),
    );
  };

  const handleDeleteBlock = async (blockId: string, title: string) => {
    try {
      await scheduleService.deleteBlock(blockId);
      toast.info("Focus block removed", { description: title });
      await fetchDayData(selectedDate);
    } catch (err) {
      toast.error("Could not delete block", {
        description: extractApiErrorMessage(err),
      });
    }
  };

  const handleAddManualMeeting = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = meetingTitle.trim();
    if (!trimmed) {
      toast.error("Enter a meeting title");
      return;
    }
    const startAt = buildZonedIso(selectedDate, meetingStart, timezone);
    const endAt = buildZonedIso(selectedDate, meetingEnd, timezone);
    if (Date.parse(endAt) <= Date.parse(startAt)) {
      toast.error("End time must be after start time");
      return;
    }

    setSavingMeeting(true);
    try {
      await scheduleService.addManualEvent({ title: trimmed, startAt, endAt });
      setMeetingTitle("");
      setMeetingPopoverOpen(false);
      toast.success("Meeting added", { description: trimmed });
      await fetchDayData(selectedDate);
    } catch (err) {
      toast.error("Could not add meeting", {
        description: extractApiErrorMessage(err),
      });
    } finally {
      setSavingMeeting(false);
    }
  };

  const handleDeleteManualEvent = async (eventId: string, title: string) => {
    try {
      await scheduleService.deleteCalendarEvent(eventId);
      toast.info("Meeting removed", { description: title });
      await fetchDayData(selectedDate);
    } catch (err) {
      toast.error("Could not remove meeting", {
        description: extractApiErrorMessage(err),
      });
    }
  };

  const handlePreviewRebalance = async () => {
    setLoadingRebalance(true);
    try {
      const preview = await scheduleService.previewRebalance(selectedDate);
      setRebalancePreview(preview);
    } catch (err) {
      toast.error("Could not preview rebalance", {
        description: extractApiErrorMessage(err),
      });
    } finally {
      setLoadingRebalance(false);
    }
  };

  const handleCommitRebalance = async () => {
    if (!rebalancePreview) return;
    const moves = rebalancePreview.changes
      .filter((c) => c.outcome !== "UNCHANGED")
      .map((c) => ({
        blockId: c.blockId,
        newStartAt: c.newStartAt,
        newEndAt: c.newEndAt,
        dismiss: c.outcome === "UNSCHEDULED",
      }));

    if (moves.length === 0) {
      setRebalancePreview(null);
      return;
    }

    setCommittingRebalance(true);
    try {
      await scheduleService.commitRebalance(moves);
      setRebalancePreview(null);
      toast.success("Schedule rebalanced", {
        description: `Moved ${rebalancePreview.movedCount} ${rebalancePreview.movedCount === 1 ? "block" : "blocks"} around your meetings.`,
      });
      await fetchDayData(selectedDate);
    } catch (err) {
      toast.error("Rebalance commit failed", {
        description: extractApiErrorMessage(err),
      });
    } finally {
      setCommittingRebalance(false);
    }
  };

  const handleConnectGoogle = async () => {
    try {
      const { url } = await scheduleService.getGoogleAuthUrl();
      window.location.href = url;
    } catch (err) {
      toast.error("Google Calendar unavailable", {
        description: extractApiErrorMessage(err),
      });
    }
  };

  const handleSyncGoogle = async () => {
    setSyncingCalendar(true);
    try {
      const res = await scheduleService.syncCalendar();
      toast.success("Calendar synced", {
        description: `Updated ${res.upsertedCount} events, removed ${res.deletedCount}.`,
      });
      await fetchDayData(selectedDate);
    } catch (err) {
      toast.error("Sync failed", { description: extractApiErrorMessage(err) });
    } finally {
      setSyncingCalendar(false);
    }
  };

  const handleToggleWriteBack = async () => {
    if (!calendarStatus) return;
    setUpdatingWriteBack(true);
    try {
      const updated = await scheduleService.updateCalendarSettings(
        !calendarStatus.writeBackEnabled,
      );
      setCalendarStatus(updated);
      toast.success(
        updated.writeBackEnabled
          ? "Calendar write-back enabled"
          : "Calendar write-back disabled",
      );
    } catch (err) {
      toast.error("Could not update calendar setting", {
        description: extractApiErrorMessage(err),
      });
    } finally {
      setUpdatingWriteBack(false);
    }
  };

  const handleDisconnectGoogle = async () => {
    setDisconnecting(true);
    try {
      await scheduleService.disconnectCalendar();
      setCalendarPopoverOpen(false);
      toast.info("Google Calendar disconnected");
      await fetchDayData(selectedDate);
    } catch (err) {
      toast.error("Disconnect failed", {
        description: extractApiErrorMessage(err),
      });
    } finally {
      setDisconnecting(false);
    }
  };

  const nonManagedEvents = useMemo(
    () => (schedule?.events ?? []).filter((e) => !e.isFocusFlowManaged),
    [schedule?.events],
  );

  return (
    <div className="space-y-6" data-testid="schedule-page">
      {/* Header Row */}
      <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <p className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
            Glass-Box Day Timeline · {timezone} · {formatHourLabel(workdayStartHour)} –{" "}
            {formatHourLabel(workdayEndHour)}
          </p>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
            {formatDateHeading(selectedDate)}
          </h1>
        </div>

        {/* Controls Bar */}
        <div className="flex flex-wrap items-center gap-2">
          {/* Date Switcher */}
          <div
            className="inline-flex items-center rounded-lg border border-zinc-200 bg-white p-0.5 dark:border-zinc-800 dark:bg-zinc-900"
            role="group"
            aria-label="Date navigation"
          >
            <button
              type="button"
              onClick={() => setSelectedDate((d) => shiftDateKey(d, -1))}
              aria-label="Previous day"
              className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-md text-zinc-600 transition-colors hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
            >
              <ChevronLeft className="h-4 w-4" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => setSelectedDate(todayKey)}
              className={`h-8 cursor-pointer rounded-md px-3 text-xs font-medium whitespace-nowrap transition-colors ${
                isToday
                  ? "bg-teal-50 text-teal-800 dark:bg-teal-950/60 dark:text-teal-300"
                  : "text-zinc-700 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800"
              }`}
            >
              Today
            </button>
            <button
              type="button"
              onClick={() => setSelectedDate((d) => shiftDateKey(d, 1))}
              aria-label="Next day"
              data-testid="schedule-next-day-btn"
              className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-md text-zinc-600 transition-colors hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
            >
              <ChevronRight className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>

          {/* Add Meeting Popover Trigger */}
          <div className="relative">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                setMeetingPopoverOpen((o) => !o);
                setCalendarPopoverOpen(false);
              }}
              data-testid="add-meeting-btn"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              Add Meeting
            </Button>

            {meetingPopoverOpen && (
              <form
                onSubmit={handleAddManualMeeting}
                data-testid="add-meeting-popover"
                className="absolute right-0 z-30 mt-2 w-80 rounded-xl border border-zinc-200 bg-white p-4 shadow-lg dark:border-zinc-800 dark:bg-zinc-900"
              >
                <div className="mb-3 flex items-center justify-between">
                  <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                    Block Manual Meeting
                  </h2>
                  <button
                    type="button"
                    aria-label="Close meeting popover"
                    onClick={() => setMeetingPopoverOpen(false)}
                    className="rounded p-1 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
                  >
                    <X className="h-4 w-4" aria-hidden="true" />
                  </button>
                </div>

                <div className="space-y-3">
                  <div>
                    <label
                      htmlFor="manual-meeting-title"
                      className="mb-1 block text-xs font-medium text-zinc-700 dark:text-zinc-300"
                    >
                      Title
                    </label>
                    <input
                      id="manual-meeting-title"
                      type="text"
                      required
                      placeholder="e.g., Product Sync"
                      value={meetingTitle}
                      onChange={(e) => setMeetingTitle(e.target.value)}
                      className="w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 focus:border-teal-600 focus:outline-none dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-2.5">
                    <div>
                      <label
                        htmlFor="manual-meeting-start"
                        className="mb-1 block text-xs font-medium text-zinc-700 dark:text-zinc-300"
                      >
                        Start
                      </label>
                      <input
                        id="manual-meeting-start"
                        type="time"
                        required
                        value={meetingStart}
                        onChange={(e) => setMeetingStart(e.target.value)}
                        className="w-full rounded-lg border border-zinc-300 bg-white px-2.5 py-2 font-mono text-sm tabular-nums text-zinc-900 focus:border-teal-600 focus:outline-none dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="manual-meeting-end"
                        className="mb-1 block text-xs font-medium text-zinc-700 dark:text-zinc-300"
                      >
                        End
                      </label>
                      <input
                        id="manual-meeting-end"
                        type="time"
                        required
                        value={meetingEnd}
                        onChange={(e) => setMeetingEnd(e.target.value)}
                        className="w-full rounded-lg border border-zinc-300 bg-white px-2.5 py-2 font-mono text-sm tabular-nums text-zinc-900 focus:border-teal-600 focus:outline-none dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                      />
                    </div>
                  </div>
                  <div className="flex justify-end gap-2 pt-1">
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => setMeetingPopoverOpen(false)}
                    >
                      Cancel
                    </Button>
                    <Button
                      type="submit"
                      size="sm"
                      loading={savingMeeting}
                      data-testid="save-manual-meeting-btn"
                    >
                      Save Meeting
                    </Button>
                  </div>
                </div>
              </form>
            )}
          </div>

          {/* Google Calendar Status Button & Popover */}
          <div className="relative">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                setCalendarPopoverOpen((o) => !o);
                setMeetingPopoverOpen(false);
              }}
              data-testid="google-calendar-status-btn"
            >
              <Calendar className="h-4 w-4" aria-hidden="true" />
              {calendarStatus?.connected
                ? "Google Synced"
                : "Google Calendar"}
            </Button>

            {calendarPopoverOpen && (
              <div
                data-testid="google-calendar-popover"
                className="absolute right-0 z-30 mt-2 w-80 rounded-xl border border-zinc-200 bg-white p-4 shadow-lg dark:border-zinc-800 dark:bg-zinc-900"
              >
                <div className="mb-2 flex items-center justify-between">
                  <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                    Google Calendar Sync
                  </h2>
                  <button
                    type="button"
                    aria-label="Close calendar menu"
                    onClick={() => setCalendarPopoverOpen(false)}
                    className="rounded p-1 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
                  >
                    <X className="h-4 w-4" aria-hidden="true" />
                  </button>
                </div>

                {!calendarStatus?.googleOAuthConfigured ? (
                  <div className="space-y-2 rounded-lg border border-zinc-200 bg-zinc-50 p-3 text-xs text-zinc-600 dark:border-zinc-800 dark:bg-zinc-950/60 dark:text-zinc-400">
                    <div className="flex items-start gap-2">
                      <Info
                        className="mt-0.5 h-4 w-4 shrink-0 text-teal-700 dark:text-teal-400"
                        aria-hidden="true"
                      />
                      <p className="leading-relaxed">
                        Manual meetings are active right now. To enable live
                        two-way Google Calendar sync, add{" "}
                        <code className="font-mono text-[11px] text-zinc-800 dark:text-zinc-200">
                          GOOGLE_CALENDAR_*
                        </code>{" "}
                        credentials in your server <code className="font-mono">.env</code>.
                      </p>
                    </div>
                  </div>
                ) : calendarStatus.connected ? (
                  <div className="space-y-3 text-xs">
                    <div className="text-zinc-600 dark:text-zinc-400">
                      Connected as{" "}
                      <strong className="font-medium text-zinc-900 dark:text-zinc-100">
                        {calendarStatus.accountEmail || "Google Account"}
                      </strong>
                      {calendarStatus.lastSyncedAt && (
                        <p className="mt-0.5 text-[11px] text-zinc-500">
                          Last synced{" "}
                          {new Date(calendarStatus.lastSyncedAt).toLocaleTimeString()}
                        </p>
                      )}
                    </div>

                    <label className="flex cursor-pointer items-center justify-between gap-2 rounded-lg border border-zinc-200 px-3 py-2 dark:border-zinc-800">
                      <span className="font-medium text-zinc-800 dark:text-zinc-200">
                        Write locked blocks to Google
                      </span>
                      <input
                        type="checkbox"
                        checked={calendarStatus.writeBackEnabled}
                        disabled={updatingWriteBack}
                        onChange={handleToggleWriteBack}
                        className="h-4 w-4 accent-teal-700"
                      />
                    </label>

                    <div className="flex items-center justify-between gap-2 pt-1">
                      <Button
                        size="sm"
                        variant="secondary"
                        loading={syncingCalendar}
                        onClick={handleSyncGoogle}
                      >
                        <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                        Sync Now
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        loading={disconnecting}
                        onClick={handleDisconnectGoogle}
                        className="text-rose-600 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-950/30"
                      >
                        <Unlink className="h-3.5 w-3.5" aria-hidden="true" />
                        Disconnect
                      </Button>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-3 text-xs text-zinc-600 dark:text-zinc-400">
                    <p>
                      Connect Google Calendar to automatically pull busy meetings
                      and optionally write back locked FocusFlow blocks.
                    </p>
                    <Button size="sm" onClick={handleConnectGoogle} className="w-full">
                      Connect Google Calendar
                    </Button>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Primary CTA: Auto-Plan Day */}
          <Button
            size="sm"
            loading={proposing}
            onClick={handleAutoPlan}
            data-testid="auto-plan-day-btn"
          >
            <Wand2 className="h-4 w-4" aria-hidden="true" />
            Auto-Plan Day
          </Button>
        </div>
      </div>

      {error && (
        <ErrorBanner
          message={error}
          onRetry={() => fetchDayData(selectedDate)}
        />
      )}

      {/* Conflicts Detected Amber Banner */}
      {schedule && schedule.conflicts.length > 0 && (
        <div
          role="alert"
          data-testid="schedule-conflict-banner"
          className="flex flex-col gap-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 sm:flex-row sm:items-center sm:justify-between dark:border-amber-800/80 dark:bg-amber-950/40"
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle
              className="mt-0.5 h-4 w-4 shrink-0 text-amber-700 dark:text-amber-400"
              aria-hidden="true"
            />
            <div className="text-sm">
              <p className="font-semibold text-amber-900 dark:text-amber-200">
                {schedule.conflicts.length} schedule{" "}
                {schedule.conflicts.length === 1 ? "conflict" : "conflicts"}{" "}
                detected
              </p>
              <p className="text-xs text-amber-800/90 dark:text-amber-300/90">
                A locked focus block overlaps a calendar meeting. Preview a
                conflict-free shift before applying.
              </p>
            </div>
          </div>
          <Button
            size="sm"
            variant="secondary"
            loading={loadingRebalance}
            onClick={handlePreviewRebalance}
            data-testid="ripple-rebalance-btn"
            className="border-amber-400 bg-amber-600 text-white hover:bg-amber-700 dark:border-amber-600 dark:bg-amber-600 dark:text-white dark:hover:bg-amber-500"
          >
            <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
            Conflicts Detected — Ripple Rebalance
          </Button>
        </div>
      )}

      {/* Sticky Glass-Box Approval Bar when Ghost Blocks are proposed */}
      {proposedBlocks.length > 0 && (
        <div
          data-testid="ghost-approval-bar"
          className="sticky top-16 z-20 flex flex-col gap-3 rounded-xl border border-teal-300 bg-white/95 px-4 py-3 shadow-sm backdrop-blur sm:flex-row sm:items-center sm:justify-between lg:top-4 dark:border-teal-800 dark:bg-zinc-900/95"
        >
          <div className="text-sm">
            <span className="font-semibold text-zinc-900 dark:text-zinc-100">
              {proposedBlocks.length}{" "}
              {proposedBlocks.length === 1 ? "block" : "blocks"} proposed
            </span>{" "}
            <span className="text-xs text-zinc-500 dark:text-zinc-400">
              ({unscheduledTasks.length} unscheduled)
            </span>
          </div>
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setProposedBlocks([]);
                setUnscheduledTasks([]);
              }}
              data-testid="discard-ghost-plan-btn"
            >
              Discard
            </Button>
            <Button
              size="sm"
              loading={locking}
              onClick={handleLockPlan}
              data-testid="lock-ghost-plan-btn"
            >
              <Lock className="h-3.5 w-3.5" aria-hidden="true" />
              Lock Plan
            </Button>
          </div>
        </div>
      )}

      {/* Main Hourly Day Timeline Grid */}
      <section
        aria-label="Hourly day timeline"
        className="overflow-hidden rounded-xl border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900"
      >
        {/* Legend Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-200 px-4 py-2.5 text-xs text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-xs bg-slate-600 dark:bg-slate-400" />
              Meetings ({nonManagedEvents.length})
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-xs bg-emerald-600 dark:bg-emerald-500" />
              Locked Focus ({schedule?.blocks.length ?? 0})
            </span>
            {proposedBlocks.length > 0 && (
              <span className="inline-flex items-center gap-1.5 text-teal-700 dark:text-teal-400">
                <span className="h-2.5 w-2.5 rounded-xs border border-dashed border-teal-600 bg-teal-100 dark:border-teal-400 dark:bg-teal-950" />
                Ghost Proposals ({proposedBlocks.length})
              </span>
            )}
          </div>
          <span className="font-mono tabular-nums">
            {totalHours}h workday
          </span>
        </div>

        {loading && !schedule ? (
          <div className="space-y-3 p-6">
            <div className="h-12 animate-pulse rounded-lg bg-zinc-100 dark:bg-zinc-800" />
            <div className="h-12 animate-pulse rounded-lg bg-zinc-100 dark:bg-zinc-800" />
            <div className="h-12 animate-pulse rounded-lg bg-zinc-100 dark:bg-zinc-800" />
          </div>
        ) : (
          <div className="relative overflow-x-auto">
            <div
              className="relative flex min-w-[540px]"
              style={{ height: `${gridHeightPx}px` }}
            >
              {/* Hour Gutter */}
              <div className="w-16 shrink-0 border-r border-zinc-200 bg-zinc-50/70 dark:border-zinc-800 dark:bg-zinc-950/40">
                {hours.map((hour) => (
                  <div
                    key={hour}
                    style={{ height: `${HOUR_ROW_HEIGHT}px` }}
                    className="relative pr-2 text-right"
                  >
                    <span className="relative -top-2 font-mono text-[11px] tabular-nums text-zinc-400 dark:text-zinc-500">
                      {formatHourLabel(hour)}
                    </span>
                  </div>
                ))}
              </div>

              {/* Timeline Canvas */}
              <div className="relative flex-1">
                {/* Hour Gridlines */}
                {hours.map((hour, idx) => (
                  <div
                    key={hour}
                    style={{
                      top: `${idx * HOUR_ROW_HEIGHT}px`,
                      height: `${HOUR_ROW_HEIGHT}px`,
                    }}
                    className="pointer-events-none absolute inset-x-0 border-b border-zinc-100 dark:border-zinc-800/70"
                  />
                ))}

                {/* Current-Time Indicator Line (Today only) */}
                {nowIndicatorTop !== null && (
                  <div
                    aria-label="Current time indicator"
                    style={{ top: `${nowIndicatorTop}px` }}
                    className="pointer-events-none absolute inset-x-0 z-20 flex items-center"
                  >
                    <span className="h-2 w-2 -translate-x-1 rounded-full bg-rose-600" />
                    <div className="h-px flex-1 bg-rose-600/80" />
                  </div>
                )}

                {/* Calendar Meetings (Solid Slate Cards) */}
                {nonManagedEvents.map((ev) => {
                  const pos = computeVerticalPosition(ev.startAt, ev.endAt);
                  return (
                    <div
                      key={ev.id}
                      data-testid="timeline-meeting-card"
                      style={{
                        top: `${pos.top + 2}px`,
                        height: `${Math.max(32, pos.height - 4)}px`,
                      }}
                      className="absolute left-2 right-2 z-10 flex items-start justify-between gap-2 overflow-hidden rounded-lg border border-slate-300 bg-slate-100 px-3 py-1.5 text-slate-900 sm:right-[51%] dark:border-slate-700 dark:bg-slate-800/90 dark:text-slate-100"
                    >
                      <div className="min-w-0">
                        <p className="truncate text-xs font-semibold">
                          {ev.title}
                        </p>
                        <p className="font-mono text-[11px] tabular-nums text-slate-600 dark:text-slate-300">
                          {formatTimeRange(ev.startAt, ev.endAt, timezone)} ·{" "}
                          {ev.source === "GOOGLE" ? "Google" : "Manual"}
                        </p>
                      </div>
                      {ev.source === "MANUAL" && (
                        <button
                          type="button"
                          onClick={() => handleDeleteManualEvent(ev.id, ev.title)}
                          aria-label={`Delete meeting "${ev.title}"`}
                          className="shrink-0 cursor-pointer rounded p-1 text-slate-500 transition-colors hover:bg-slate-200 hover:text-rose-600 dark:text-slate-400 dark:hover:bg-slate-700 dark:hover:text-rose-400"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  );
                })}

                {/* Locked Focus Blocks (Solid Emerald/Indigo Cards) */}
                {(schedule?.blocks ?? []).map((block) => {
                  const pos = computeVerticalPosition(block.startAt, block.endAt);
                  const isConflict = conflictSet.has(block.id);
                  const isDeep = block.windowType === "DEEP";
                  return (
                    <div
                      key={block.id}
                      data-testid="timeline-locked-block"
                      style={{
                        top: `${pos.top + 2}px`,
                        height: `${Math.max(36, pos.height - 4)}px`,
                      }}
                      className={`absolute left-2 right-2 z-10 flex items-start justify-between gap-2 overflow-hidden rounded-lg border px-3 py-1.5 sm:left-[50%] ${
                        isConflict
                          ? "border-amber-400 bg-amber-100/95 text-amber-950 ring-1 ring-amber-400 dark:border-amber-600 dark:bg-amber-950/80 dark:text-amber-100"
                          : isDeep
                            ? "border-emerald-300 bg-emerald-50 text-emerald-950 dark:border-emerald-800 dark:bg-emerald-950/75 dark:text-emerald-100"
                            : "border-indigo-300 bg-indigo-50 text-indigo-950 dark:border-indigo-800 dark:bg-indigo-950/75 dark:text-indigo-100"
                      }`}
                    >
                      <div className="min-w-0">
                        <p className="truncate text-xs font-semibold">
                          {block.title}
                        </p>
                        <p className="font-mono text-[11px] tabular-nums opacity-80">
                          {formatTimeRange(block.startAt, block.endAt, timezone)} ·{" "}
                          {isConflict
                            ? "Conflict"
                            : isDeep
                              ? "Deep Focus"
                              : "Shallow Focus"}
                        </p>
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          onClick={() => navigate(`/focus?taskId=${block.taskId}`)}
                          aria-label={`Start focus for "${block.title}"`}
                          className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-md bg-white/80 px-2 text-[11px] font-medium text-zinc-800 transition-colors hover:bg-white dark:bg-zinc-900/70 dark:text-zinc-100 dark:hover:bg-zinc-900"
                        >
                          <Timer className="h-3 w-3" aria-hidden="true" />
                          <span>Start Focus</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteBlock(block.id, block.title)}
                          aria-label={`Delete focus block "${block.title}"`}
                          className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-zinc-500 transition-colors hover:bg-white/70 hover:text-rose-600 dark:text-zinc-300 dark:hover:bg-zinc-900/70 dark:hover:text-rose-400"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  );
                })}

                {/* Proposed Glass-Box Ghost Blocks (Dashed Translucent Cards) */}
                {proposedBlocks.map((ghost) => {
                  const pos = computeVerticalPosition(ghost.startAt, ghost.endAt);
                  const badgeLabel =
                    ghost.windowType === "DEEP" && ghost.isPeakHourMatch
                      ? "Deep Peak"
                      : ghost.windowType === "DEEP"
                        ? "Deep Window"
                        : "Shallow Gap";
                  return (
                    <div
                      key={`${ghost.taskId}-${ghost.startAt}`}
                      data-testid="timeline-ghost-block"
                      style={{
                        top: `${pos.top + 2}px`,
                        height: `${Math.max(38, pos.height - 4)}px`,
                      }}
                      className="absolute left-2 right-2 z-15 flex items-start justify-between gap-2 overflow-hidden rounded-lg border-2 border-dashed border-teal-500/80 bg-teal-50/55 px-3 py-1.5 text-teal-950 backdrop-blur-[1px] sm:left-[50%] dark:border-teal-400/70 dark:bg-teal-950/45 dark:text-teal-100"
                    >
                      <div className="min-w-0">
                        <p className="truncate text-xs font-semibold">
                          {ghost.title}
                        </p>
                        <p className="truncate font-mono text-[11px] tabular-nums text-teal-800 dark:text-teal-300">
                          {formatTimeRange(ghost.startAt, ghost.endAt, timezone)} ·{" "}
                          <span className="font-sans font-medium">
                            {badgeLabel}
                          </span>
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          handleRemoveGhostBlock(ghost.taskId, ghost.startAt)
                        }
                        aria-label={`Remove proposed block "${ghost.title}"`}
                        className="flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-teal-700 transition-colors hover:bg-teal-100 dark:text-teal-300 dark:hover:bg-teal-900/60"
                      >
                        <X className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        )}
      </section>

      {/* Unscheduled Overflow Summary (when ghost proposal has overflow tasks) */}
      {unscheduledTasks.length > 0 && (
        <section className="rounded-xl border border-amber-200 bg-amber-50/50 p-4 dark:border-amber-900/60 dark:bg-amber-950/20">
          <h2 className="text-xs font-semibold text-amber-900 dark:text-amber-200">
            Unscheduled Tasks ({unscheduledTasks.length})
          </h2>
          <ul className="mt-2 space-y-1 text-xs text-amber-800 dark:text-amber-300">
            {unscheduledTasks.map((t) => (
              <li key={t.id} className="flex items-center justify-between gap-2">
                <span className="truncate font-medium">{t.title}</span>
                <span className="shrink-0 font-mono tabular-nums">
                  {t.estimatedMinutes}m · {t.reason}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* Ripple Rebalance Diff Confirmation Modal */}
      <Modal
        open={Boolean(rebalancePreview)}
        onClose={() => setRebalancePreview(null)}
        title="Ripple Rebalance Preview"
        description="Review proposed schedule shifts around your meetings before committing."
        maxWidthClass="max-w-lg"
      >
        {rebalancePreview && (
          <div className="space-y-4" data-testid="rebalance-diff-modal">
            <div className="flex items-center justify-between rounded-lg border border-zinc-200 bg-zinc-50 px-3.5 py-2.5 text-xs dark:border-zinc-800 dark:bg-zinc-950/60">
              <span className="text-zinc-600 dark:text-zinc-400">
                <strong className="font-mono tabular-nums text-zinc-900 dark:text-zinc-100">
                  {rebalancePreview.movedCount}
                </strong>{" "}
                moved ·{" "}
                <strong className="font-mono tabular-nums text-zinc-900 dark:text-zinc-100">
                  {rebalancePreview.unscheduledCount}
                </strong>{" "}
                unscheduled
              </span>
              <span className="text-zinc-500">Past &amp; safe blocks stay locked</span>
            </div>

            <ul className="max-h-72 divide-y divide-zinc-200 overflow-y-auto rounded-lg border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
              {rebalancePreview.changes
                .filter((c) => c.outcome !== "UNCHANGED")
                .map((change) => (
                  <li key={change.blockId} className="space-y-1 px-3.5 py-3">
                    <div className="flex items-center justify-between gap-2">
                      <p className="truncate text-sm font-medium text-zinc-900 dark:text-zinc-100">
                        {change.title}
                      </p>
                      <span
                        className={`text-xs font-medium ${
                          change.outcome === "MOVED"
                            ? "text-teal-700 dark:text-teal-400"
                            : "text-rose-600 dark:text-rose-400"
                        }`}
                      >
                        {change.outcome === "MOVED" ? "Shifted" : "Unscheduled"}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 font-mono text-xs tabular-nums text-zinc-500 dark:text-zinc-400">
                      <span className="line-through">
                        {formatTimeRange(change.oldStartAt, change.oldEndAt, timezone)}
                      </span>
                      <ArrowRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      {change.newStartAt && change.newEndAt ? (
                        <span className="font-semibold text-teal-700 dark:text-teal-300">
                          {formatTimeRange(
                            change.newStartAt,
                            change.newEndAt,
                            timezone,
                          )}
                        </span>
                      ) : (
                        <span className="font-medium text-rose-600 dark:text-rose-400">
                          Removed from timeline (no fitting gap)
                        </span>
                      )}
                    </div>
                  </li>
                ))}
            </ul>

            <div className="flex items-center justify-end gap-2 pt-1">
              <Button
                variant="secondary"
                onClick={() => setRebalancePreview(null)}
              >
                Cancel
              </Button>
              <Button
                loading={committingRebalance}
                onClick={handleCommitRebalance}
                data-testid="commit-rebalance-btn"
              >
                <Check className="h-4 w-4" aria-hidden="true" />
                Apply Rebalance
              </Button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
