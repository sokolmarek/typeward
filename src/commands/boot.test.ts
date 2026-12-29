import { beforeEach, describe, expect, it, vi } from "vitest";
import { bootCoreCommands, registerAdapterCommands, unregisterAdapterCommands } from "./boot";
import { _resetForTests, commands, getCommand } from "./registry";
import type { EditorAdapter, Project } from "~/adapters/types";
import { msg } from "~/i18n";
import { openFile, resetTabs, setProject } from "~/stores/editor-store";

const { openUrl } = vi.hoisted(() => ({ openUrl: vi.fn(async () => {}) }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl }));

// bootCoreCommands is idempotent across the entire app lifetime — calling
// it many times must register each command exactly once. We can't reset its
// internal `booted` flag without exposing test plumbing, but we can verify
// the registry contents directly.
const REQUIRED_IDS = [
  "core.togglePalette",
  "core.closePalette",
  "core.newProject",
  "core.openSettings",
  "core.save",
];

describe("bootCoreCommands", () => {
  beforeEach(() => {
    _resetForTests();
  });

  it("registers the expected set of core commands once invoked", () => {
    bootCoreCommands();
    for (const id of REQUIRED_IDS) {
      expect(getCommand(id), `expected ${id} to be registered`).toBeDefined();
    }
  });

  it("does not double-register if called repeatedly", () => {
    bootCoreCommands();
    bootCoreCommands();
    const ids = commands().map((c) => c.id);
    const seen = new Set<string>();
    for (const id of ids) {
      expect(seen.has(id), `duplicate registration of ${id}`).toBe(false);
      seen.add(id);
    }
  });

  it("ships sensible shortcuts on core entries", () => {
    bootCoreCommands();
    expect(getCommand("core.togglePalette")?.shortcut).toBe("Mod+K");
    expect(getCommand("core.newProject")?.shortcut).toBe("Mod+N");
    expect(getCommand("core.save")?.shortcut).toBe("Mod+S");
  });

  it("core.save is a save+compile command gated only on an active file (no dirty gate)", () => {
    bootCoreCommands();
    const save = getCommand("core.save");
    expect(save?.title).toBe("Save and compile");
    expect(save?.scope).toBe("editor");

    setProject({ rootPath: "/A", rootFile: "main.tex", format: "latex", name: "A" } as Project);
    resetTabs();
    expect(save?.when?.()).toBe(false); // no active file

    // A CLEAN active file must still enable the command (old behavior gated on dirty).
    openFile({ path: "/A/main.tex", relPath: "main.tex", content: "x", dirty: false });
    expect(save?.when?.()).toBe(true);

    resetTabs();
    setProject(null);
  });

  it("opens the documentation in the browser, on every screen", () => {
    bootCoreCommands();
    const docs = getCommand("core.openDocumentation")!;
    expect([docs.scope, docs.when, docs.shortcut]).toEqual(["global", undefined, undefined]);
    expect(openUrl).not.toHaveBeenCalled();
    void docs.run();
    expect(openUrl.mock.calls).toEqual([["https://typeward.com/"]]);
  });

  it("offers the way to the library everywhere but there", () => {
    bootCoreCommands();
    const offeredAt = (path: string) => {
      window.history.replaceState(null, "", path);
      return getCommand("core.openLibrary")!.when!();
    };
    // The app starts on the library without going to its address.
    expect(["/", "/projects", "/settings", "/editor?path=x"].map(offeredAt)).toEqual([
      false,
      false,
      true,
      true,
    ]);
    window.history.replaceState(null, "", "/");
  });

  it("offers what shows itself in the editor only while that is on screen", () => {
    bootCoreCommands();
    // The library and the settings keep the project that was open last.
    setProject({ rootPath: "/p", rootFile: "main.tex", format: "latex", name: "p" } as Project);
    openFile({ path: "/p/main.tex", relPath: "main.tex", content: "a", dirty: false });
    const ids = ["core.fileHistory", "core.toggleFocusMode", "review.togglePanel"];
    const offered = () => ids.filter((id) => getCommand(id)!.when!());
    expect(offered()).toEqual([]);
    const shell = document.createElement("div");
    shell.dataset.editorShell = "";
    document.body.append(shell);
    expect(offered()).toEqual(ids);
    shell.remove();
    resetTabs();
    setProject(null);
  });

  it("core.saveTemplate needs an active project", () => {
    bootCoreCommands();
    const cmd = getCommand("core.saveTemplate");
    expect(cmd).toBeDefined();

    setProject(null);
    expect(cmd?.when?.()).toBe(false);

    setProject({ rootPath: "/A", rootFile: "main.tex", format: "latex", name: "A" } as Project);
    expect(cmd?.when?.()).toBe(true);

    setProject(null);
  });
});

describe("adapter command (un)registration", () => {
  const fakeAdapter: EditorAdapter = {
    languageId: "fake",
    format: "latex",
    compile: async () => ({
      ok: true,
      diagnostics: [],
      log: "",
      durationMs: 0,
    }),
    commands: [
      {
        id: "fake.runner",
        title: msg("Fake runner"),
        run: () => {},
      },
    ],
  };

  beforeEach(() => {
    _resetForTests();
  });

  it("registers and unregisters the adapter's commands as a unit", () => {
    registerAdapterCommands(fakeAdapter);
    expect(getCommand("fake.runner")).toBeDefined();
    unregisterAdapterCommands(fakeAdapter);
    expect(getCommand("fake.runner")).toBeUndefined();
  });
});
