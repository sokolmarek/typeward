import { beforeEach, describe, expect, it } from "vitest";
import { msg } from "~/i18n";
import { setShortcutOverrides } from "~/stores/shortcut-store";
import { __setCoarsePointerForTest } from "~/stores/viewport-store";
import {
  _resetForTests,
  commands,
  declaredCommands,
  getCommand,
  registerCommand,
  shortcutOf,
  unregisterCommand,
  withShortcut,
} from "./registry";

const noop = () => {};

beforeEach(() => {
  _resetForTests();
  setShortcutOverrides({});
});

describe("command registry", () => {
  it("registers and retrieves a command by id", () => {
    registerCommand({ id: "test.a", title: msg("A"), run: noop });
    expect(getCommand("test.a")?.title).toBe("A");
    expect(commands().map((c) => c.id)).toEqual(["test.a"]);
  });

  it("replaces an existing command on re-register (idempotent by id)", () => {
    registerCommand({ id: "test.a", title: msg("first"), run: noop });
    registerCommand({ id: "test.a", title: msg("second"), run: noop });
    expect(getCommand("test.a")?.title).toBe("second");
    expect(commands()).toHaveLength(1);
  });

  it("unregisters a command", () => {
    registerCommand({ id: "test.a", title: msg("A"), run: noop });
    registerCommand({ id: "test.b", title: msg("B"), run: noop });
    unregisterCommand("test.a");
    expect(getCommand("test.a")).toBeUndefined();
    expect(commands().map((c) => c.id)).toEqual(["test.b"]);
  });

  it("ignores unregister of an unknown id without throwing", () => {
    expect(() => unregisterCommand("nope")).not.toThrow();
  });
});

describe("shortcuts the user chose", () => {
  beforeEach(() => {
    registerCommand({ id: "format.bold", title: msg("Bold"), shortcut: "Mod+B", run: noop });
    registerCommand({ id: "core.save", title: msg("Save"), shortcut: "Mod+S", run: noop });
  });

  it("replace the ones commands come with, everywhere they are read", () => {
    setShortcutOverrides({ "format.bold": "Mod+Shift+B", "core.save": "" });
    expect(getCommand("format.bold")?.shortcut).toBe("Mod+Shift+B");
    expect(commands().map((c) => c.shortcut)).toEqual(["Mod+Shift+B", undefined]);
    expect(withShortcut("Bold", "format.bold")).toBe("Bold (Ctrl+Shift+B)");
    expect(withShortcut("Save", "core.save")).toBe("Save");
    expect(declaredCommands().map((c) => c.shortcut)).toEqual(["Mod+B", "Mod+S"]);
  });

  it("are not written out where there are no keys to press", () => {
    __setCoarsePointerForTest(true);
    try {
      expect(withShortcut("Bold", "format.bold")).toBe("Bold");
    } finally {
      __setCoarsePointerForTest(false);
    }
  });

  it("wait for a command that is registered later", () => {
    setShortcutOverrides({ "latex.compile": "F9" });
    expect(shortcutOf("latex.compile", "typst.compile")).toBeUndefined();
    // Compile is one action, whichever format the project is in.
    registerCommand({ id: "typst.compile", title: msg("Compile"), shortcut: "Mod+Enter", run: noop });
    expect(shortcutOf("latex.compile", "typst.compile")).toBe("F9");
  });
});
