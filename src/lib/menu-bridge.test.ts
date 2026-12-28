import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  closeTabOrWindow,
  dispatchMenuCommand,
  MENU_COMMAND_IDS,
  MENU_STOP_COMPILE_ID,
  menuShortcuts,
  resolveMenuCommand,
} from "./menu-bridge";
import { LatexAdapter } from "~/adapters/latex/LatexAdapter";
import { TypstAdapter } from "~/adapters/typst/TypstAdapter";
import { bootCoreCommands, registerAdapterCommands } from "~/commands/boot";
import {
  _resetForTests,
  registerCommand,
} from "~/commands/registry";
import { msg } from "~/i18n";
import { openFile, resetTabs } from "~/stores/editor-store";
import { setShortcutOverrides } from "~/stores/shortcut-store";
import { tabActionIntent } from "~/stores/ui-store";

const closeWindow = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ close: closeWindow }) }));

// The menu/registry drift guard: every id lib.rs's install_macos_menu can
// emit must resolve to a registered command — otherwise a renamed or deleted
// command leaves a dead menu item that only a Mac smoke test could catch.
describe("macOS menu / command registry drift", () => {
  beforeEach(() => {
    _resetForTests();
    bootCoreCommands();
    // Adapter commands (compile, forward search) register on project load;
    // one adapter is live at a time, and LaTeX carries the larger command
    // set (latex.syncForward), so it's the drift baseline.
    registerAdapterCommands(LatexAdapter);
  });

  it.each([
    ["LaTeX", LatexAdapter],
    ["Typst", TypstAdapter],
  ])("every menu item runs a command in a %s project", (_, adapter) => {
    _resetForTests();
    bootCoreCommands();
    registerAdapterCommands(adapter);
    for (const id of MENU_COMMAND_IDS) {
      if (id === MENU_STOP_COMPILE_ID) continue; // the bridge stops the build itself
      expect(resolveMenuCommand(id), `menu item id "${id}" has no registered command`).toBeDefined();
    }
  });

  it("menu dispatch treats gated-off and unknown ids as silent no-ops", () => {
    let ran = 0;
    let gate = false;
    // Use a real menu id (in MENU_COMMAND_IDS) so the allowlist lets it through
    // and the when-gate is what decides.
    registerCommand({
      id: "core.toggleFocusMode",
      title: msg("Toggle focus mode"),
      when: () => gate,
      run: () => {
        ran += 1;
      },
    });
    dispatchMenuCommand("core.toggleFocusMode"); // gated off
    dispatchMenuCommand("test.notRegistered"); // unknown
    expect(ran).toBe(0);
    gate = true;
    dispatchMenuCommand("core.toggleFocusMode"); // gated on
    expect(ran).toBe(1);
  });

  it("menu dispatch ignores registered ids that aren't native-menu ids", () => {
    let ran = 0;
    // Even a live, gated-on command runs ONLY if it's a real menu id — the
    // allowlist stops the app-wide menu:command event (reachable from the
    // ipc_guard-restricted preview window) from invoking arbitrary commands.
    registerCommand({
      id: "test.notInMenu",
      title: msg("Not a menu item"),
      when: () => true,
      run: () => {
        ran += 1;
      },
    });
    dispatchMenuCommand("test.notInMenu");
    expect(ran).toBe(0);
  });
});

describe("the shortcuts in the macOS menu bar", () => {
  beforeEach(() => {
    _resetForTests();
    bootCoreCommands();
    setShortcutOverrides({});
  });

  it("are the ones the menu is built with, until the user chooses others", () => {
    // Mirrors install_macos_menu in src-tauri/src/lib.rs.
    expect(menuShortcuts()).toEqual({
      "core.newProject": "Mod+N",
      "core.save": "Mod+S",
      "close-tab": "Mod+W",
      "core.toggleFocusMode": "Mod+Shift+D",
      "editor.compile": "Mod+Enter",
      "latex.syncForward": "Mod+J",
    });
    setShortcutOverrides({ "latex.compile": "F9", "core.save": "" });
    expect(menuShortcuts()["editor.compile"]).toBe("F9");
    expect(menuShortcuts()).not.toHaveProperty("core.save");
  });
});

describe("File > Close Tab", () => {
  const shell = document.createElement("div");
  shell.dataset.editorShell = "";

  beforeEach(() => {
    closeWindow.mockClear();
    resetTabs();
    shell.remove();
  });

  it("closes the tab in the editor, and the window once there is none", async () => {
    document.body.append(shell);
    openFile({ path: "/A/main.tex", relPath: "main.tex", content: "", dirty: false });
    await closeTabOrWindow();
    expect(tabActionIntent()?.action).toBe("close");
    expect(closeWindow).not.toHaveBeenCalled();

    resetTabs();
    await closeTabOrWindow();
    expect(closeWindow).toHaveBeenCalledOnce();
  });

  it("closes the window in the library and in Settings, and leaves the tabs alone", async () => {
    openFile({ path: "/A/main.tex", relPath: "main.tex", content: "", dirty: false });
    const before = tabActionIntent();
    await closeTabOrWindow();
    expect(closeWindow).toHaveBeenCalledOnce();
    expect(tabActionIntent()).toBe(before);
  });
});
