import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LatexPackagesProgress } from "~/ipc";
import { SETTINGS } from "~/screens/settings/settings-index";

const mocks = vi.hoisted(() => ({
  latexPackagesStatus: vi.fn(),
  latexPackagesInstall: vi.fn(),
  notifyError: vi.fn(),
  notifySuccess: vi.fn(),
  notifyInfo: vi.fn(),
  openSettings: vi.fn(),
  onProgress: undefined as undefined | ((e: { payload: unknown }) => void),
}));
vi.mock("~/ipc", () => mocks);
vi.mock("~/lib/toast", () => mocks);
vi.mock("~/commands/actions", () => mocks);
vi.mock("@tauri-apps/api/event", () => ({
  listen: async (_: string, handler: (e: { payload: unknown }) => void) => {
    mocks.onProgress = handler;
    return () => (mocks.onProgress = undefined);
  },
}));

const status = (over: object) => ({
  installed: false,
  installing: false,
  downloaded: 0,
  downloadBytes: 100,
  installedBytes: 200,
  ...over,
});
let store: typeof import("./latex-packages-store");

beforeEach(async () => {
  vi.resetModules();
  vi.resetAllMocks();
  store = await import("./latex-packages-store");
});

describe("latex packages store", () => {
  it("shows a download that a reloaded page finds running, until it ends", async () => {
    vi.useFakeTimers();
    mocks.latexPackagesStatus.mockResolvedValue(status({ installing: true, downloaded: 40 }));
    await store.refreshPackagesStatus();
    expect(store.packagesProgress()).toMatchObject({ step: "download", done: 40 });
    await vi.advanceTimersByTimeAsync(0);
    const unpacking: LatexPackagesProgress = { step: "unpack", done: 5, total: 100 };
    mocks.onProgress?.({ payload: unpacking });
    expect(store.packagesProgress()).toEqual(unpacking);

    mocks.latexPackagesStatus.mockResolvedValue(status({ installed: true }));
    await vi.advanceTimersByTimeAsync(1000);
    expect(store.packagesProgress()).toBeNull();
    expect(store.packagesStatus()?.installed).toBe(true);
    expect(mocks.latexPackagesInstall).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it("leads from a document that lacks a package to the download", async () => {
    mocks.latexPackagesStatus.mockResolvedValue(status({}));
    await store.offerLatexPackages();
    const [, , action] = mocks.notifyInfo.mock.calls[0] as [string, string, { run: () => void }];
    action.run();
    await vi.waitFor(() => expect(mocks.openSettings).toHaveBeenCalledWith("latex-packages"));
    expect(SETTINGS["latex-packages"].section).toBe("compile");
  });

  it("says why an installation failed and ends the progress", async () => {
    mocks.latexPackagesStatus.mockResolvedValue(status({ downloaded: 30 }));
    mocks.latexPackagesInstall.mockRejectedValue("The download was interrupted.");
    await store.installPackages();
    expect(mocks.notifyError).toHaveBeenCalledWith(
      "Couldn't install the LaTeX packages",
      "The download was interrupted.",
    );
    expect(store.packagesProgress()).toBeNull();
    expect(store.packagesStatus()?.downloaded).toBe(30);
  });
});
