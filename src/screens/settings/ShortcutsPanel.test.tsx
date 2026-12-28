import { cleanup, fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { bootCoreCommands } from "~/commands/boot";
import { _resetForTests, getCommand } from "~/commands/registry";
import { setLanguage } from "~/i18n";
import { setShortcutOverrides, shortcutOverrides } from "~/stores/shortcut-store";
import { __setCoarsePointerForTest, __setViewportWidthForTest } from "~/stores/viewport-store";

vi.mock("@tauri-apps/plugin-dialog", () => ({ ask: vi.fn(async () => true) }));

import { ShortcutsPanel } from "./ShortcutsPanel";

beforeEach(() => {
  _resetForTests();
  bootCoreCommands();
  setShortcutOverrides({});
});
afterEach(cleanup);

const change = (title: string) =>
  fireEvent.click(screen.getByRole("button", { name: new RegExp(`shortcut of ${title},`) }));

const press = async (init: KeyboardEventInit) => {
  const field = await screen.findByRole("button", { name: "New shortcut" });
  fireEvent.keyDown(field, init);
};
const save = () => within(screen.getByRole("dialog")).getByRole("button", { name: "Save" });

it("shows the keys in a narrow window and on a touch screen too", () => {
  __setViewportWidthForTest(800);
  __setCoarsePointerForTest(true);
  render(() => <ShortcutsPanel />);
  const row = screen.getByText("Toggle command palette").parentElement!.parentElement!;
  expect(within(row).getByText("K")).toBeTruthy();
  expect(screen.getAllByText("Alt").length).toBeGreaterThan(0);
  __setViewportWidthForTest(1280);
  __setCoarsePointerForTest(false);
});

describe("choosing a shortcut", () => {
  it("takes the keys that are pressed, without running their command", async () => {
    render(() => <ShortcutsPanel />);
    const onWindow = vi.fn();
    window.addEventListener("keydown", onWindow);
    change("Bold");
    await press({ key: "F9", code: "F9" });
    await waitFor(() => expect(save()).toHaveProperty("disabled", false));
    fireEvent.click(save());
    window.removeEventListener("keydown", onWindow);

    expect(onWindow).not.toHaveBeenCalled();
    expect(getCommand("format.bold")?.shortcut).toBe("F9");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("shows who has the keys before it takes them away", async () => {
    render(() => <ShortcutsPanel />);
    change("Bold");
    await press({ key: "i", code: "KeyI", ctrlKey: true });
    await screen.findByText(/Italic has these keys now/);
    expect(getCommand("format.italic")?.shortcut).toBe("Mod+I");

    fireEvent.click(save());
    expect(getCommand("format.bold")?.shortcut).toBe("Mod+I");
    expect(getCommand("format.italic")?.shortcut).toBeUndefined();
  });

  it("does not save keys that type or that are copy and paste", async () => {
    render(() => <ShortcutsPanel />);
    change("Bold");
    await press({ key: "b", code: "KeyB" });
    await screen.findByText(/type text or move the cursor/);
    expect(save()).toHaveProperty("disabled", true);
    await press({ key: "c", code: "KeyC", ctrlKey: true });
    await screen.findByText(/copy in every text field/);
    expect(save()).toHaveProperty("disabled", true);
  });
});

describe("going back", () => {
  it("asks when the keys a command came with are another one's now", async () => {
    setShortcutOverrides({ "format.bold": "Mod+I", "format.italic": "" });
    render(() => <ShortcutsPanel />);
    fireEvent.click(screen.getByRole("button", { name: "Reset Italic to Ctrl+I" }));
    await screen.findByText(/Bold has these keys now/);
    fireEvent.click(save());
    expect(shortcutOverrides()).toEqual({ "format.bold": "" });

    fireEvent.click(screen.getByRole("button", { name: "Reset Bold to Ctrl+B" }));
    await waitFor(() => expect(shortcutOverrides()).toEqual({}));
  });

  it("resets all of them at once", async () => {
    setShortcutOverrides({ "format.bold": "F9", "core.save": "" });
    render(() => <ShortcutsPanel />);
    fireEvent.click(screen.getByRole("button", { name: "Reset all" }));
    await waitFor(() => expect(shortcutOverrides()).toEqual({}));
  });
});

it("finds a command by its keys", () => {
  render(() => <ShortcutsPanel />);
  fireEvent.input(screen.getByRole("searchbox"), { target: { value: "ctrl+shift+d" } });
  expect(screen.getAllByRole("button", { name: /^Change the shortcut/ })).toHaveLength(1);
  expect(screen.queryByText("Toggle focus mode")).not.toBeNull();
});

it("finds a command in the language of the user without its accents, and in English", async () => {
  await setLanguage("cs");
  render(() => <ShortcutsPanel />);
  for (const value of ["priblizit", "zoom in"]) {
    fireEvent.input(screen.getByRole("searchbox"), { target: { value } });
    screen.getByText("Přiblížit");
    expect(screen.queryByText("Oddálit")).toBeNull();
  }
  await setLanguage("en");
});
