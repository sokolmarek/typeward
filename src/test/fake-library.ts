import type { Project } from "~/adapters/types";
import type { IpcOverrides } from "~/test/ipc-mock";

/**
 * The projects folder and its compilers, for tests that make, open and compile
 * a project through the real stores. Pass `fakeLibraryIpc` to `ipcMock`.
 */
export const fakeLibrary = {
  root: "/projects",
  projects: [] as Project[],
  /** Root folder of each compile, in order. */
  compiled: [] as string[],
  diskFull: false,
  folderOf: (name: string): string => `/projects/${name.replace(/ /g, "-")}`,
  reset(): void {
    this.projects = [];
    this.compiled = [];
    this.diskFull = false;
  },
};

const compile = async (p: Project) => {
  fakeLibrary.compiled.push(p.rootPath);
  return {
    ok: true,
    outputPath: `${p.rootPath}/main.pdf`,
    diagnostics: [],
    log: "",
    durationMs: 1,
  };
};

export const fakeLibraryIpc: IpcOverrides = {
  saveSettings: async () => undefined,
  gitAvailable: () => false,
  listProjects: async () => fakeLibrary.projects,
  templatesList: async () => [
    {
      id: "builtin:article",
      name: "Article",
      description: "",
      format: "latex",
      rootFile: "main.tex",
      tags: [],
      thumbnail: null,
      language: false,
      variables: [],
      files: [],
      source: "builtin",
    },
  ],
  templateInstantiate: async (id, parent, name) => {
    const rootPath = fakeLibrary.folderOf(name);
    if (fakeLibrary.diskFull) {
      throw "io error: There is not enough space on the disk. (os error 112)";
    }
    if (parent !== fakeLibrary.root) throw "destination is outside the configured projects root";
    if (fakeLibrary.projects.some((p) => p.rootPath === rootPath)) {
      throw `destination already exists: ${rootPath}`;
    }
    const format = id.startsWith("builtin:typst-") ? "typst" : "latex";
    const rootFile = format === "typst" ? "main.typ" : "main.tex";
    const made: Project = { rootPath, name, format, rootFile };
    fakeLibrary.projects = [...fakeLibrary.projects, made];
    return made;
  },
  openProject: async (root) => {
    const found = fakeLibrary.projects.find((p) => p.rootPath === root);
    if (!found) throw "project folder is missing";
    return found;
  },
  readProjectTextFile: async () => "the text",
  touchProjectOpened: async () => undefined as never,
  probeLastBuildOutput: async () => null,
  listOrphanSnapshots: async () => [],
  listReviewShards: async () => [],
  indexProject: async () => ({ labels: [], citations: [], truncated: false }),
  unindexProject: async () => undefined,
  clearSnapshot: async () => undefined,
  compileLatex: compile,
  compileTypst: compile,
};
