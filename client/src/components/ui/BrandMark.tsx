interface BrandMarkProps {
  size?: "sm" | "md" | "lg";
  showWordmark?: boolean;
  subtitle?: string;
  className?: string;
}

const ICON_SIZES = {
  sm: "h-7 w-7",
  md: "h-8 w-8",
  lg: "h-10 w-10",
};

const TEXT_SIZES = {
  sm: "text-sm",
  md: "text-[15px]",
  lg: "text-lg",
};

/**
 * FocusFlow geometric brand emblem — concentric focus aperture intersected by a calm flow cadence.
 */
export function BrandMark({
  size = "md",
  showWordmark = true,
  subtitle,
  className = "",
}: BrandMarkProps) {
  return (
    <span className={`inline-flex items-center gap-2.5 select-none ${className}`}>
      <span
        className={`relative inline-flex shrink-0 items-center justify-center rounded-lg bg-zinc-900 text-white shadow-xs ring-1 ring-inset ring-white/10 dark:bg-teal-500/15 dark:text-teal-300 dark:ring-teal-400/25 ${ICON_SIZES[size]}`}
        aria-hidden="true"
      >
        <svg
          viewBox="0 0 24 24"
          fill="none"
          className="h-[62%] w-[62%]"
          xmlns="http://www.w3.org/2000/svg"
        >
          <rect
            x="3.5"
            y="4.5"
            width="17"
            height="3.2"
            rx="1.6"
            fill="currentColor"
          />
          <rect
            x="3.5"
            y="10.4"
            width="12.2"
            height="3.2"
            rx="1.6"
            fill="#14B8A6"
          />
          <rect
            x="3.5"
            y="16.3"
            width="7.4"
            height="3.2"
            rx="1.6"
            fill="currentColor"
            fillOpacity="0.55"
          />
          <circle cx="18.2" cy="17.9" r="2.2" fill="#14B8A6" />
        </svg>
      </span>
      {showWordmark && (
        <span className="flex flex-col leading-none">
          <span
            className={`font-display font-semibold tracking-tight text-ink ${TEXT_SIZES[size]}`}
          >
            FocusFlow
          </span>
          {subtitle && (
            <span className="mt-0.5 text-[11px] font-medium text-ink-muted">
              {subtitle}
            </span>
          )}
        </span>
      )}
    </span>
  );
}
