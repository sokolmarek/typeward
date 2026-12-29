import { render, screen, waitFor } from "@solidjs/testing-library";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ check: vi.fn(), kind: vi.fn(async () => "msix") }));
vi.mock("@tauri-apps/plugin-updater", () => ({ check: h.check }));
vi.mock("~/ipc", async () =>
  (await import("~/test/ipc-mock")).ipcMock({
    updaterInstallKind: h.kind,
    saveSettings: async () => undefined,
  }),
);

const { checkForUpdates, scheduleBootUpdateCheck } = await import("./updater");
const { pendingToasts } = await import("./toast");
const { AboutPanel } = await import("~/screens/settings/AboutPanel");
const { searchSettings, settingsHere } = await import("~/screens/settings/settings-index");

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

// The store updates its copies. The installer from GitHub would put a second
// Typeward next to one, and the plugin is not even loaded there.
it("never looks for an update in a copy from the Microsoft Store", async () => {
  scheduleBootUpdateCheck(() => true);
  await vi.advanceTimersByTimeAsync(60_000);
  await checkForUpdates({ silent: true });
  expect(pendingToasts()).toEqual([]);

  await checkForUpdates({ silent: false });
  expect(pendingToasts()).toMatchObject([
    { kind: "info", title: "Updates are managed by your app store" },
  ]);
  expect(h.check).not.toHaveBeenCalled();
  expect(h.kind).toHaveBeenCalledTimes(1);
});

it("has no settings for updates there, and the search finds none", async () => {
  vi.useRealTimers();
  render(() => <AboutPanel />);
  await waitFor(() => screen.getByText("Version"));
  expect(screen.queryByText("Check for updates")).toBeNull();
  expect(screen.queryByText("Check automatically")).toBeNull();
  const ids = [...settingsHere(), ...["updates", "upgrade"].flatMap((q) => searchSettings(q).map((s) => s.id))];
  expect(ids).not.toContain("check-updates");
  expect(ids).not.toContain("auto-updates");
  expect(ids).toContain("version");
});
