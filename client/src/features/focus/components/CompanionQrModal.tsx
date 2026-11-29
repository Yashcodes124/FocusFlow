import { useCallback, useEffect, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  Check,
  Clock,
  Copy,
  ExternalLink,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  X,
} from "lucide-react";
import {
  integrationsService,
  type CompanionQrData,
} from "../../integrations/services/integrationsService";
import { extractApiErrorMessage } from "../../../lib/api";
import { Button } from "../../../components/ui/Button";
import { FOCUS_EASE } from "../../../components/motion/motionTokens";

interface CompanionQrModalProps {
  open: boolean;
  onClose: () => void;
}

function formatExpiryCountdown(iso: string, nowMs: number): string {
  const targetMs = Date.parse(iso);
  if (Number.isNaN(targetMs)) return "Valid for 2 hours";
  const remainingMin = Math.max(0, Math.ceil((targetMs - nowMs) / 60_000));
  if (remainingMin <= 0) return "Expired — refresh QR";
  if (remainingMin >= 60) {
    const hrs = Math.floor(remainingMin / 60);
    const mins = remainingMin % 60;
    return mins > 0
      ? `Valid for ${hrs}h ${mins}m`
      : `Valid for ${hrs} ${hrs === 1 ? "hour" : "hours"}`;
  }
  return `Valid for ${remainingMin}m`;
}

export function CompanionQrModal({ open, onClose }: CompanionQrModalProps) {
  return (
    <AnimatePresence>
      {open && (
        <CompanionQrModalDialog
          key="companion-qr-dialog"
          onClose={onClose}
        />
      )}
    </AnimatePresence>
  );
}

