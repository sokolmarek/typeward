import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ version: "9.0.0", closed: 0, check: vi.fn(), install: vi.fn() }));
vi.mock("@tauri-apps/plugin-updater", () => ({ check: h.check }));
vi.mock("~/ipc", async () =>
  (await import("~/test/ipc-mock")).ipcMock({
    updaterInstallKind: async () => "deb",
    saveSettings: async () => undefined,
  }),
);

const { checkForUpdates, installPendingUpdate, scheduleBootUpdateCheck } = await import(
  "./updater"
);
const { requestUpdateDialog_, setRequestUpdateDialog } = await import("~/commands/palette-store");
const { notifications, pushNotification } = await import("~/stores/notifications-store");
const { pendingToasts } = await import("~/lib/toast");

let toastMark = 0;
const toasts = () => pendingToasts().filter((t) => t.id > toastMark);

beforeEach(() => {
  h.closed = 0;
  toastMark = pendingToasts().at(-1)?.id ?? 0;
  h.check.mockImplementation(async () => ({
    version: h.version,
    currentVersion: "0.1.1",
    downloadAndInstall: h.install,
    close: async () => void h.closed++,
  }));
  setRequestUpdateDialog(null);
});

/** Start the app again and look whether the dialog came up. */
const launch = async () => {
  setRequestUpdateDialog(null);
  await checkForUpdates({ silent: true });
  return requestUpdateDialog_()?.version ?? null;
};

it("asks about a version once, and again when there is a newer one", async () => {
  h.version = "9.0.0";
  expect(await launch()).toBe("9.0.0");
  expect(await launch()).toBeNull();
  // The announcement stays, so the update is not forgotten.
  expect(notifications().filter((n) => n.title.includes("9.0.0"))).toHaveLength(1);
  h.version = "9.1.0";
  expect(await launch()).toBe("9.1.0");
});

it("always answers the user who looks for one", async () => {
  h.version = "9.2.0";
  await launch();
  setRequestUpdateDialog(null);
  await checkForUpdates({ silent: false });
  expect(requestUpdateDialog_()?.version).toBe("9.2.0");
});

it("answers the user also when the check of the launch is still running", async () => {
  h.version = "9.3.0";
  await launch();
  setRequestUpdateDialog(null);
  await Promise.all([checkForUpdates({ silent: true }), checkForUpdates({ silent: false })]);
  expect(requestUpdateDialog_()?.version).toBe("9.3.0");
});

describe("a check that fails", () => {
  // The first three are what the plugin says without a connection, for a feed
  // that is missing and for one that is broken.
  const FAILURES = [
    "error sending request for url (https://github.com/sokolmarek/typeward/releases/latest/download/latest.json)",
    "Could not fetch a valid release JSON from the remote",
    "error decoding response body",
    "operation timed out",
  ];

  it.each(FAILURES)("says the same in the language of the user: %s", async (raw) => {
    h.check.mockRejectedValue(raw);
    await checkForUpdates({ silent: false });
    expect(toasts()).toMatchObject([
      {
        kind: "error",
        title: "Couldn't check for updates",
        description:
          "Typeward could not get the update information from GitHub. Check your internet connection, or try again later.",
      },
    ]);
  });

  it.each(FAILURES)("says nothing after the start: %s", async (raw) => {
    h.check.mockRejectedValue(raw);
    await checkForUpdates({ silent: true });
    expect(toasts()).toEqual([]);
    expect(requestUpdateDialog_()).toBeNull();
  });

  it("still explains a release without a package for this copy", async () => {
    h.check.mockRejectedValue(
      "None of the fallback platforms `[\"linux-x86_64-deb\"]` were found in the response `platforms` object",
    );
    await checkForUpdates({ silent: false });
    expect(toasts()).toMatchObject([
      { kind: "info", title: "Updates come from your package manager" },
    ]);
  });

  it("ends by itself when nobody answers", async () => {
    await checkForUpdates({ silent: false });
    expect(h.check).toHaveBeenLastCalledWith({ timeout: 20_000 });
  });
});

it("names the Fedora command for an .rpm only", async () => {
  h.install.mockRejectedValue("Failed to install package");
  await checkForUpdates({ silent: false });
  await expect(installPendingUpdate()).rejects.toThrow("download the new .deb");
});

it("forgets the announcement of the version that runs, and of older ones", () => {
  const [major, minor] = __APP_VERSION__.split(".").map(Number);
  const later = `${major}.${minor + 10}.0`;
  const announced = [__APP_VERSION__, `${__APP_VERSION__}-beta.1`, "0.0.9", later];
  for (const version of announced) {
    pushNotification({ kind: "info", title: version, key: `update-available:${version}` });
  }
  pushNotification({ kind: "info", title: "a deadline", key: "deadline:0.0.9" });

  scheduleBootUpdateCheck(() => false)();
  const left = notifications().map((n) => n.title);
  expect(left).toContain(later);
  expect(left).toContain("a deadline");
  expect(announced.filter((version) => left.includes(version))).toEqual([later]);
});
