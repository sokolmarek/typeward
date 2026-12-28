import { MemoryRouter, Route, createMemoryHistory } from "@solidjs/router";
import { fireEvent, render } from "@solidjs/testing-library";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Project } from "~/adapters/types";

vi.mock("@tauri-apps/plugin-fs", async () => (await import("~/test/memory-fs")).pluginFsMock);
vi.mock("~/integrations/cloud/webdav/ipc", async () => (await import("~/test/memory-dav")).davIpcMock);

/** The library on disk, kept by a stand-in for the Rust commands. */
const h = vi.hoisted(() => ({
  projects: [] as Project[],
  deadlines: [] as (string | null)[],
  refuseDeadline: null as string | null,
}));
vi.mock("~/ipc", async () => {
  const { ipcMock } = await import("~/test/ipc-mock");
  const patch = (rootPath: string, change: Partial<Project>): Project => {
    h.projects = h.projects.map((p) => (p.rootPath === rootPath ? { ...p, ...change } : p));
    return h.projects.find((p) => p.rootPath === rootPath)!;
  };
  return ipcMock({
    saveSettings: async () => {},
    gitAvailable: () => false,
    listProjects: async () => h.projects,
    setProjectTrashed: async (root, trashed) => patch(root, { trashedAt: trashed ? 1 : undefined }),
    setProjectDeadline: async (root, deadline) => {
      if (h.refuseDeadline) throw h.refuseDeadline;
      h.deadlines.push(deadline);
      return patch(root, { deadline: deadline ?? undefined });
    },
    importProjectFolder: async (rootPath, name) => {
      h.projects = [...h.projects, { rootPath, name: name!, rootFile: "main.tex", format: "latex" }];
      return h.projects.at(-1)!;
    },
    setProjectIntegrations: async (root, integrations) => patch(root, { integrations }),
  });
});

import { createCloudBackedProject } from "~/integrations/cloud/create";
import { pendingToasts } from "~/lib/toast";
import {
  integrationsSettings,
  setIntegrationsSettings,
  setProjectsRoot,
} from "~/stores/settings-store";
import { setDefaultView } from "~/stores/workspace-store";
import { memoryDav } from "~/test/memory-dav";
import { memoryFs } from "~/test/memory-fs";
import { boundAccount } from "~/test/sync-harness";
import { setTheme } from "~/themes/theme-store";

import ProjectsScreen from "./ProjectsScreen";

const connect = (accounts = [boundAccount]) =>
  setIntegrationsSettings({ ...integrationsSettings(), cloud: { accounts } });

beforeEach(() => {
  h.projects = [];
  h.deadlines = [];
  h.refuseDeadline = null;
  memoryFs.reset();
  memoryDav.reset();
  setProjectsRoot("/projects");
  connect();
  memoryDav.put("Typeward/Thesis/main.tex", "text");
  memoryDav.put("Typeward/Paper/main.tex", "text");
});

/** The thesis folder of the server, already set up on this device. */
async function localThesis(change: Partial<Project> = {}): Promise<Project> {
  const { project } = await createCloudBackedProject({
    account: boundAccount,
    remoteRoot: { id: "Typeward/Thesis", name: "Thesis" },
    name: "My PhD",
    format: "latex",
    projectsRoot: "/projects",
  });
  h.projects = h.projects.map((p) => ({ ...p, ...change }));
  return h.projects.find((p) => p.rootPath === project.rootPath)!;
}

function showLibrary() {
  const history = createMemoryHistory();
  history.set({ value: "/projects" });
  render(() => (
    <MemoryRouter history={history}>
      <Route path="/projects" component={ProjectsScreen} />
      <Route path="/editor" component={() => null} />
    </MemoryRouter>
  ));
  return { opened: () => new URL(history.get(), "http://x").searchParams.get("path") };
}

const page = () => document.body.textContent!;
const button = (label: string) =>
  [...document.querySelectorAll("button")].find(
    (b) => b.textContent?.trim() === label || b.getAttribute("aria-label") === label,
  );
const press = async (label: string) => {
  await vi.waitFor(() => expect(button(label), label).toBeDefined());
  fireEvent.click(button(label)!);
};
const menuItem = async (label: string) => {
  await press("Project options");
  await press(label);
};
const radio = (label: RegExp) =>
  [...document.querySelectorAll("label")]
    .find((l) => label.test(l.textContent!))!
    .querySelector("input")!;

