import { AnimatePresence, motion } from "framer-motion";
import { ArrowUpRight, BookmarkCheck } from "lucide-react";
import type { TaskContextSnapshotDTO } from "../services/focusService";
import { FOCUS_EASE } from "../../../components/motion/motionTokens";

interface ResumeContextBannerProps {
  snapshot: TaskContextSnapshotDTO | null;
  taskTitle?: string | null;
}

function formatSnapshotTimestamp(isoString: string): string {
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return "";

  const diffSec = Math.max(0, Math.floor((Date.now() - date.getTime()) / 1000));
  if (diffSec < 60) return "Saved just now";
  if (diffSec < 3600) {
    const mins = Math.floor(diffSec / 60);
    return `Saved ${mins}m ago`;
  }
  if (diffSec < 86_400) {
    const hours = Math.floor(diffSec / 3600);
    return `Saved ${hours}h ago`;
  }

  return `Saved ${date.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  })} at ${date.toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
  })}`;
}

function isSafeHttpUrl(url: string | null | undefined): url is string {
  return Boolean(url && /^https?:\/\//i.test(url.trim()));
}

function formatLinkLabel(url: string): string {
  try {
    const parsed = new URL(url);
    const path = parsed.pathname === "/" ? "" : parsed.pathname;
    const compact = `${parsed.hostname}${path}`;
    return compact.length > 42 ? `${compact.slice(0, 39)}...` : compact;
  } catch {
    return "Open reference";
  }
}

export function ResumeContextBanner({
  snapshot,
  taskTitle,
}: ResumeContextBannerProps) {
  return (
    <AnimatePresence initial={false}>
      {snapshot && (
        <motion.section
          key={snapshot.id}
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -4 }}
          transition={{ duration: 0.2, ease: FOCUS_EASE }}
          aria-label="Saved task context breadcrumb"
          data-testid="resume-context-banner"
          className="rounded-xl border border-slate-200 bg-white px-5 py-4 dark:border-slate-800 dark:bg-slate-900"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <BookmarkCheck
                className="h-4 w-4 shrink-0 text-blue-600 dark:text-blue-400"
                aria-hidden="true"
              />
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Resume context
              </h2>
              {taskTitle && (
                <>
                  <span
                    className="text-slate-300 dark:text-slate-700"
                    aria-hidden="true"
                  >
                    ·
                  </span>
                  <span className="truncate text-xs text-slate-500 dark:text-slate-400">
                    {taskTitle}
                  </span>
                </>
              )}
            </div>

            <div className="flex items-center gap-3 text-xs text-slate-500 dark:text-slate-400">
              <time
                dateTime={snapshot.createdAt}
                className="font-mono tabular-nums"
              >
                {formatSnapshotTimestamp(snapshot.createdAt)}
              </time>

              {isSafeHttpUrl(snapshot.referenceUrl) && (
                <a
                  href={snapshot.referenceUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 font-medium text-blue-600 transition-colors hover:text-blue-700 hover:underline dark:text-blue-400 dark:hover:text-blue-300"
                >
                  <span className="max-w-[200px] truncate">
                    {formatLinkLabel(snapshot.referenceUrl)}
                  </span>
                  <ArrowUpRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                </a>
              )}
            </div>
          </div>

          <div className="mt-3 grid grid-cols-1 gap-3 border-t border-slate-100 pt-3 sm:grid-cols-2 dark:border-slate-800">
            <div className="min-w-0">
              <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                Last stopped at
              </p>
              <p className="mt-0.5 text-sm text-slate-900 dark:text-slate-100">
                {snapshot.stoppedAt}
              </p>
            </div>
            <div className="min-w-0">
              <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                Next micro-step
              </p>
              <p className="mt-0.5 text-sm font-medium text-slate-900 dark:text-slate-100">
                {snapshot.nextMicroStep}
              </p>
            </div>
          </div>
        </motion.section>
      )}
    </AnimatePresence>
  );
}
