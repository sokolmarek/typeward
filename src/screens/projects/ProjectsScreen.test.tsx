import { MemoryRouter, Route, createMemoryHistory } from "@solidjs/router";
import { fireEvent, render } from "@solidjs/testing-library";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Project } from "~/adapters/types";

vi.mock("@tauri-apps/plugin-fs", async () => (await import("~/test/memory-fs")).pluginFsMock);
vi.mock("~/integrations/cloud/webdav/ipc", async () => (await import("~/test/memory-dav")).davIpcMock);

/** The library on disk, kept by a stand-in for the Rust commands. */
const h = vi.hoisted(() => ({ projects: [] as Project[], readOnly: false }));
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
      if (h.readOnly) throw "Access is denied. (os error 5)";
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
import { memoryDav } from "~/test/memory-dav";
import { memoryFs } from "~/test/memory-fs";
import { boundAccount } from "~/test/sync-harness";

import ProjectsScreen from "./ProjectsScreen";

const connect = (accounts = [boundAccount]) =>
  setIntegrationsSettings({ ...integrationsSettings(), cloud: { accounts } });

beforeEach(() => {
  h.projects = [];
  h.readOnly = false;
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
  await vi.waitFor(() => expect(page()).toContain("New project"));
  const tile = [...document.querySelectorAll("button")].find((b) =>
    b.textContent?.includes("template, import, or compose"),
  )!;
  fireEvent.click(tile);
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

const local = (name: string, more: Partial<Project> = {}): Project => ({
  rootPath: `/projects/${name}`,
  name,
  rootFile: "main.tex",
  format: "latex",
  ...more,
});

describe("a project in the library", () => {
  // A long press on a touch screen sends no mousedown first, so the open menu
  // is not closed before the next one is asked for.
  it("moves an open menu to the project that was asked for last", async () => {
    h.projects = [local("Thesis"), local("Paper")];
    showLibrary();
    const card = (name: string) =>
      [...document.querySelectorAll('[role="button"]')].find((c) => c.textContent?.includes(name));
    await vi.waitFor(() => expect(card("Paper")).toBeDefined());
    fireEvent.contextMenu(card("Thesis")!, { button: 2, clientX: 10, clientY: 20 });
    fireEvent.contextMenu(card("Paper")!, { button: 2, clientX: 30, clientY: 60 });

    const menus = document.querySelectorAll<HTMLElement>('[role="menu"]');
    expect([...menus].map((m) => [m.style.left, m.style.top])).toEqual([["30px", "60px"]]);
    await press("Move to trash");
    await vi.waitFor(() => expect(h.projects.map((p) => p.trashedAt)).toEqual([undefined, 1]));
  });

  it("says what failed when the deadline cannot be saved", async () => {
    h.projects = [local("Thesis", { deadline: "2027-01-01" })];
    h.readOnly = true;
    showLibrary();
    await press("Change deadline");
    fireEvent.click(document.querySelector('[role="switch"]')!);
    await vi.waitFor(() =>
      expect(pendingToasts().at(-1)).toMatchObject({
        kind: "error",
        title: "Couldn't change the deadline",
        description: "Access is denied. (os error 5)",
      }),
    );
  });
});
