/**
 * Human-friendly timestamp helpers for the library card/row chrome. Static
 * render (no ticking interval) — the Projects screen refetches on every mount,
 * which is fresh enough. Short-date labels mirror `deadlines.ts` (year shown
 * only when it differs from the current year).
 */

const SEC = 1000;

/** How long something took, for example a build: "0.8 s" or "1 min 12 s". */
export function formatDuration(ms: number): string {
  const secs = Math.round(ms / SEC);
  return secs < 60
    ? `${Math.max(0.1, ms / SEC).toFixed(1)} s`
    : `${Math.floor(secs / 60)} min ${secs % 60} s`;
}

const MIN = 60 * SEC;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const WEEK = 7 * DAY;

// Kept, because making a formatter costs more than using it hundreds of times.
const DATE = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
const DATE_WITH_YEAR = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  year: "numeric",
});
const STAMP = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

/** Coarse "time ago" phrase; falls back to a short absolute date past a week. */
export function relativeTime(ms: number, now = Date.now()): string {
  const diff = now - ms;
  if (diff < 45 * SEC) return "just now";
  if (diff < HOUR) return `${Math.round(diff / MIN)}m ago`;
  if (diff < DAY) return `${Math.round(diff / HOUR)}h ago`;
  if (diff < WEEK) return `${Math.round(diff / DAY)}d ago`;

  const date = new Date(ms);
  const sameYear = date.getFullYear() === new Date(now).getFullYear();
  return (sameYear ? DATE : DATE_WITH_YEAR).format(date);
}

/** Full absolute stamp for title attributes, e.g. "Jul 5, 2026, 14:02". */
export function absoluteStamp(ms: number): string {
  return STAMP.format(ms);
}
