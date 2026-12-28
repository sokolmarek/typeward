import { beforeEach, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ version: "9.0.0", closed: 0, check: vi.fn() }));
vi.mock("@tauri-apps/plugin-updater", () => ({ check: h.check }));
vi.mock("~/ipc", async () => (await import("~/test/ipc-mock")).ipcMock({}));

const { checkForUpdates } = await import("./updater");
const { requestUpdateDialog_, setRequestUpdateDialog } = await import("~/commands/palette-store");
const { notifications } = await import("~/stores/notifications-store");

beforeEach(() => {
  h.closed = 0;
  h.check.mockImplementation(async () => ({
    version: h.version,
    currentVersion: "0.1.1",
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
