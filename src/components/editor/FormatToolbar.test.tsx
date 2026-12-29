import { render, screen } from "@solidjs/testing-library";
import { expect, it, vi } from "vitest";

vi.mock("~/ipc", async () =>
  (await import("~/test/ipc-mock")).ipcMock({
    gitAvailable: () => false,
    isDesktop: () => true,
    saveSettings: async () => {},
  }),
);

import { bootCoreCommands } from "~/commands/boot";
import { commandCatalog } from "~/commands/catalog";
import { FormatToolbar } from "./FormatToolbar";
import { openFile, resetTabs } from "~/stores/editor-store";

it("calls each button what the palette calls the command", () => {
  bootCoreCommands();
  openFile({ path: "/p/a.tex", relPath: "a.tex", content: "", dirty: false });
  render(() => <FormatToolbar />);
  const titles = commandCatalog()
    .filter((c) => c.id.startsWith("format.") || c.id === "editor.insertSymbol")
    .map((c): string => c.title);
  const names = screen
    .getAllByRole("button")
    .map((b) => b.getAttribute("aria-label"))
    .filter((name) => name !== null);
  expect(names.length).toBeGreaterThan(10);
  expect(names.filter((name) => !titles.includes(name))).toEqual([]);
  resetTabs();
});
