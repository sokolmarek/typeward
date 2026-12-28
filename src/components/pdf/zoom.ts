/** Pure zoom helpers for the PDF viewer (kept out of PdfViewer.tsx so they can
 * be unit-tested without importing the pdf.js worker). */
import { t } from "~/i18n";
import { number } from "~/i18n/format";

export type ZoomMode = number | "fit-width" | "fit-page";

export const zoomLabel = (mode: ZoomMode): string =>
  mode === "fit-width"
    ? t("Fit width")
    : mode === "fit-page"
      ? t("Fit page")
      : number(mode / 100, { style: "percent" });

export const ZOOM_PRESETS = [50, 75, 100, 125, 150, 200] as const;

/** The next zoom on the list, in percent, and even steps beyond its ends. */
export function stepZoom(percent: number, direction: 1 | -1): number {
  const largest = ZOOM_PRESETS[ZOOM_PRESETS.length - 1];
  if (direction < 0 && percent > largest) return Math.max(largest, percent - 50);
  if (direction > 0) {
    return ZOOM_PRESETS.find((z) => z > percent + 0.5) ?? Math.min(400, percent + 50);
  }
  return (
    [...ZOOM_PRESETS].reverse().find((z) => z < percent - 0.5) ?? Math.max(25, percent - 10)
  );
}

export const FIT_WIDTH_PAD = 48;
export const FIT_HEIGHT_PAD = 32;
/** Both, for a viewer without a frame around it. */
export const FIT_BARE_PAD = 24;

/**
 * Scale that fits a page (dims in PDF points) to the scroll container for the
 * given fit mode. Clamped to a sane zoom range; degenerate inputs fall back to
 * 1 (100%).
 */
export function computeFitScale(
  container: { clientWidth: number; clientHeight: number },
  page: { w: number; h: number },
  mode: "fit-width" | "fit-page",
  bare = false,
): number {
  if (page.w <= 0 || page.h <= 0) return 1;
  const raw =
    mode === "fit-width"
      ? (container.clientWidth - (bare ? FIT_BARE_PAD : FIT_WIDTH_PAD)) / page.w
      : (container.clientHeight - (bare ? FIT_BARE_PAD : FIT_HEIGHT_PAD)) / page.h;
  if (!Number.isFinite(raw)) return 1;
  // A container narrower/shorter than the padding yields a negative raw; the
  // clamp floors it rather than snapping to 100%.
  return Math.min(4, Math.max(0.25, raw));
}