async function chooseCloud() {
  await press("New project");
  await vi.waitFor(() => expect(page()).toContain("Sync with a connected WebDAV server"));
  fireEvent.click(radio(/^Cloud/));
}

describe("a cloud project in the library", () => {
  it("says where it syncs, or that it does not", async () => {
    await localThesis();
    showLibrary();
    const chip = () => document.querySelector('[title*="me@dav.example.com"]');
    await vi.waitFor(() => expect(chip()?.textContent).toBe("Cloud"));
    expect(chip()?.getAttribute("title")).toBe("Syncs with Typeward/Thesis on me@dav.example.com");

    connect([]);
    await vi.waitFor(() => expect(chip()?.textContent).toBe("Sync off"));
  });

  it("goes to the trash without the server noticing, and says so", async () => {
    const thesis = await localThesis();
    showLibrary();
    memoryDav.log = [];
    await menuItem("Move to trash");
    await vi.waitFor(() =>
      expect(pendingToasts().at(-1)?.description).toBe(
        "My PhD is in the trash on this device. Its files on the server stay in Typeward/Thesis.",
      ),
    );
    expect(memoryDav.log).toEqual([]);
    expect(memoryFs.text(`${thesis.rootPath}/main.tex`)).toBe("text");
  });

  it("names what would be lost before it is deleted for good", async () => {
    const { rootPath } = await localThesis({ trashedAt: 1 });
    memoryFs.put(`${rootPath}/main.tex`, "edited offline");
    memoryFs.put(`${rootPath}/chapters/new.tex`, "never uploaded");
    showLibrary();
    await press("Trashed projects1");
    await menuItem("Delete permanently…");

    await vi.waitFor(() => expect(page()).toContain("these 2 files"));
    expect(page()).toContain("The files on the server stay in Typeward/Thesis.");
    const listed = [...document.querySelectorAll('[role="dialog"] li')].map((li) => li.textContent);
    expect(listed).toEqual(["main.tex", "chapters/new.tex"]);
  });
});

describe("a new cloud project", () => {
  it("uses the only connected account without asking", async () => {
    showLibrary();
    await chooseCloud();
    expect(radio(/me@dav.example.com/).checked).toBe(true);
    await vi.waitFor(() => expect(button("Paper")).toBeDefined());
  });

  it("leaves the choice open between two accounts", async () => {
    connect([boundAccount, { ...boundAccount, accountId: "me@other.example.com" }]);
    showLibrary();
    await chooseCloud();
    expect(radio(/me@dav.example.com/).checked).toBe(false);
    expect(radio(/me@other.example.com/).checked).toBe(false);
  });

  it("opens the copy this device has instead of making a second one", async () => {
    const thesis = await localThesis({ deadline: "2027-01-01" });
    const before = memoryFs.allPaths();
    const { opened } = showLibrary();
    await chooseCloud();
    await press("ThesisOn this device");
    await vi.waitFor(() =>
      expect(page()).toContain('"My PhD" on this device already syncs with that folder.'),
    );
    await press("Open project");

    await vi.waitFor(() => expect(opened()).toBe(thesis.rootPath));
    expect(memoryFs.allPaths()).toEqual(before);
    expect(h.projects).toEqual([thesis]);
  });

  it("takes that copy out of the trash first", async () => {
    const thesis = await localThesis({ trashedAt: 1 });
    const { opened } = showLibrary();
    await chooseCloud();
    await press("ThesisIn the trash here");
    await press("Restore and open");

    await vi.waitFor(() => expect(opened()).toBe(thesis.rootPath));
    expect(h.projects.map((p) => p.trashedAt)).toEqual([undefined]);
  });
});

