import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("~/ipc", async () => (await import("~/test/ipc-mock")).ipcMock({
    saveSettings: vi.fn(async () => undefined),
    gitAvailable: vi.fn(() => false),
  }));
vi.mock("@tauri-apps/plugin-fs", () => ({
  readDir: vi.fn(async (dir: string) =>
    dir === "/A"
      ? [
          { name: "main.tex", isDirectory: false },
          { name: "chapters", isDirectory: true },
        ]
      : [{ name: "methods.tex", isDirectory: false }],
  ),
}));

import { LatexAdapter } from "~/adapters/latex/LatexAdapter";
import { bootCoreCommands } from "~/commands/boot";
import { paletteOpen_, setPaletteOpen } from "~/commands/palette-store";
import { _resetForTests, registerCommand } from "~/commands/registry";
import { WORKSPACE_COMMANDS } from "~/commands/workspace-commands";
import { TopBar } from "~/components/layout/TopBar";
import { type Msg, setLanguage } from "~/i18n";
import {
  activeFile,
  openFile,
  resetTabs,
  setLastResult,
  setProject,
  updateFileContentByPath,
} from "~/stores/editor-store";
import { __setCoarsePointerForTest } from "~/stores/viewport-store";
import { CommandPalette } from "./CommandPalette";

Element.prototype.scrollIntoView = () => {};

const ran: string[] = [];
const add = (id: string, title: string, more = {}) =>
  registerCommand({ id, title: title as Msg, run: () => void ran.push(id), ...more });
const selected = () => screen.getByRole("option", { selected: true }).textContent;
const field = () => screen.getByRole("combobox");
const type = (text: string) => fireEvent.input(field(), { target: { value: text } });

beforeEach(() => {
  ran.length = 0;
  _resetForTests();
  add("test.first", "Compile");
  add("test.second", "Close tab");
});
afterEach(() => {
  setPaletteOpen(false);
  setProject(null);
  __setCoarsePointerForTest(false);
  cleanup();
});

describe("the selected row", () => {
  it("stays the first one when the list opens under a resting pointer", () => {
    render(() => <CommandPalette />);
    setPaletteOpen(true);
    const [first, second] = screen.getAllByRole("option");
    expect(selected()).toBe(first.textContent);
    fireEvent.mouseEnter(second);
    fireEvent.mouseOver(second);
    expect(selected()).toBe(first.textContent);
    // Some browsers report a move for a pointer that did not move.
    const move = (by: number) => {
      const event = new Event("pointermove", { bubbles: true });
      second.dispatchEvent(Object.assign(event, { movementX: by, movementY: 0 }));
    };
    move(0);
    expect(selected()).toBe(first.textContent);
    move(1);
    expect(selected()).toBe(second.textContent);
  });
});

