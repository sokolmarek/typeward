import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Project } from "~/adapters/types";

vi.mock("@tauri-apps/plugin-fs", async () => (await import("~/test/memory-fs")).pluginFsMock);
vi.mock("~/integrations/cloud/webdav/ipc", async () => (await import("~/test/memory-dav")).davIpcMock);

/** The projects Rust would list, kept by a stand-in for its commands. */
const library = vi.hoisted(() => ({
  projects: [] as Project[],
  /** Why the next import fails, once. */
  failImport: null as string | null,
}));
vi.mock("~/ipc", async () => {
  const { ipcMock } = await import("~/test/ipc-mock");
  const { memoryFs } = await import("~/test/memory-fs");
  const add = (rootPath: string, name: string): Project => {
    memoryFs.put(`${rootPath}/.typeward/project.json`, "{}");
    const project: Project = { rootPath, name, rootFile: "main.tex", format: "latex" };
    library.projects.push(project);
    return project;
  };
  return ipcMock({
    listProjects: async () => [...library.projects],
    importProjectFolder: async (path, name) => {
      const failure = library.failImport;
      library.failImport = null;
      if (failure) throw failure;
      if (!memoryFs.has(`${path}/main.tex`)) throw new Error("no root file");
      return add(path, name ?? path.split("/").pop()!);
    },
    createProject: async ({ name, parent, language }) => {
      memoryFs.put(`${parent}/${name}/main.tex`, `starter in ${language ?? "English"}`);
      return add(`${parent}/${name}`, name);
    },
    setProjectIntegrations: async (rootPath, integrations) => {
      const project = library.projects.find((p) => p.rootPath === rootPath)!;
      return Object.assign(project, { integrations });
    },
  });
});

import { memoryDav } from "~/test/memory-dav";
import { memoryFs } from "~/test/memory-fs";

import { createCloudBackedProject } from "./create";

const account = {
  provider: "webdav" as const,
  accountId: "me@dav.example.com",
  baseUrl: "https://dav.example.com/files/me/",
  username: "me",
};

const create = (name = "My Thesis", remotePath = "Typeward/Thesis", language?: string) =>
  createCloudBackedProject({
    account,
    remoteRoot: { id: remotePath, name: remotePath.split("/").pop()! },
    name,
    format: "latex",
    language,
    projectsRoot: "/projects",
  });

beforeEach(() => {
  library.projects = [];
  library.failImport = null;
  memoryFs.reset();
  memoryDav.reset();
  memoryDav.put("Typeward/Thesis/main.tex", "text");
});

describe("createCloudBackedProject", () => {
  it("gives a project from the server the name that was typed", async () => {
    const { project, existing } = await create("My Thesis");

    expect(existing).toBe(false);
    expect(project.name).toBe("My Thesis");
    expect(project.integrations?.cloudOrigin?.remotePath).toBe("Typeward/Thesis");
    expect(memoryFs.text(`${project.rootPath}/main.tex`)).toBe("text");
  });

  it("returns the copy this device already has instead of making a second one", async () => {
    const first = await create();
    memoryFs.put(`${first.project.rootPath}/main.tex`, "edited here");
    const files = memoryFs.allPaths();

    const second = await create("Another name");

    expect(second).toEqual({ project: first.project, existing: true });
    expect(memoryFs.allPaths()).toEqual(files);
  });

  it("finds that copy in the trash, but prefers one that is in use", async () => {
    const { project } = await create();
    project.trashedAt = 1;
    expect((await create()).project.rootPath).toBe(project.rootPath);

    const inUse = { ...project, rootPath: "/projects/other", trashedAt: undefined };
    library.projects.push(inUse);
    expect((await create()).project.rootPath).toBe("/projects/other");
  });

  it("does not take another folder or another account for that copy", async () => {
    const { project } = await create();
    project.integrations!.cloudOrigin!.accountId = "me@elsewhere.example.com";
    expect((await create()).existing).toBe(false);
    expect((await create("Paper", "Typeward/Paper")).existing).toBe(false);
  });

  it("never puts the starter over a file from the server", async () => {
    memoryDav.put("Typeward/Thesis/main.tex", "200 pages");
    library.failImport = "The process cannot access the file. (os error 32)";

    await expect(create()).rejects.toThrow("os error 32");

    expect(library.projects).toEqual([]);
    expect(memoryDav.text("Typeward/Thesis/main.tex")).toBe("200 pages");
  });

  it("starts an empty folder in the language that was chosen", async () => {
    const { project } = await create("Paper", "Typeward/Paper", "cs");
    expect(memoryFs.text(`${project.rootPath}/main.tex`)).toBe("starter in cs");
  });

  it("adds a starter to a folder that has no document", async () => {
    memoryDav.delete("Typeward/Thesis/main.tex");
    memoryDav.put("Typeward/Thesis/refs.bib", "@book{a}");

    const { project } = await create();

    expect(memoryFs.text(`${project.rootPath}/main.tex`)).toContain("\\title{My Thesis}");
    expect(memoryFs.text(`${project.rootPath}/refs.bib`)).toBe("@book{a}");
  });

  it("leaves nothing behind when a download fails, and names the file", async () => {
    memoryDav.put("Typeward/Thesis/fig/plot.png", "png");
    memoryDav.before = (request) => {
      if (request.endsWith("plot.png")) throw "server returned 500: Internal Server Error";
    };

    await expect(create()).rejects.toThrow(/fig\/plot\.png.*server returned 500/);

    expect(memoryFs.allPaths()).toEqual([]);
    expect(library.projects).toEqual([]);
  });
});