function CompanionQrModalDialog({ onClose }: { onClose: () => void }) {
  const [qrData, setQrData] = useState<CompanionQrData | null>(null);
  const [loading, setLoading] = useState(true);
  const [imageLoaded, setImageLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const handleRefreshQr = useCallback(async () => {
    setLoading(true);
    setImageLoaded(false);
    setError(null);
    setCopied(false);
    try {
      const result = await integrationsService.createCompanionQr();
      setQrData(result);
      setNowMs(Date.now());
    } catch (err) {
      setError(
        extractApiErrorMessage(err, "Unable to generate companion QR code."),
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void integrationsService
      .createCompanionQr()
      .then((result) => {
        if (!cancelled) {
          setQrData(result);
          setNowMs(Date.now());
          setError(null);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(
            extractApiErrorMessage(err, "Unable to generate companion QR code."),
          );
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!qrData?.expiresAt) return;
    const timer = window.setInterval(() => setNowMs(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, [qrData?.expiresAt]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  const handleCopyUrl = async () => {
    if (!qrData?.companionUrl) return;
    try {
      await navigator.clipboard.writeText(qrData.companionUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };

  const isQrVisible = Boolean(qrData?.qrDataUrl) && !loading && imageLoaded;
  const showLoadingOverlay = loading || (Boolean(qrData?.qrDataUrl) && !imageLoaded);

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.2, ease: FOCUS_EASE }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-zinc-950/50 p-4 backdrop-blur-[2px]"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="companion-qr-title"
      data-testid="companion-qr-modal"
    >
      <motion.div
        initial={{ opacity: 0, scale: 0.97, y: 8 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.98, y: 6 }}
        transition={{ duration: 0.22, ease: FOCUS_EASE }}
        className="w-full max-w-md overflow-hidden rounded-2xl border border-zinc-200 bg-white shadow-xl dark:border-zinc-800 dark:bg-zinc-900"
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-zinc-200 px-5 py-4 dark:border-zinc-800">
          <div className="flex items-start gap-3">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-teal-50 text-teal-700 dark:bg-teal-950/50 dark:text-teal-300">
              <Smartphone className="h-4.5 w-4.5" aria-hidden="true" />
            </div>
            <div>
              <h2
                id="companion-qr-title"
                className="text-base font-semibold tracking-tight text-zinc-900 dark:text-zinc-100"
              >
                Phone Focus Companion
              </h2>
              <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
                Scan to turn your phone into a distraction-free desk timer &amp;
                quick-capture remote.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close phone companion dialog"
            className="rounded-lg p-1.5 text-zinc-400 transition-colors duration-150 hover:bg-zinc-100 hover:text-zinc-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {/* QR Body */}
        <div className="px-5 py-6">
          {error ? (
            <div className="flex flex-col items-center justify-center rounded-xl border border-rose-200 bg-rose-50/70 px-4 py-8 text-center dark:border-rose-900/60 dark:bg-rose-950/25">
              <p className="text-sm font-medium text-rose-800 dark:text-rose-200">
                {error}
              </p>
              <Button
                size="sm"
                variant="secondary"
                className="mt-4"
                onClick={() => void handleRefreshQr()}
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                Try again
              </Button>
            </div>
          ) : (
            <div className="flex flex-col items-center">
              {/* QR Display Frame with subtle CSS opacity & scale transition */}
              <div className="relative flex h-60 w-60 items-center justify-center overflow-hidden rounded-2xl border border-zinc-200 bg-white p-3 shadow-xs dark:border-zinc-700 dark:bg-zinc-950">
                {/* Smooth Loading State Overlay */}
                <div
                  role="status"
                  aria-live="polite"
                  aria-hidden={!showLoadingOverlay}
                  data-testid="companion-qr-loading"
                  className={`absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-white/95 p-5 transition-opacity duration-300 ease-out dark:bg-zinc-950/95 ${
                    showLoadingOverlay
                      ? "opacity-100"
                      : "pointer-events-none opacity-0"
                  }`}
                >
                  {/* Subtle pulsing QR finder skeleton */}
                  <div className="relative grid h-28 w-28 grid-cols-3 grid-rows-3 gap-2 opacity-60">
                    <div className="animate-pulse rounded-md border-2 border-teal-600/50 bg-teal-500/10" />
                    <div className="animate-pulse rounded-sm bg-zinc-200 dark:bg-zinc-800" />
                    <div className="animate-pulse rounded-md border-2 border-teal-600/50 bg-teal-500/10" />
                    <div className="animate-pulse rounded-sm bg-zinc-200 dark:bg-zinc-800" />
                    <div className="flex items-center justify-center">
                      <Loader2
                        className="h-6 w-6 animate-spin text-teal-600 dark:text-teal-400"
                        aria-hidden="true"
                      />
                    </div>
                    <div className="animate-pulse rounded-sm bg-zinc-200 dark:bg-zinc-800" />
                    <div className="animate-pulse rounded-md border-2 border-teal-600/50 bg-teal-500/10" />
                    <div className="animate-pulse rounded-sm bg-zinc-200 dark:bg-zinc-800" />
                    <div className="animate-pulse rounded-sm bg-zinc-200 dark:bg-zinc-800" />
                  </div>
                  <span className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
                    Generating secure QR code…
                  </span>
                </div>

                {/* Generated QR Code Image with CSS fade + scale transition */}
                {qrData?.qrDataUrl && (
                  <img
                    src={qrData.qrDataUrl}
                    alt="Scan to open FocusFlow mobile companion"
                    onLoad={() => setImageLoaded(true)}
                    data-testid="companion-qr-image"
                    className={`h-52 w-52 rounded-lg bg-white object-contain p-1 transition-all duration-300 ease-out ${
                      isQrVisible
                        ? "scale-100 opacity-100"
                        : "scale-95 opacity-0"
                    }`}
                  />
                )}
              </div>

              {/* Scoped Expiry Metadata */}
              <div
                className={`mt-4 flex flex-wrap items-center justify-center gap-3 text-xs text-zinc-500 transition-opacity duration-300 ease-out dark:text-zinc-400 ${
                  isQrVisible ? "opacity-100" : "opacity-40"
                }`}
              >
                <span className="inline-flex items-center gap-1.5 font-mono tabular-nums">
                  <Clock className="h-3.5 w-3.5 text-teal-600 dark:text-teal-400" aria-hidden="true" />
                  {qrData
                    ? formatExpiryCountdown(qrData.expiresAt, nowMs)
                    : "Valid for 2 hours"}
                </span>
                <span aria-hidden="true">·</span>
                <span className="inline-flex items-center gap-1.5">
                  <ShieldCheck className="h-3.5 w-3.5 text-teal-600 dark:text-teal-400" aria-hidden="true" />
                  Scoped to Focus Companion only
                </span>
              </div>
            </div>
          )}
        </div>

        {/* Footer Actions */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-zinc-200 bg-zinc-50/70 px-5 py-3.5 dark:border-zinc-800 dark:bg-zinc-900/60">
          <Button
            variant="ghost"
            size="sm"
            disabled={loading}
            onClick={() => void handleRefreshQr()}
            data-testid="refresh-companion-qr-btn"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 transition-transform duration-300 ${
                loading ? "animate-spin" : ""
              }`}
              aria-hidden="true"
            />
            {loading ? "Generating…" : "Refresh QR"}
          </Button>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              disabled={!qrData || loading}
              onClick={() => void handleCopyUrl()}
              data-testid="copy-companion-url-btn"
            >
              {copied ? (
                <>
                  <Check
                    className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400"
                    aria-hidden="true"
                  />
                  Copied
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                  Copy Link
                </>
              )}
            </Button>
            {qrData?.companionUrl && !loading ? (
              <a
                href={qrData.companionUrl}
                target="_blank"
                rel="noopener noreferrer"
                data-testid="open-companion-new-tab-link"
                className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg bg-teal-700 px-3 text-xs font-medium text-white transition-colors hover:bg-teal-800 whitespace-nowrap dark:bg-teal-600 dark:hover:bg-teal-500"
              >
                <span>Open in New Tab</span>
                <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              </a>
            ) : (
              <Button size="sm" onClick={onClose}>
                Done
              </Button>
            )}
          </div>
        </div>
      </motion.div>
    </motion.div>
  );
}
