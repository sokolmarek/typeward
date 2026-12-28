import { createSignal } from "solid-js";
import { isTauriAndroid } from "~/lib/platform";

/**
 * How large the interface is drawn, in percent.
 *
 * On a computer the size tokens of density.css are multiplied. A tablet scales
 * the whole page instead, through its viewport tag: the text of a document and
 * the page of a PDF grow as well, and the layout sees a smaller window and
 * arranges itself for it. Everything there is measured in the same pixels, so
 * taps, menus and dragging need no correction.
 */

/** The steps on a tablet. Less than 100 % would make buttons too small to hit. */
export const PAGE_SIZES = [100, 110, 125, 140, 150] as const;

/** Read by public/boot-theme.js, so that the first picture has the right size. */
const STORAGE_KEY = "typeward.pageSize";

export const scalesPage = (): boolean => isTauriAndroid();

/** The step on offer that is nearest to a size chosen elsewhere. */
export const nearestPageSize = (percent: number): number =>
  PAGE_SIZES.reduce((best, s) => (Math.abs(s - percent) < Math.abs(best - percent) ? s : best));

/** The next size in a direction. */
export function stepInterfaceSize(percent: number, direction: 1 | -1): number {
  if (!scalesPage()) return Math.min(150, Math.max(90, percent + 5 * direction));
  const at = PAGE_SIZES.indexOf(nearestPageSize(percent) as (typeof PAGE_SIZES)[number]);
  return PAGE_SIZES[Math.min(PAGE_SIZES.length - 1, Math.max(0, at + direction))];
}

/** `minimum-scale` also keeps a rotated page from staying as wide as before. */
export const viewportContent = (percent: number): string => {
  const scale = percent / 100;
  return `width=device-width, initial-scale=${scale}, minimum-scale=${scale}, viewport-fit=cover`;
};

/** How many of the pixels a layout counts make one that the page draws. */
const [pageScale, setPageScale] = createSignal(1);
export { pageScale };

export function applyInterfaceSize(percent: number): void {
  const root = document.documentElement.style;
  if (!scalesPage()) {
    // At 100 the fallback in density.css applies.
    if (percent === 100) root.removeProperty("--ui-scale");
    else root.setProperty("--ui-scale", String(percent / 100));
    return;
  }
  const size = nearestPageSize(percent);
  const meta = document.querySelector<HTMLMetaElement>('meta[name="viewport"]');
  const content = viewportContent(size);
  if (meta && meta.content !== content) meta.content = content;
  setPageScale(size / 100);
  // The bars of the system do not grow with the page.
  root.setProperty("--page-scale", String(size / 100));
  try {
    localStorage.setItem(STORAGE_KEY, String(size));
  } catch {
    // Without it the app starts at 100 % and changes a moment later.
  }
}
