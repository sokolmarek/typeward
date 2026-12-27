import { commands } from "./registry";
import { dispatchCommand } from "./run";
import { matches } from "~/lib/shortcuts";
import type { EditorCommand } from "~/adapters/types";

/**
 * Decides whether an "editor"-scoped shortcut should fire. The user has the
 * editor focused if either:
 *   - the active element is inside a CodeMirror surface (`.cm-content`), OR
 *   - the active element is inside the editor screen layout (`[data-editor-shell]`)
 *
 * We don't want Mod+Enter compiling while the user types in a Settings
 * field, so editor-scoped commands check this gate.
 */
const editorHasFocus = (target: EventTarget | null): boolean => {
  if (!(target instanceof Element)) return false;
  if (target.closest(".cm-content")) return true;
  if (target.closest("[data-editor-shell]")) return true;
  // Fallback for keys hitting the body when no input is focused (e.g.,
  // right after a click on the editor pane).
  const active = document.activeElement;
  if (active instanceof Element) {
    if (active.closest(".cm-content")) return true;
    if (active.closest("[data-editor-shell]")) return true;
  }
  return false;
};

/**
 * Skip dispatch entirely when the user is typing into a non-editor input —
 * forms in Settings, the New Project name field, etc. CodeMirror's
 * contenteditable is *not* treated as an input here because we want
 * Mod+S / Mod+Enter to work while typing code.
 */
const isTypingInNonEditorInput = (target: EventTarget | null): boolean => {
  if (!(target instanceof Element)) return false;
  if (target.closest(".cm-content")) return false;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (target instanceof HTMLElement && target.isContentEditable) return true;
  return false;
};

/**
 * What a key press means to the app: the command to run, "held" when the key
 * belongs to a command that cannot run now, or null when it is not the app's.
 * The first command that can run wins.
 *
 * A held key still must not do anything else: the webview's own default for it
 * (the save dialog of Ctrl+S) would fall through on a key the app owns.
 */
export const claimedBy = (
  event: KeyboardEvent,
  cmds: readonly EditorCommand[],
): EditorCommand | "held" | null => {
  let held = false;

  for (const cmd of cmds) {
    if (!cmd.shortcut) continue;
    if (!matches(event, cmd.shortcut)) continue;

    const gated =
      (cmd.when && !cmd.when()) ||
      ((cmd.scope ?? "global") === "editor" && !editorHasFocus(event.target)) ||
      ((cmd.scope ?? "global") === "global" &&
        isTypingInNonEditorInput(event.target) &&
        // Mod+K should still fire from form fields — it's how users escape
        // typing back to navigation. Treat any Mod-combo as "wants to break
        // out of typing" and let it through.
        !(event.metaKey || event.ctrlKey));

    if (!gated) return cmd;
    if (event.metaKey || event.ctrlKey) held = true;
  }

  return held ? "held" : null;
};

export const handleKeydown = (
  event: KeyboardEvent,
  cmds: readonly EditorCommand[],
): void => {
  const claim = claimedBy(event, cmds);
  if (!claim) return;
  event.preventDefault();
  if (claim === "held") return;
  event.stopPropagation();
  dispatchCommand(claim);
};

const handler = (event: KeyboardEvent) => handleKeydown(event, commands());

let installed = false;

/**
 * Mounts the global window keydown listener exactly once. Idempotent so
 * hot-reload doesn't double-bind.
 */
export const installGlobalShortcuts = (): void => {
  if (installed) return;
  installed = true;
  window.addEventListener("keydown", handler);
};

export const uninstallGlobalShortcuts = (): void => {
  if (!installed) return;
  installed = false;
  window.removeEventListener("keydown", handler);
};
