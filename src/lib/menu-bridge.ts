/**
 * Bridges the native macOS menu bar to the CommandRegistry. lib.rs's
 * `install_macos_menu` builds MenuItems whose ids are frontend command ids
 * and forwards any activated dotted id verbatim over the "menu:command"
 * event (the fallthrough arm in `on_menu_event`); this module listens and
 * runs the command through the same dispatch path as the palette and
 * keyboard router, so the three surfaces can never drift. The event is only
 * ever emitted on macOS, so mounting the bridge on every platform is
 * harmless — it just never fires.
 */
import type { EditorCommand } from "~/adapters/types";
import { cancelActiveCompile } from "~/commands/actions";
import { createEffect, createRoot } from "solid-js";
import { chosenShortcut, commandCatalog } from "~/commands/catalog";
import { COMPILE_COMMAND_IDS, SYNC_FORWARD_COMMAND_IDS, getCommand } from "~/commands/registry";
import { dispatchCommand } from "~/commands/run";
import * as ipc from "~/ipc";
import { editorOnScreen } from "~/lib/editor-screen";
import { inBackground } from "~/lib/in-background";
import { isTauriMobile } from "~/lib/platform";
import { isMac } from "~/lib/shortcuts";
import { recordError } from "~/lib/telemetry";
import { activeFile } from "~/stores/editor-store";
import { recordingShortcut, shortcutOverrides } from "~/stores/shortcut-store";
import { requestTabAction } from "~/stores/ui-store";

/**
 * "Compile" menu alias. Compile commands register per-format
 * (latex.compile / typst.compile) and only the open project's adapter is
 * live, so the menu carries one stable id and the bridge resolves it against
 * whichever candidate is currently registered.
 */
export const MENU_COMPILE_ID = "editor.compile";

/**
 * "Stop Compile". The command `build.stop` is there only while the editor is on
 * screen, but a build goes on behind Settings, so the bridge stops it itself.
 */
export const MENU_STOP_COMPILE_ID = "editor.stopCompile";

/** What stands behind the ids that are not, or not always, a command's own. */
const MENU_ALIASES: Record<string, readonly string[]> = {
  [MENU_COMPILE_ID]: COMPILE_COMMAND_IDS,
  "latex.syncForward": SYNC_FORWARD_COMMAND_IDS,
};

/**
 * Every id `install_macos_menu` (src-tauri/src/lib.rs) can emit. Mirrors the
 * MenuItem ids there (cross-referenced); menu-bridge.test.ts asserts each
 * non-alias entry resolves to a registered command, so a renamed or deleted
 * command can't silently strand a menu item.
 */
export const MENU_COMMAND_IDS: string[] = [
  "core.newProject",
  "core.save",
  MENU_COMPILE_ID,
  MENU_STOP_COMPILE_ID,
  "latex.syncForward",
  "core.toggleFocusMode",
];

export const resolveMenuCommand = (id: string): EditorCommand | undefined => {
  for (const candidate of MENU_ALIASES[id] ?? [id]) {
    const cmd = getCommand(candidate);
    if (cmd) return cmd;
  }
  return undefined;
};

/**
 * Run one menu activation. An unregistered id (Compile with no project open)
 * or a failed when-gate is a silent no-op — the correct menu behavior for an
 * inapplicable action. Scope is deliberately NOT checked:
 * the keyboard router's editor-focus gate keeps shortcuts from firing while
 * the user types in unrelated inputs, but a menu activation is an explicit
 * app-level intent (and on macOS the NSMenu accelerator swallowed the
 * keystroke anyway, so the router never gets a say).
 */
export function dispatchMenuCommand(id: string): void {
  // Only the ids the native menu actually carries may run. The "menu:command"
  // event is app-wide, so without this allowlist the ipc_guard-restricted
  // preview window could emit an arbitrary registry id into the main window.
  if (!MENU_COMMAND_IDS.includes(id)) return;
  if (id === MENU_STOP_COMPILE_ID) {
    inBackground(cancelActiveCompile());
    return;
  }
  const cmd = resolveMenuCommand(id);
  if (!cmd) return;
  if (cmd.when && !cmd.when()) return;
  dispatchCommand(cmd);
}

/**
 * File > Close Tab. With no tab to close it closes the window, on every screen.
 * Cmd+W comes here only from there: the webview sees it first, and closes the tab.
 */
export async function closeTabOrWindow(): Promise<void> {
  if (editorOnScreen() && activeFile()) {
    requestTabAction("close");
    return;
  }
  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  // Not destroy(): the question about unsaved text comes with the request.
  await getCurrentWindow().close();
}

/** The menu items that show a shortcut, with the command each stands for. */
const MENU_SHORTCUTS: Record<string, string> = {
  "core.newProject": "core.newProject",
  "core.save": "core.save",
  "close-tab": "editor.closeTab",
  "core.toggleFocusMode": "core.toggleFocusMode",
  [MENU_COMPILE_ID]: "latex.compile",
  "latex.syncForward": "latex.syncForward",
};

/** What the menu bar has to show for the shortcuts chosen now. */
export function menuShortcuts(): Record<string, string> {
  const byId = new Map(commandCatalog().map((entry) => [entry.id, chosenShortcut(entry)]));
  const shown: Record<string, string> = {};
  for (const [item, id] of Object.entries(MENU_SHORTCUTS)) {
    const shortcut = byId.get(id);
    if (shortcut) shown[item] = shortcut;
  }
  return shown;
}

/**
 * The menu bar gets a key before the webview does, so it has to know the user's
 * shortcuts, and has to let go of its own while the settings wait for new keys.
 */
function followShortcuts(): () => void {
  if (!isMac || isTauriMobile()) return () => {};
  // The menu starts with the shortcuts commands come with.
  let changed = false;
  return createRoot((dispose) => {
    createEffect(() => {
      const recording = recordingShortcut();
      changed ||= recording || Object.keys(shortcutOverrides()).length > 0;
      if (!changed) return;
      ipc.setMenuShortcuts(recording ? {} : menuShortcuts()).catch((e) => {
        recordError("menu-shortcuts", "updating the menu bar failed", e);
      });
    });
    return dispose;
  });
}

/**
 * Listens to the menu bar. Returns a teardown, which can run before the
 * listeners are there.
 */
export function installMenuBridge(): () => void {
  const unfollow = followShortcuts();
  let disposed = false;
  const unlisten: (() => void)[] = [];
  inBackground(async () => {
    try {
      const { listen } = await import("@tauri-apps/api/event");
      unlisten.push(
        await listen<string>("menu:command", (e) => {
          if (typeof e.payload === "string") dispatchMenuCommand(e.payload);
        }),
        await listen("menu:close-tab", () => inBackground(closeTabOrWindow())),
      );
      if (disposed) unlisten.forEach((stop) => stop());
    } catch {
      /* non-Tauri context (vitest / plain-browser dev) — no native menu to bridge */
    }
  });
  return () => {
    disposed = true;
    unfollow();
    unlisten.forEach((stop) => stop());
  };
}
