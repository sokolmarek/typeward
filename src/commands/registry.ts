import { createMemo, createRoot, createSignal } from "solid-js";
import type { EditorCommand } from "~/adapters/types";
import { formatShortcutForDisplay } from "~/lib/shortcuts";
import { recordError } from "~/lib/telemetry";
import { shortcutKey, shortcutOverrides } from "~/stores/shortcut-store";
import { hasKeyboard } from "~/stores/viewport-store";

/**
 * Single source of truth for runnable commands — toolbar buttons, command
 * palette entries, and keybindings all read from here. Adapters and screens
 * register their commands at startup; nothing should hardcode command lookup
 * in components.
 *
 * Backed by a Solid signal so consumers (palette, keybinding router) update
 * reactively as commands are registered/unregistered.
 */
const [commandMap, setCommandMap] = createSignal<ReadonlyMap<string, EditorCommand>>(
  new Map(),
);

/** The registered commands with the shortcuts the user chose for them. */
const effective = createRoot(() =>
  createMemo(() => {
    const chosen = shortcutOverrides();
    const byId = new Map<string, EditorCommand>();
    for (const [id, cmd] of commandMap()) {
      const own = chosen[shortcutKey(id)];
      byId.set(id, own === undefined ? cmd : { ...cmd, shortcut: own || undefined });
    }
    return { byId, list: [...byId.values()] };
  }),
);

export const commands = (): readonly EditorCommand[] => effective().list;

export const getCommand = (id: string): EditorCommand | undefined =>
  effective().byId.get(id);

/** The registered commands as they were declared, with their own shortcuts. */
export const declaredCommands = (): EditorCommand[] => [...commandMap().values()];

/** Every id "Compile" can have. At most one is registered at a time. */
export const COMPILE_COMMAND_IDS: readonly string[] = ["latex.compile", "typst.compile"];

/** The same for "Jump to PDF". */
export const SYNC_FORWARD_COMMAND_IDS: readonly string[] = [
  "latex.syncForward",
  "typst.syncForward",
];

/** The shortcut of the first of `ids` that is registered, to show in the UI. */
export const shortcutOf = (...ids: readonly string[]): string | undefined => {
  for (const id of ids) {
    const cmd = getCommand(id);
    if (cmd) return cmd.shortcut;
  }
  return undefined;
};

/** `text` with the command's shortcut behind it: "Compile (Ctrl+Enter)". On a
 *  touch screen without a keyboard it stays as it is. */
export const withShortcut = (text: string, ...ids: readonly string[]): string => {
  const shortcut = hasKeyboard() && shortcutOf(...ids);
  return shortcut ? `${text} (${formatShortcutForDisplay(shortcut)})` : text;
};

export function registerCommand(cmd: EditorCommand): void {
  setCommandMap((prev) => {
    // Two commands sharing a shortcut is a silent bug: the keyboard router
    // dispatches whichever the registration order happens to surface first.
    // Surface it instead of letting one clobber the other unnoticed.
    if (cmd.shortcut) {
      for (const other of prev.values()) {
        if (other.id !== cmd.id && other.shortcut === cmd.shortcut) {
          recordError(
            "shortcut-collision",
            `"${cmd.shortcut}" is bound by both "${other.id}" and "${cmd.id}"`,
          );
          break;
        }
      }
    }
    const next = new Map(prev);
    next.set(cmd.id, cmd);
    return next;
  });
}

export function unregisterCommand(id: string): void {
  setCommandMap((prev) => {
    if (!prev.has(id)) return prev;
    const next = new Map(prev);
    next.delete(id);
    return next;
  });
}

/** Test-only: wipe the registry. Not exported from the package barrel. */
export function _resetForTests(): void {
  setCommandMap(new Map());
}
