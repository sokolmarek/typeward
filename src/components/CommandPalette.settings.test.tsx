import { cleanup, fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("~/ipc", async () => {
  const { ipcMock } = await import("~/test/ipc-mock");
  return ipcMock({ isDesktop: () => true, saveSettings: async () => undefined });
});
vi.mock("@tauri-apps/plugin-fs", () => ({ readDir: async () => [] }));

const { CommandPalette } = await import("./CommandPalette");
const { bootCoreCommands } = await import("~/commands/boot");
const { setNavigator, setPaletteOpen } = await import("~/commands/palette-store");
const nav = await import("~/stores/nav-store");

const went: string[] = [];
const type = (value: string) =>
  fireEvent.input(screen.getByRole("combobox"), { target: { value } });
const chosen = () => screen.getByRole("option", { selected: true });
const group = (label: string) => screen.getByText(label).parentElement!;

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  went.length = 0;
  setNavigator((to) => went.push(to));
  bootCoreCommands();
  render(() => <CommandPalette />);
  setPaletteOpen(true);
});
afterEach(() => {
  cleanup();
  nav.setSettingsSectionIntent(null);
  nav.setPreviousRoute(null);
});

describe("settings in the command palette", () => {
  it("finds one by another name for it, and opens it", async () => {
    await type("dark mode");
    expect(within(group("Settings")).getByRole("option", { name: /Theme/ })).toBe(chosen());
    expect(chosen().textContent).toContain("Appearance");

    await fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });
    expect(nav.settingsSectionIntent()).toBe("theme");
    expect(went).toEqual(["/settings"]);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("comes after a command that fits better", async () => {
    await type("reset zoom");
    expect(chosen().textContent).toMatch(/^Reset zoom/i);
    expect(group("Results").contains(chosen())).toBe(true);
  });

  it("lists the pages of the settings before anything is typed", () => {
    const pages = within(group("Settings")).getAllByRole("option");
    expect(pages[0].textContent).toBe("Appearance");
    expect(pages.map((p) => p.textContent)).toContain("Keyboard");
  });
});