describe("the deadline of a project", () => {
  const paper = (change: Partial<Project> = {}): Project => ({
    name: "Paper",
    rootPath: "/projects/Paper",
    rootFile: "main.tex",
    format: "latex",
    ...change,
  });
  const dateField = () => document.querySelector<HTMLInputElement>('input[type="date"]');
  /** What Chromium reports while a year is typed into a date field. */
  const typeDate = (...values: string[]) => {
    for (const value of values) {
      fireEvent.input(dateField()!, { target: { value } });
      fireEvent.change(dateField()!, { target: { value } });
    }
  };
  const lastToast = () => {
    const toast = pendingToasts().at(-1);
    return `${toast?.title}: ${toast?.description}`;
  };

  beforeEach(() => setDefaultView("cards"));

  it("is saved once the whole date is typed", async () => {
    h.projects = [paper({ deadline: "2027-06-01" })];
    showLibrary();
    await press("Change deadline");
    typeDate("0002-05-20", "0020-05-20", "0202-05-20");
    await Promise.resolve();
    expect(h.deadlines).toEqual([]);
    expect(dateField()!.value).toBe("0202-05-20");

    typeDate("2027-05-20");
    fireEvent.blur(dateField()!);
    await vi.waitFor(() => expect(h.deadlines).toEqual(["2027-05-20"]));
    expect(dateField()).not.toBeNull();
  });

  it("is saved when the popover closes, by Enter or by a click elsewhere", async () => {
    h.projects = [paper({ deadline: "2027-06-01" })];
    showLibrary();
    await press("Change deadline");
    typeDate("2027-05-20");
    fireEvent.keyDown(dateField()!, { key: "Enter" });
    await vi.waitFor(() => expect(h.deadlines).toEqual(["2027-05-20"]));
    expect(dateField()).toBeNull();

    await press("Change deadline");
    typeDate("2027-05-21");
    fireEvent.mouseDown(document.body);
    await vi.waitFor(() => expect(h.deadlines).toEqual(["2027-05-20", "2027-05-21"]));
    expect(dateField()).toBeNull();
  });

  it("leaves the card and the focus in place", async () => {
    h.projects = [paper({ deadline: "2027-06-01" })];
    showLibrary();
    await vi.waitFor(() => expect(button("Change deadline")).toBeDefined());
    const calendar = button("Change deadline")!;
    calendar.focus();
    fireEvent.click(calendar);
    typeDate("2027-05-20");
    fireEvent.keyDown(dateField()!, { key: "Enter" });
    await vi.waitFor(() => expect(calendar.title).toContain("20"));
    expect(document.activeElement).toBe(calendar);
  });

  it("keeps the old date when the typed one cannot be meant", async () => {
    h.projects = [paper({ deadline: "2027-06-01" })];
    showLibrary();
    await press("Change deadline");
    typeDate("0202-05-20");
    fireEvent.blur(dateField()!);
    await vi.waitFor(() => expect(page()).toContain("Enter a year from 2000 to 2099."));
    fireEvent.mouseDown(document.body);
    await vi.waitFor(() => expect(dateField()).toBeNull());
    expect(h.deadlines).toEqual([]);
    expect(lastToast()).toMatch(/^Deadline not changed: Paper is still due on .*2027/);
  });

  it("can be set in the list, outside of the row that would cut it off", async () => {
    setDefaultView("list");
    h.projects = [paper()];
    showLibrary();
    await press("Set a deadline");
    fireEvent.click(document.querySelector('[role="switch"]')!);
    await vi.waitFor(() => expect(dateField()).not.toBeNull());
    expect(dateField()!.closest(".overflow-hidden")).toBeNull();
    typeDate("2027-05-20");
    fireEvent.blur(dateField()!);
    await vi.waitFor(() => expect(h.projects[0].deadline).toBe("2027-05-20"));
  });

  it.each([
    ["lamplight", "dark"],
    ["paper", "light"],
  ] as const)("has a calendar button that can be seen in %s", async (name, scheme) => {
    setTheme(name);
    h.projects = [paper({ deadline: "2027-06-01" })];
    showLibrary();
    await press("Change deadline");
    // The browser draws the button, black unless it is told that the page is dark.
    expect(dateField()!.style.getPropertyValue("color-scheme")).toBe(scheme);
  });

  it("is taken away with the switch", async () => {
    h.projects = [paper({ deadline: "2027-06-01" })];
    showLibrary();
    await press("Change deadline");
    fireEvent.click(document.querySelector('[role="switch"]')!);
    await vi.waitFor(() => expect(h.deadlines).toEqual([null]));
  });

  it("says so when it could not be saved", async () => {
    h.projects = [paper({ deadline: "2027-06-01" })];
    h.refuseDeadline = "the disk is full";
    showLibrary();
    await press("Change deadline");
    typeDate("2027-05-20");
    fireEvent.blur(dateField()!);
    await vi.waitFor(() =>
      expect(lastToast()).toBe("Couldn't save the deadline: the disk is full"),
    );
    expect(h.projects[0].deadline).toBe("2027-06-01");
  });

  it("has to be a real one for a new project too", async () => {
    showLibrary();
    await press("New project");
    await vi.waitFor(() => expect(dateField()).not.toBeNull());
    fireEvent.input(document.querySelector('[placeholder="My thesis"]')!, {
      target: { value: "Thesis" },
    });
    typeDate("0202-05-20");
    await press("Create");
    await vi.waitFor(() => expect(page()).toContain("Enter a year from 2000 to 2099"));
    expect(h.projects).toEqual([]);
  });
});

