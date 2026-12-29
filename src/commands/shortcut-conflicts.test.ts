import { beforeEach, describe, expect, it } from "vitest";
import { setShortcutOverrides } from "~/stores/shortcut-store";
import { bootCoreCommands } from "./boot";
import { commandCatalog, type CatalogEntry } from "./catalog";
import { _resetForTests } from "./registry";
import { shortcutConflicts } from "./shortcut-conflicts";

const entry = (id: string): CatalogEntry => commandCatalog().find((e) => e.id === id)!;

beforeEach(() => {
  _resetForTests();
  bootCoreCommands();
  setShortcutOverrides({});
});

describe("the list of commands", () => {
  it("has the ones that only exist while a project is open", () => {
    const ids = commandCatalog().map((e) => e.id);
    expect(ids).toEqual(expect.arrayContaining(["latex.draftChapter", "editor.closeTab", "pdf.find"]));
    // Both formats have a Compile command, and it is one to the user.
    expect(ids.filter((id) => id.endsWith(".compile"))).toEqual(["latex.compile"]);
  });

  it("starts without two commands on the same keys", async () => {
    for (const e of commandCatalog()) {
      if (!e.shortcut) continue;
      const { blocked, commands } = await shortcutConflicts(e, e.shortcut);
      expect({ id: e.id, blocked, commands }).toEqual({ id: e.id, blocked: null, commands: [] });
    }
  });
});

describe("choosing keys that are taken", () => {
  const conflicts = (id: string, shortcut: string) => shortcutConflicts(entry(id), shortcut);

  it("names the command that has them, with the user's own choices", async () => {
    expect((await conflicts("format.list", "Mod+B")).commands.map((c) => c.title)).toEqual(["Bold"]);
    setShortcutOverrides({ "format.bold": "F9" });
    expect((await conflicts("format.list", "Mod+B")).commands).toEqual([]);
    expect((await conflicts("format.list", "F9")).commands.map((c) => c.title)).toEqual(["Bold"]);
  });

  it("does not hand out copy, paste, and the keys of the system", async () => {
    expect((await conflicts("format.list", "Mod+C")).blocked).toContain("copy");
    expect((await conflicts("format.list", "Alt+F4")).blocked).toContain("close the window");
  });

  it("says what the editor and the PDF preview do with them", async () => {
    expect((await conflicts("format.list", "Mod+/")).notes).toEqual([
      expect.stringContaining("turn lines into comments"),
    ]);
    // Written with a capital letter there, which means Shift.
    expect((await conflicts("format.list", "Alt+Shift+A")).notes).toEqual([
      expect.stringContaining("turn the selection into a comment"),
    ]);
    expect((await conflicts("format.list", "Mod+Shift+ArrowLeft")).notes).toEqual([
      expect.stringContaining("extend the selection"),
    ]);
    expect((await conflicts("format.list", "Mod+F")).notes).toHaveLength(2);
    expect((await conflicts("format.list", "Mod+Shift+Y")).notes).toEqual([]);
  });

  it("says nothing about the editor for the keys a command comes with", async () => {
    setShortcutOverrides({ "format.italic": "F9" });
    expect((await conflicts("format.italic", "Mod+I")).notes).toEqual([]);
  });
});
