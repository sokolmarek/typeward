import type { EditorLayout } from "~/stores/ui-store";

export interface Size {
  width: number;
  height: number;
}

export interface Arrangement {
  /** Text left of the PDF, or below it. */
  sideBySide: boolean;
  text: boolean;
  pdf: boolean;
  /** Pixels of the text along the split. Only with both on screen. */
  textSize: number;
}

/** Less than this is no use for either of them. */
export const MIN_PANE = 160;
/** What stays for the PDF above the keyboard on an upright tablet. */
const PDF_ABOVE_KEYBOARD = 0.4;

/**
 * Where text and PDF go. `rest` is the space without a keyboard: that decides
 * between beside and below, or the keyboard itself would turn the layout.
 */
export function arrange(
  view: EditorLayout,
  now: Size,
  rest: Size,
  share: { beside: number; below: number },
): Arrangement {
  const sideBySide = rest.width > rest.height;
  const one = { sideBySide, textSize: 0 };
  if (view === "editor") return { ...one, text: true, pdf: false };
  if (view === "preview") return { ...one, text: false, pdf: true };
  if (sideBySide) {
    return { sideBySide, text: true, pdf: true, textSize: Math.round(now.width * share.beside) };
  }
  if (now.height < 2 * MIN_PANE) return { ...one, text: true, pdf: false };
  // The keyboard takes its room from the PDF first.
  const wanted = Math.round(rest.height * share.below);
  const most = Math.round(now.height * (now.height < rest.height ? 1 - PDF_ABOVE_KEYBOARD : 1));
  const textSize = Math.max(MIN_PANE, Math.min(wanted, most, now.height - MIN_PANE));
  return { sideBySide, text: true, pdf: true, textSize };
}

/** A share after a drag, away from sizes where one of the panes is no use. */
export const clampShare = (share: number): number =>
  Math.round(Math.min(0.75, Math.max(0.25, share)) * 1000) / 1000;