describe("the menu of a project", () => {
  // A long press on a touch screen sends no mousedown first, so the open menu
  // is not closed before the next one is asked for.
  it("moves to the project that was asked for last", async () => {
    setDefaultView("cards");
    h.projects = ["Thesis", "Paper"].map((name) => ({
      name,
      rootPath: `/projects/${name}`,
      rootFile: "main.tex",
      format: "latex",
    }));
    showLibrary();
    const card = (name: string) =>
      [...document.querySelectorAll('[role="button"]')].find((c) => c.textContent?.includes(name));
    await vi.waitFor(() => expect(card("Paper")).toBeDefined());
    fireEvent.contextMenu(card("Thesis")!, { button: 2, clientX: 10, clientY: 20 });
    fireEvent.contextMenu(card("Paper")!, { button: 2, clientX: 30, clientY: 60 });

    const menus = document.querySelectorAll<HTMLElement>('[role="menu"]');
    expect([...menus].map((m) => [m.style.left, m.style.top])).toEqual([["30px", "60px"]]);
    await press("Move to trash");
    await vi.waitFor(() =>
      expect(h.projects.find((p) => p.name === "Paper")?.trashedAt).toBe(1),
    );
    expect(h.projects.find((p) => p.name === "Thesis")?.trashedAt).toBeUndefined();
  });
});

describe("the buttons on a project", () => {
  it.each(["Edit tags…", "Set a deadline…", "Rename…", "Duplicate"])("have the focus again after %s", async (item) => {
    setDefaultView("cards");
    h.projects = [
      { name: "Paper", rootPath: "/projects/Paper", rootFile: "main.tex", format: "latex" },
    ];
    showLibrary();
    await vi.waitFor(() => expect(button("Project options")).toBeDefined());
    const options = button("Project options")!;
    options.focus();
    fireEvent.click(options);
    await vi.waitFor(() => expect(button("Open")).toBe(document.activeElement));
    button(item)!.focus();
    fireEvent.click(button(item)!);
    await vi.waitFor(() => expect(document.activeElement?.tagName).toBe("INPUT"));
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    await vi.waitFor(() => expect(document.activeElement).toBe(options));
  });

  it.each(["cards", "list"] as const)("have their own keys in the %s view", async (view) => {
    setDefaultView(view);
    h.projects = [
      { name: "Paper", rootPath: "/projects/Paper", rootFile: "main.tex", format: "latex" },
    ];
    const { opened } = showLibrary();
    const reached: string[] = [];
    const listen = (e: KeyboardEvent) => reached.push(e.key);
    window.addEventListener("keydown", listen);
    await vi.waitFor(() => expect(button("Project options")).toBeDefined());
    for (const label of ["Project options", "Set a deadline"]) {
      // Not prevented, so the browser presses the button.
      expect(fireEvent.keyDown(button(label)!, { key: "Enter" }), label).toBe(true);
      // The shortcuts of the app work from here as well.
      fireEvent.keyDown(button(label)!, { key: "n", ctrlKey: true });
      expect(reached.splice(0), label).toEqual(["Enter", "n"]);
    }
    window.removeEventListener("keydown", listen);

    fireEvent.keyDown(button("Project options")!.closest('[role="button"]')!, { key: "Enter" });
    await vi.waitFor(() => expect(opened()).toBe("/projects/Paper"));
  });
});
