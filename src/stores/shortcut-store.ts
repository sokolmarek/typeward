import { createSignal } from "solid-js";
import { isCommandKey, normalizeShortcut, sameShortcut } from "~/lib/shortcuts";

/** The shortcuts the user chose, by command. "" is a command with none. */
export type ShortcutOverrides = Readonly<Record<string, string>>;

const [shortcutOverrides, setShortcutOverrides] = createSignal<ShortcutOverrides>({});
export { setShortcutOverrides, shortcutOverrides };

/**
 * What a command's shortcut is stored under. A LaTeX and a Typst project each
 * bring their own "Compile", which is one action to the person pressing it.
 */
export const shortcutKey = (commandId: string): string =>
  commandId.replace(/^typst\./, "latex.");

/** True while the settings wait for someone to press the new keys. */
const [recordingShortcut, setRecordingShortcut] = createSignal(false);
export { recordingShortcut, setRecordingShortcut };

const MAX_OVERRIDES = 500;

/**
 * What of `raw` can be used. An entry for a command that is not known stays: it
 * may belong to a project that is not open, or to a snippet not loaded yet.
 */
export function validOverrides(raw: unknown): ShortcutOverrides {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};
  const valid: Record<string, string> = {};
  for (const [id, value] of Object.entries(raw).slice(0, MAX_OVERRIDES)) {
    if (!/^[\w.-]{1,80}$/.test(id) || typeof value !== "string") continue;
    const shortcut = value && normalizeShortcut(value);
    if (shortcut === null || (shortcut && !isCommandKey(shortcut))) continue;
    valid[shortcutKey(id)] = shortcut;
  }
  return valid;
}

/** A command as far as its shortcut goes, with the one it comes with. */
interface Bindable {
  id: string;
  shortcut?: string;
}

/**
 * Give `command` the keys `shortcut`, or none for "". The commands in `freed`
 * had those keys and are left without any.
 */
export function assignShortcut(
  command: Bindable,
  shortcut: string,
  freed: readonly string[] = [],
): void {
  const next: Record<string, string> = { ...shortcutOverrides() };
  for (const id of freed) next[shortcutKey(id)] = "";
  const isDefault = command.shortcut
    ? sameShortcut(command.shortcut, shortcut)
    : shortcut === "";
  // Following the default keeps following it when an update changes it.
  if (isDefault) delete next[shortcutKey(command.id)];
  else next[shortcutKey(command.id)] = shortcut;
  setShortcutOverrides(next);
}

export const resetAllShortcuts = (): void => {
  setShortcutOverrides({});
};
