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

import { paletteOpen_, setPaletteOpen } from "~/commands/palette-store";
import { _resetForTests, registerCommand } from "~/commands/registry";
import { TopBar } from "~/components/layout/TopBar";
import { setProject } from "~/stores/editor-store";
import { __setCoarsePointerForTest } from "~/stores/viewport-store";
import { CommandPalette } from "./CommandPalette";

Element.prototype.scrollIntoView = () => {};

const ran: string[] = [];
const add = (id: string, title: string, more = {}) =>
  registerCommand({ id, title, run: () => void ran.push(id), ...more });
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
    fireEvent.pointerMove(second);
    expect(selected()).toBe(second.textContent);
  });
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
