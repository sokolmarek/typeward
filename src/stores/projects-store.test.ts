import { describe, expect, it, vi } from "vitest";

import type { Project } from "~/adapters/types";
import type * as Ipc from "~/ipc";

const spies = vi.hoisted(() => ({
  loadSettings: vi.fn(),
  listProjects: vi.fn(),
  touchProjectOpened: vi.fn(async () => undefined),
}));
vi.mock("~/ipc", async (importOriginal) => ({
  ...(await importOriginal<typeof Ipc>()),
  loadSettings: spies.loadSettings,
  listProjects: spies.listProjects,
  touchProjectOpened: spies.touchProjectOpened,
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

describe("the projects used last", () => {
  const listed = (name: string, change: Partial<Project> = {}): Project => ({
    name,
    rootPath: `/p/${name}`,
    rootFile: "main.tex",
    format: "latex",
    ...change,
  });

  it("come first, without those that are put away", async () => {
    // In the order of the names, as the backend lists them.
    spies.listProjects.mockResolvedValue([
      listed("Archived", { lastOpenedAt: 90, archived: true }),
      listed("Book", { lastOpenedAt: 10 }),
      listed("Copied in", { modifiedAt: 50 }),
      listed("Copied in later", { modifiedAt: 60 }),
      listed("Draft", { lastOpenedAt: 30 }),
      listed("Essay", { lastOpenedAt: 20, modifiedAt: 99 }),
      listed("Trashed", { lastOpenedAt: 80, trashedAt: 81 }),
    ]);
    const { markOpened, recentProjects, refresh } = await import("~/stores/projects-store");
    await refresh();
    const names = (limit: number, except?: string) =>
      recentProjects(limit, except).map((p) => p.name);

    expect(names(9)).toEqual(["Draft", "Essay", "Book", "Copied in later", "Copied in"]);
    expect(names(2, "/p/Draft")).toEqual(["Essay", "Book"]);

    // Without reading the library again.
    markOpened("/p/Book");
    expect(names(2)).toEqual(["Book", "Draft"]);
    expect(spies.touchProjectOpened).toHaveBeenCalledWith("/p/Book");
  });

  it("include one that was opened while the library was being read", async () => {
    const { markOpened, recentProjects, refresh } = await import("~/stores/projects-store");
    // A new project is opened at once, and the list still knows it as never opened.
    let answer: (list: Project[]) => void = () => {};
    spies.listProjects.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const reading = refresh();
    markOpened("/p/New");
    answer([listed("Essay", { lastOpenedAt: 20 }), listed("New")]);
    await reading;
    expect(recentProjects(2).map((p) => p.name)).toEqual(["New", "Essay"]);
  });
});
