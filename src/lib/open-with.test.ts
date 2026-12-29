import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Project } from "~/adapters/types";

const h = vi.hoisted(() => ({
  pending: null as string | null,
  library: [] as Project[],
  answer: true,
  questions: [] as string[],
  notices: [] as string[],
  imported: [] as string[],
  visited: [] as string[],
}));

vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
vi.mock("@tauri-apps/plugin-dialog", () => ({
  ask: async (question: string) => {
    h.questions.push(question);
    return h.answer;
  },
}));
vi.mock("~/commands/palette-store", () => ({ navigateTo: (to: string) => h.visited.push(to) }));
vi.mock("~/integrations/cloud/init", () => ({ notifyLocalPathsChanged: () => {} }));
vi.mock("~/lib/toast", () => ({
  notifyInfo: (title: string) => h.notices.push(title),
  notifyError: (title: string) => h.notices.push(title),
}));
vi.mock("~/stores/projects-store", () => ({
  projects: () => h.library,
  refresh: async () => {},
}));
vi.mock("~/ipc", async () => {
  const { ipcMock } = await import("~/test/ipc-mock");
  return ipcMock({
    takePendingOpen: async () => h.pending,
    importFileAsProject: async (path) => {
      h.imported.push(path);
      return { rootPath: "/projects/thesis", rootFile: "thesis.tex" } as Project;
    },
    importFilesIntoProject: async (root, _dir, [path]) => {
      h.imported.push(`${root} <- ${path}`);
      return ["refs-2.bib"];
    },
  });
});

import { installOpenWith } from "~/lib/open-with";
import { setProject } from "~/stores/editor-store";

const thesis = { rootPath: "/projects/thesis", rootFile: "main.tex", name: "Thesis" } as Project;
const onAndroid = () =>
  vi.spyOn(globalThis.navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (Linux; Android 15)");

async function openWith(path: string): Promise<void> {
  h.pending = path;
  const stop = installOpenWith();
  await vi.waitFor(() =>
    expect(h.questions.length + h.notices.length + h.visited.length).toBeGreaterThan(0),
  );
  await new Promise((done) => setTimeout(done));
  stop();
}

beforeEach(() => {
  Object.assign(h, { library: [], answer: true });
  for (const list of [h.questions, h.notices, h.imported, h.visited]) list.length = 0;
  setProject(null);
});
afterEach(() => vi.restoreAllMocks());

describe("a file opened from outside the app", () => {
  it("opens in the project that contains it", async () => {
    onAndroid();
    h.library = [thesis];
    await openWith("/projects/thesis/chapters/one.tex");
    expect(h.visited).toEqual(["/editor?path=%2Fprojects%2Fthesis"]);
    expect(h.questions).toEqual([]);
  });

  it("is never imported on a computer", async () => {
    await openWith("/home/me/thesis.tex");
    expect(h.notices).toEqual(["Open its folder as a project first"]);
    expect(h.imported).toEqual([]);
  });

  it("becomes a project on a tablet, but only when the user agrees", async () => {
    onAndroid();
    h.answer = false;
    await openWith("/cache/incoming/1/thesis.tex");
    expect(h.imported).toEqual([]);
    expect(h.visited).toEqual([]);

    h.answer = true;
    await openWith("/cache/incoming/1/thesis.tex");
    expect(h.imported).toEqual(["/cache/incoming/1/thesis.tex"]);
    expect(h.visited).toEqual(["/editor?path=%2Fprojects%2Fthesis"]);
  });

  it("goes into the open project when it is a bibliography", async () => {
    onAndroid();
    await openWith("/cache/incoming/1/refs.bib");
    expect(h.notices).toEqual(["Open the project it belongs to first"]);
    expect(h.imported).toEqual([]);

    setProject(thesis);
    await openWith("/cache/incoming/1/refs.bib");
    expect(h.questions).toEqual(['Add a copy of refs.bib to the project "Thesis"?']);
    expect(h.imported).toEqual(["/projects/thesis <- /cache/incoming/1/refs.bib"]);
  });
});
