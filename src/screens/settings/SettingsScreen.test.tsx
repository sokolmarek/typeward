import { MemoryRouter, Route } from "@solidjs/router";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppSettings } from "~/ipc";

const h = vi.hoisted(() => ({
  /** settings.json, and whether another program is holding it. */
  file: null as unknown,
  locked: true,
}));

vi.mock("~/ipc", async () => {
  const { ipcMock } = await import("~/test/ipc-mock");
  return ipcMock({
    loadSettings: vi.fn(async () => {
      if (h.locked) throw "The process cannot access the file (os error 32)";
      return h.file as AppSettings;
    }),
    saveSettings: vi.fn(async (s: AppSettings) => {
      h.file = JSON.parse(JSON.stringify(s));
    }),
  });
});
vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: vi.fn(async () => "C:/Users/me/Documents/New folder"),
  ask: vi.fn(async () => true),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("~/components/layout/TopBar", () => ({ TopBar: () => null }));

const until = (check: () => void) => vi.waitFor(check, { timeout: 4_000, interval: 10 });

// The settings store only treats a failed load as a failure inside Tauri.
(window as Window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {
  invoke: () => Promise.reject(new Error("not stubbed")),
};

const { default: SettingsScreen } = await import("./SettingsScreen");
const { pendingToasts } = await import("~/lib/toast");
const { setSettingsSectionIntent } = await import("~/stores/nav-store");
const store = await import("~/stores/settings-store");

const show = (section: string) => {
  setSettingsSectionIntent(section);
  render(() => (
    <MemoryRouter>
      <Route path="/" component={SettingsScreen} />
    </MemoryRouter>
  ));
};
const saved = () => h.file as AppSettings;

beforeEach(async () => {
  h.locked = true;
  h.file = {
    ...store.buildSettings(),
    onboarded: true,
    projectsRoot: "C:/Users/me/Documents/Thesis",
  };
  await until(() => expect(store.settingsLoaded()).toBe(true));
});
afterEach(cleanup);

describe("choosing another projects folder", () => {
  it("leaves settings.json alone while the saved settings have not loaded", async () => {
    expect(store.settingsLoadFailed()).toBe(true);
    const before = JSON.stringify(h.file);
    // The other program lets go of the file, so a write would succeed now.
    h.locked = false;

    show("projects-files");
    fireEvent.click(await screen.findByText("Change…"));
    await until(() =>
      expect(pendingToasts().at(-1)?.title).toBe("Couldn't change the projects folder"),
    );
    expect(JSON.stringify(h.file)).toBe(before);
  });

  it("works once they have, and keeps everything else in the file", async () => {
    h.locked = false;
    pendingToasts().find((t) => t.action?.label === "Retry")!.action!.run();
    await until(() => expect(store.settingsLoadFailed()).toBe(false));

    show("projects-files");
    fireEvent.click(await screen.findByText("Change…"));
    await until(() => expect(saved().projectsRoot).toBe("C:/Users/me/Documents/New folder"));
    expect(saved().onboarded).toBe(true);
    expect(store.projectsRoot()).toBe("C:/Users/me/Documents/New folder");
  });
});