describe("the list of commands", () => {
  /** The settings, which are in a group of their own, have a test file as well. */
  const isSetting = (row: HTMLElement) =>
    row.parentElement?.firstElementChild?.textContent === "Settings";
  const titles = () =>
    screen
      .queryAllByRole("option")
      .filter((row) => !isSetting(row))
      .map((row) => row.textContent);

  it("finds one by what else it is called, and by its words in any order", () => {
    add("test.third", "Toggle visual editing", { aliases: ["WYSIWYG"] });
    add("test.fourth", "Zoom in on PDF");
    render(() => <CommandPalette />);
    setPaletteOpen(true);
    type("wysiwyg");
    expect(titles()).toEqual(["Toggle visual editing"]);
    type("pdf zoom");
    expect(titles()).toEqual(["Zoom in on PDF"]);
    // The name of a command counts for more than another word for one.
    add("test.fifth", "Go to PDF", { aliases: ["compile result"] });
    type("compile");
    expect(titles()).toEqual(["Compile", "Go to PDF"]);
  });

  it("puts what is called exactly that before what only starts with it", () => {
    _resetForTests();
    bootCoreCommands();
    for (const c of [...LatexAdapter.commands, ...WORKSPACE_COMMANDS]) registerCommand(c);
    setProject({ rootPath: "/A", rootFile: "main.tex", format: "latex", name: "A" });
    openFile({ path: "/A/main.tex", relPath: "main.tex", content: "a", dirty: false });
    setLastResult({ ok: true, diagnostics: [], log: "This is pdfTeX", durationMs: 1 });
    render(() => <CommandPalette />);
    setPaletteOpen(true);
    const first = (query: string) => {
      type(query);
      return screen.getAllByRole("option")[0].textContent;
    };
    expect(first("save")).toMatch(/^Save and compile/);
    expect(first("build")).toMatch(/^Compile/);
    expect(first("save build log")).toMatch(/^Save build log/);
    resetTabs();
    setLastResult(null);
  });

  it("asks what can run when it opens, and not while somebody types", () => {
    openFile({ path: "/A/main.tex", relPath: "main.tex", content: "a", dirty: false });
    let possible = false;
    const when = vi.fn(() => activeFile() !== null && possible);
    add("test.third", "Stop", { when });
    render(() => <CommandPalette />);
    when.mockClear();
    for (const text of ["ab", "abc"]) updateFileContentByPath("/A/main.tex", text);
    expect(when).not.toHaveBeenCalled();
    setPaletteOpen(true);
    expect(titles()).not.toContain("Stop");
    setPaletteOpen(false);
    // Much of what is asked is not a signal, for example what is on the page.
    possible = true;
    setPaletteOpen(true);
    expect(titles()).toContain("Stop");
    resetTabs();
  });

  it("names keys only where there are some", () => {
    add("test.third", "New project", { shortcut: "Mod+N" });
    render(() => <CommandPalette />);
    setPaletteOpen(true);
    type("new project");
    expect(titles()).toEqual(["New projectCtrlN"]);
    __setCoarsePointerForTest(true);
    expect(titles()).toEqual(["New project"]);
  });

  it("has every group once, wherever its commands were registered", () => {
    _resetForTests();
    add("test.a", "Save", { group: "File" });
    add("test.b", "Compile", { group: "Build" });
    add("test.c", "Close tab", { group: "File" });
    render(() => <CommandPalette />);
    setPaletteOpen(true);
    expect(screen.getAllByText("File")).toHaveLength(1);
    expect(titles()).toEqual(["Save", "Close tab", "Compile"]);
  });
});

it("finds a command by its Czech name without accents, and by the English one", async () => {
  add("test.third", "Rename label", { group: "Snippets" });
  render(() => <CommandPalette />);
  setPaletteOpen(true);
  await setLanguage("cs");
  expect(screen.getAllByText("Snippety").length).toBeGreaterThan(0);
  for (const words of ["prejmenovat navesti", "rename label"]) {
    type(words);
    expect(selected()).toBe("Přejmenovat návěští (\\label)");
  }
  await setLanguage("en");
  expect(selected()).toBe("Rename label");
});

describe("the way into it", () => {
  it("is on the library's bar, with nothing but a finger too", () => {
    __setCoarsePointerForTest(true);
    render(() => (
      <>
        <TopBar search={{ value: "", onInput: () => {} }} />
        <CommandPalette />
      </>
    ));
    const button = screen.getByRole("button", { name: "Open command palette" });
    expect(button.querySelector("svg")).toBeTruthy();
    fireEvent.click(button);
    expect(paletteOpen_()).toBe(true);
    // No Escape key there either.
    fireEvent.click(screen.getByRole("button", { name: "Close command palette" }));
    expect(paletteOpen_()).toBe(false);
  });
});

it("can be narrowed to the files of the project without knowing the prefix", async () => {
  setProject({ rootPath: "/A", rootFile: "main.tex", format: "latex", name: "A" });
  render(() => (
    <>
      <div data-editor-shell />
      <CommandPalette />
    </>
  ));
  setPaletteOpen(true);
  fireEvent.click(screen.getByRole("button", { name: "file: only files" }));
  await vi.waitFor(() =>
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual([
      "main.texmain.tex",
      "methods.texchapters/methods.tex",
    ]),
  );
  expect(document.activeElement).toBe(field());
  type("file:meth");
  expect(screen.getAllByRole("option")).toHaveLength(1);
});
