import { describe, expect, it, vi } from "vitest";

import type * as Ipc from "~/ipc";

const spies = vi.hoisted(() => ({ loadSettings: vi.fn(), listProjects: vi.fn() }));
vi.mock("~/ipc", async (importOriginal) => ({
  ...(await importOriginal<typeof Ipc>()),
  loadSettings: spies.loadSettings,
  listProjects: spies.listProjects,
  saveSettings: vi.fn(async () => undefined),
}));

describe("projects-store while the app starts", () => {
  it("lists the configured projects folder, not the default one", async () => {
    let settingsArrive = (_: Ipc.AppSettings) => {};
    spies.loadSettings.mockReturnValue(new Promise((resolve) => (settingsArrive = resolve)));
    spies.listProjects.mockResolvedValue([]);
    const { buildSettings } = await import("~/stores/settings-store");
    const { loading, refresh } = await import("~/stores/projects-store");

    const refreshed = refresh();
    await Promise.resolve();
    expect(loading()).toBe(true);
    expect(spies.listProjects).not.toHaveBeenCalled();

    settingsArrive({ ...buildSettings(), projectsRoot: "/home/me/Papers" });
    await refreshed;

    expect(spies.listProjects.mock.calls).toEqual([["/home/me/Papers"]]);
    expect(loading()).toBe(false);
  });
});
