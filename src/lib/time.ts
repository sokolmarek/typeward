import { t, tn } from "~/i18n";
import { date, number } from "~/i18n/format";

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
  if (secs >= 60) return t("{min} min {s} s", { min: Math.floor(secs / 60), s: secs % 60 });
  const tenths = { minimumFractionDigits: 1, maximumFractionDigits: 1 };
  return t("{s} s", { s: number(Math.max(0.1, ms / SEC), tenths) });
}

const MIN = 60 * SEC;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const WEEK = 7 * DAY;

const SHORT_DATE = { month: "short", day: "numeric" } as const;
const WITH_YEAR = { ...SHORT_DATE, year: "numeric" } as const;
const STAMP = { ...WITH_YEAR, hour: "numeric", minute: "2-digit" } as const;

/** Coarse "time ago" phrase; falls back to a short absolute date past a week. */
export function relativeTime(ms: number, now = Date.now()): string {
  const diff = now - ms;
  if (diff < 45 * SEC) return t("just now");
  if (diff < HOUR) return tn(Math.round(diff / MIN), "{n}m ago", "{n}m ago");
  if (diff < DAY) return tn(Math.round(diff / HOUR), "{n}h ago", "{n}h ago");
  if (diff < WEEK) return tn(Math.round(diff / DAY), "{n}d ago", "{n}d ago");

  const sameYear = new Date(ms).getFullYear() === new Date(now).getFullYear();
  return date(ms, sameYear ? SHORT_DATE : WITH_YEAR);
}

/** Full absolute stamp for title attributes, e.g. "Jul 5, 2026, 14:02". */
export function absoluteStamp(ms: number): string {
  return date(ms, STAMP);
}
