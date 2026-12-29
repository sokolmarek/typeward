import { MemoryRouter, Route, createMemoryHistory } from "@solidjs/router";
import { fireEvent, render, screen } from "@solidjs/testing-library";
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Project } from "~/adapters/types";
import type { EngineProbe } from "~/ipc";

const h = vi.hoisted(() => ({ tex: true, picked: null as string | null, listError: null as string | null }));
vi.mock("~/ipc", async () => {
  const { ipcMock } = await import("~/test/ipc-mock");
  const { fakeLibrary, fakeLibraryIpc } = await import("~/test/fake-library");
  return ipcMock({
    ...fakeLibraryIpc,
    listProjects: async () => {
      if (h.listError) throw h.listError;
      return fakeLibrary.projects;
    },
    detectTex: async () =>
      ({ engines: [], anyLatexAvailable: h.tex, tectonicBundled: true }) satisfies EngineProbe,
    importProjectFolder: async (rootPath) => {
      if (!rootPath.startsWith(fakeLibrary.root)) {
        throw `path is outside the configured projects root: ${rootPath}`;
      }
      const found: Project = { rootPath, name: "Old paper", format: "latex", rootFile: "main.tex" };
      fakeLibrary.projects = [...fakeLibrary.projects, found];
      return found;
    },
  });
});
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: async () => h.picked }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
vi.mock("~/lib/watcher/client", () => ({
  watchProject: async (projectId: string) => ({ projectId, onEvent: () => () => {}, stop: async () => {} }),
}));
vi.mock("~/lib/lsp/client", () => ({
  wrap: (c: unknown) => c,
  startLsp: async () => Promise.reject(new Error("no language server")),
}));

import { closeProject } from "~/lib/open-project";
import { compileState, project } from "~/stores/editor-store";
import { buildSettings, hydrateSettings, setProjectsRoot } from "~/stores/settings-store";
import { spaces } from "~/stores/workspace-store";
import { fakeLibrary } from "~/test/fake-library";
import ProjectsScreen from "./ProjectsScreen";

const paper = (change: Partial<Project> = {}): Project => ({
  rootPath: "/projects/paper",
  name: "Paper",
  format: "latex",
  rootFile: "main.tex",
  ...change,
});

beforeEach(async () => {
  await closeProject({ ask: false });
  const settings = buildSettings();
  hydrateSettings({
    ...settings,
    workspace: {
      ...settings.workspace!,
      enableSpaces: true,
      spaces: [{ id: "s1", name: "Teaching", tint: "ok" }],
    },
  });
  expect(spaces()).toHaveLength(1);
  setProjectsRoot(fakeLibrary.root);
  fakeLibrary.reset();
  Object.assign(h, { tex: true, picked: null, listError: null });
});

function showLibrary(projects: Project[] = []) {
  fakeLibrary.projects = projects;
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
const press = async (name: string | RegExp) =>
  fireEvent.click(await screen.findByRole("button", { name }));
const says = (title: string) => screen.findByRole("heading", { name: title });
const search = (text: string) =>
  fireEvent.input(screen.getByPlaceholderText(/^Search/), { target: { value: text } });

describe("a library without projects", () => {
  it("says what it is for and opens the sample that this computer can compile", async () => {
    const { opened } = showLibrary();
    await says("Your documents will be here");
    expect(page()).not.toContain("template, import, or compose");
    await press(/^Open the sample/);
    await vi.waitFor(() => expect(compileState()).toBe("ok"));
    expect(project()?.name).toBe("LaTeX sample");
    expect(opened()).toBe("/projects/LaTeX-sample");
  });

  it("opens the Typst sample where LaTeX is not installed", async () => {
    h.tex = false;
    showLibrary();
    await press(/^Open the sample/);
    await vi.waitFor(() => expect(project()?.name).toBe("Typst sample"));
  });

  it("starts a new project or one from a template", async () => {
    const { opened } = showLibrary();
    await press(/^New project.*empty document/);
    await screen.findByPlaceholderText("My thesis");
    await press("Cancel");
    await press(/^Start from a template/);
    await press(/^Article/);
    await press("Create");
    await vi.waitFor(() => expect(opened()).toBe("/projects/Article"));
  });

  it("opens a folder that is there already", async () => {
    h.picked = "/projects/old-paper";
    const { opened } = showLibrary();
    await press(/^Open a folder/);
    await vi.waitFor(() => expect(opened()).toBe("/projects/old-paper"));
  });

  it("says what to do about a folder that is somewhere else", async () => {
    // The stand-in above refuses it in Rust's own words.
    const rust = readFileSync("src-tauri/src/commands.rs", "utf8");
    expect(rust).toContain('"path is outside the configured projects root: {}"');

    h.picked = "/downloads/old-paper";
    showLibrary();
    await press(/^Open a folder/);
    await vi.waitFor(() =>
      expect(page()).toContain(
        "Import only works for folders inside your projects root (/projects). Move the folder there first",
      ),
    );
  });

  it("does not hide projects that are only in the trash", async () => {
    showLibrary([paper({ trashedAt: 1 })]);
    await says("Your documents will be here");
    expect(page()).toContain("One project is in the trash.");
    await press("Show the trash");
    await vi.waitFor(() => expect(page()).toContain("main.tex"));
  });

  it("is not claimed when the projects could not be listed", async () => {
    h.listError = "access denied";
    showLibrary();
    await vi.waitFor(() => expect(page()).toContain("access denied"));
    expect(screen.queryByText("Your documents will be here")).toBeNull();
  });
});

describe("a view of the library with nothing in it", () => {
  it("names the search that found nothing, and clears it", async () => {
    showLibrary([paper()]);
    await screen.findByText("Paper");
    search("quantum");
    await says('No results for "quantum"');
    // The search field has one of the same name.
    fireEvent.click(screen.getAllByRole("button", { name: "Clear search" }).at(-1)!);
    await screen.findByText("Paper");
  });

  it("looks in the other projects for what is not in this space", async () => {
    showLibrary([paper(), paper({ rootPath: "/projects/exam", name: "Exam", space: "s1" })]);
    await press(/^Teaching/);
    await screen.findByText("Exam");
    search("paper");
    await says('No results for "paper"');
    expect(page()).toContain('Only the projects in "Teaching" were searched.');
    await press("Search all projects");
    await screen.findByText("Paper");
  });

  it("says how to fill an empty space", async () => {
    showLibrary([paper()]);
    await press(/^Teaching/);
    await says('No projects in "Teaching"');
    expect(page()).toContain("Move to space");
    await press("Show all projects");
    await screen.findByText("Paper");
  });

  it.each([
    [/^Archived projects/, "No archived projects"],
    [/^Trashed projects/, "Trash is empty"],
  ])("explains %s", async (row, title) => {
    showLibrary([paper()]);
    await press(row);
    await says(title);
  });

  it("points to the archive when everything is in it", async () => {
    showLibrary([paper({ archived: true })]);
    await says("All your projects are archived");
    await press("Show archived projects");
    await screen.findByText("Paper");
  });
});
