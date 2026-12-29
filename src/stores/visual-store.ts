import { createSignal } from "solid-js";

import { isVisualEligibleFile } from "~/adapters/languages";
import { msg, t } from "~/i18n";
import { recordError } from "~/lib/telemetry";
import { notifyInfo } from "~/lib/toast";
import { project } from "~/stores/editor-store";
import { editorSettings } from "~/stores/settings-store";

/**
 * Session-scoped visual-mode pause state. A file whose parse blows the budget
 * is rendered as pure source for the rest of the session; the
 * `editor.visualModeLatex` setting itself is untouched and every other file
 * stays visual. Not persisted — a restart retries.
 *
 * Kept out of lib/visual/ so the editor shell can read it without pulling
 * the (dynamic-imported) parser + decoration layer into its chunk.
 */

const [pausedPaths, setPausedPaths] = createSignal<ReadonlySet<string>>(
  new Set<string>(),
);

let toastShown = false;

// Together with the project, because nearly every one has a main.tex.
const pauseKey = (relPath: string): string =>
  `${project()?.rootPath ?? ""}\n${relPath}`;

export const visualPaused = (relPath: string): boolean =>
  pausedPaths().has(pauseKey(relPath));

/** Whether the editor of this file shows the rendered text and not the source. */
export const visualEditing = (relPath: string): boolean =>
  editorSettings().visualModeLatex &&
  isVisualEligibleFile(relPath) &&
  !visualPaused(relPath);

export const VISUAL_PAUSED_TOOLTIP = msg(
  "Visual mode paused for this file: it's too large or unusual to render live",
);

/**
 * Popover intent raised by the visual layer's widget activation (and by
 * typing `$` — a new-math draft). The VisualPopover component mounted in
 * CenterPane observes and clears it. `to === from` means "insert here".
 */
export interface VisualPopoverIntent {
  /** Construct span at open time (Apply re-validates against a snapshot). */
  from: number;
  to: number;
  /** Coarse construct family — "widget" | "doc" | "newMath" | … */
  kind: string;
}

const [popoverIntent, setPopoverIntent] =
  createSignal<VisualPopoverIntent | null>(null);

export const visualPopoverIntent = popoverIntent;
export const requestVisualPopover = (intent: VisualPopoverIntent): void => {
  setPopoverIntent(intent);
};
export const clearVisualPopover = (): void => {
  setPopoverIntent(null);
};

export function markVisualPaused(relPath: string): void {
  const key = pauseKey(relPath);
  if (pausedPaths().has(key)) return;
  setPausedPaths((prev) => {
    const next = new Set(prev);
    next.add(key);
    return next;
  });
  recordError("visual", "visual mode paused (parse budget exceeded)", relPath);
  if (!toastShown) {
    toastShown = true;
    notifyInfo(
      t("Visual mode paused"),
      t(
        '"{file}" is too large or unusual to render live, so it stays in source mode for this session.',
        { file: relPath },
      ),
    );
  }
}
