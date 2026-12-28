import { readFileSync } from "node:fs";
import { render, screen, waitFor } from "@solidjs/testing-library";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CustomTheme } from "~/ipc";

const backend = vi.hoisted(() => ({ themes: [] as CustomTheme[] }));

vi.mock("~/ipc", async () => {
  const { ipcMock } = await import("~/test/ipc-mock");
  return ipcMock({
    saveSettings: async () => {},
    customThemesList: async () => ({ themes: backend.themes, warnings: [] }),
  });
});

import { setActiveCustomTheme, setCustomThemesEnabled } from "~/stores/ui-store";
import { initCustomThemes, reloadCustomThemes } from "~/themes/custom-themes";
import { CustomThemesCard } from "./CustomThemesCard";

const theme = (id: string, tokens: Record<string, string>): CustomTheme => ({
  id,
  name: id,
  base: "aurora",
  tokens,
});

beforeEach(async () => {
  // The tokens as the page has them. jsdom does not know the @theme of Tailwind.
  const style = document.createElement("style");
  style.id = "tokens";
  style.textContent = readFileSync("src/themes/tokens.css", "utf8").replace(/^@theme/m, ":root");
  document.head.append(style);
  backend.themes = [
    theme("readable", { "--color-fg-1": "#ffffff" }),
    theme("faint", { "--color-fg-3": "#333333" }),
  ];
  initCustomThemes();
  await reloadCustomThemes();
  setCustomThemesEnabled(true);
});

afterEach(() => {
  document.getElementById("tokens")?.remove();
  setActiveCustomTheme(null);
  setCustomThemesEnabled(false);
});

it("says what is hard to read in a theme, and uses the theme all the same", async () => {
  setActiveCustomTheme("faint");
  render(() => <CustomThemesCard />);
  const note = await screen.findByRole("status");
  expect(note.textContent).toMatch(
    /Too low: Hints and labels \(1\.\d:1\), Brackets in the editor \(1\.\d:1\)\.$/,
  );
  expect(document.documentElement.dataset.customTheme).toBe("faint");

  setActiveCustomTheme("readable");
  await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
  expect(document.documentElement.dataset.customTheme).toBe("readable");
});
