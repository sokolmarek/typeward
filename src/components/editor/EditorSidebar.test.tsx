import { cleanup, fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// The real sidebar, tree and dialogs over a disk in memory.
const h = vi.hoisted(() => ({
  asked: [] as string[],
  opened: [] as string[],
  toasts: [] as string[],
  git: false,
  /** What the file watcher does after a change. */
  refresh: () => {},
}));

vi.mock("@tauri-apps/plugin-fs", async () => (await import("~/test/memory-fs")).pluginFsMock);
vi.mock("@tauri-apps/plugin-dialog", () => ({
  ask: async (question: string) => {
    h.asked.push(question);
    return true;
  },
}));
vi.mock("~/integrations/cloud/init", () => ({ notifyLocalPathsChanged: () => {} }));
vi.mock("~/stores/watcher-store", async () => {
  const [fsVersion, setFsVersion] = (await import("solid-js")).createSignal(0);
  h.refresh = () => setFsVersion((n) => n + 1);
  return { fsVersion };
});
vi.mock("~/lib/toast", () => ({
  notifyError: (...parts: string[]) => h.toasts.push(parts.join(": ")),
  notifySuccess: (...parts: string[]) => h.toasts.push(parts.join(": ")),
}));
vi.mock("~/commands/actions", () => ({
  deletePathAndCloseTabs: async (p: { rootPath: string }, rel: string) => {
    const ipc = await import("~/ipc");
    await ipc.deleteProjectPath(p.rootPath, rel);
  },
}));
vi.mock("~/ipc", async () => {
  const { ipcMock } = await import("~/test/ipc-mock");
  const { memoryFs } = await import("~/test/memory-fs");
  return ipcMock({
    saveSettings: async () => {},
    gitAvailable: () => h.git,
    isDesktop: () => true,
    writeProjectTextFile: async (root, rel, content) => memoryFs.put(`${root}/${rel}`, content),
    readProjectTextFile: async (root, rel) => memoryFs.text(`${root}/${rel}`)!,
    renameProjectFile: async (root, from, to) =>
      memoryFs.rename(`${root}/${from}`, `${root}/${to}`),
    moveProjectPath: async (root, rel, dir) => {
      const to = [dir, rel.split("/").pop()].filter(Boolean).join("/");
      if (memoryFs.has(`${root}/${to}`)) throw `destination already exists: ${to}`;
      await memoryFs.rename(`${root}/${rel}`, `${root}/${to}`);
      return to;
    },
    duplicateProjectFile: async (root, rel) => {
      const copy = rel.replace(/(\.\w+)$/, " copy$1");
      memoryFs.put(`${root}/${copy}`, Uint8Array.from(memoryFs.bytes(`${root}/${rel}`)!));
      return copy;
    },
    setProjectRootFile: async (rootPath, rootFile) =>
      ({ rootPath, rootFile, format: "latex", name: "Thesis" }) as never,
    deleteProjectPath: (root, rel) => memoryFs.remove(`${root}/${rel}`, { recursive: true }),
  });
});

import { EditorSidebar, type LeftTab } from "~/components/editor/EditorSidebar";
import { resetTabs, setProject } from "~/stores/editor-store";
import { setActiveEditorView } from "~/stores/editor-view-store";
import { resetProjectUi, setShowHiddenFiles } from "~/stores/ui-store";
import { memoryFs } from "~/test/memory-fs";

const ROOT = "/projects/thesis";

beforeAll(() => {
  // jsdom has none, and the sidebar measures its tab strip with one.
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
});

beforeEach(() => {
  h.asked = [];
  h.opened = [];
  h.toasts = [];
  h.git = false;
  setShowHiddenFiles(false);
  resetProjectUi();
  resetTabs();
  memoryFs.reset();
  for (const file of [
    "main.tex",
    "main.aux",
    "refs.bib",
    "plot.png",
    "parts/intro.tex",
    "parts/method.tex",
    "figures/a.png",
    ".typeward/project.json",
    ".git/config",
  ]) {
    memoryFs.put(`${ROOT}/${file}`, file);
  }
  setProject({ rootPath: ROOT, rootFile: "main.tex", format: "latex", name: "Thesis" });
});

function sidebar() {
  render(() => (
    <EditorSidebar
      tab="files"
      setTab={() => {}}
      outlineCollapsed
      setOutlineCollapsed={() => {}}
      onSelectFile={async (rel) => {
        h.opened.push(rel);
        return true;
      }}
    />
  ));
}
const row = (name: string) => screen.findByRole("treeitem", { name });
const names = () => screen.getAllByRole("treeitem").map((r) => r.textContent!.trim());
const selected = () =>
  screen
    .getAllByRole("treeitem")
    .filter((r) => r.getAttribute("aria-selected") === "true")
    .map((r) => r.textContent!.trim());
const press = (key: string, init: KeyboardEventInit = {}) =>
  fireEvent.keyDown(document.activeElement!, { key, ...init });
const refresh = () => h.refresh();
const files = () => memoryFs.list(ROOT).filter((f) => !f.startsWith(".git"));

it("shows source control after a repository was made outside the app", async () => {
  h.git = true;
  await memoryFs.remove(`${ROOT}/.git`, { recursive: true });
  setProject({ rootPath: ROOT, rootFile: "main.tex", format: "latex", name: "Thesis" });
  sidebar();
  await row("main.tex");
  await waitFor(() => expect(document.querySelector("#sidebar-tab-scm")).toBeNull());
  // Going to the settings and back takes the sidebar down and builds it again.
  cleanup();
  memoryFs.put(`${ROOT}/.git/config`, "");
  sidebar();
  await waitFor(() => expect(document.querySelector("#sidebar-tab-scm")).not.toBeNull());
});

describe("hidden files", () => {
  it("stay out of the tree until the setting is on", async () => {
    sidebar();
    await row("main.tex");
    expect(names()).toEqual(["figures", "parts", "main.tex", "plot.png", "refs.bib"]);
    setShowHiddenFiles(true);
    await row(".typeward");
    expect(names()).toEqual([
      ".git",
      ".typeward",
      "figures",
      "parts",
      "main.aux",
      "main.tex",
      "plot.png",
      "refs.bib",
    ]);
  });

  it("can be read but not changed inside Typeward's own folder", async () => {
    setShowHiddenFiles(true);
    sidebar();
    (await row(".typeward")).focus();
    press("Delete");
    press("F2");
    expect(h.asked).toEqual([]);
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.contextMenu(await row(".typeward"));
    const menu = await screen.findByRole("menu");
    expect(within(menu).getAllByRole("menuitem").map((i) => i.textContent)).toEqual([
      "Copy relative path",
    ]);
  });
});

// A long press on a touch screen sends no mousedown first, so the open menu is
// not closed before the next one is asked for.
it("moves an open menu to the file that was asked for last", async () => {
  sidebar();
  fireEvent.contextMenu(await row("main.tex"), { button: 2, clientX: 10, clientY: 20 });
  fireEvent.contextMenu(await row("refs.bib"), { button: 2, clientX: 30, clientY: 60 });
  const menu = await screen.findByRole("menu");
  expect([menu.style.left, menu.style.top]).toEqual(["30px", "60px"]);
  fireEvent.click(within(menu).getByRole("menuitem", { name: /^Delete/ }));
  await waitFor(() => expect(files()).not.toContain("refs.bib"));
  expect(files()).toContain("main.tex");
});

describe("the tree and the keyboard", () => {
  it("tells assistive technology where each entry is", async () => {
    sidebar();
    fireEvent.click(await row("parts"));
    const intro = await row("intro.tex");
    expect(screen.getByRole("tree").getAttribute("aria-multiselectable")).toBe("true");
    expect(
      ["aria-level", "aria-posinset", "aria-setsize", "aria-selected"].map((a) =>
        intro.getAttribute(a),
      ),
    ).toEqual(["2", "1", "2", "false"]);
    expect((await row("parts")).getAttribute("aria-posinset")).toBe("2");
  });

  it("moves with the arrows and with the first letters of a name", async () => {
    sidebar();
    (await row("parts")).focus();
    press("ArrowRight");
    await row("intro.tex");
    press("ArrowRight");
    expect(document.activeElement).toBe(await row("intro.tex"));
    press("ArrowLeft");
    expect(document.activeElement).toBe(await row("parts"));
    press("r");
    expect(document.activeElement).toBe(await row("refs.bib"));
    press("End");
    press("ArrowDown");
    expect(document.activeElement).toBe(await row("refs.bib"));
    press("Home");
    expect(document.activeElement).toBe(await row("figures"));
    // One stop for Tab, the row that has the focus.
    expect(screen.getAllByRole("treeitem").filter((r) => r.tabIndex === 0)).toEqual([
      await row("figures"),
    ]);
  });

  it("renames the focused file with F2, and the focus follows it", async () => {
    sidebar();
    (await row("refs.bib")).focus();
    press("F2");
    const input = await screen.findByRole("textbox");
    fireEvent.input(input, { target: { value: "books.bib" } });
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(files()).toContain("books.bib");
    (await row("refs.bib")).focus();
    refresh();
    await waitFor(async () => expect(document.activeElement).toBe(await row("books.bib")));
  });

  it("goes to the neighbour of a deleted file, not back to one renamed before", async () => {
    sidebar();
    (await row("main.tex")).focus();
    press("F2");
    fireEvent.input(await screen.findByRole("textbox"), { target: { value: "a.tex" } });
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(async () => expect(document.activeElement).toBe(await row("main.tex")));
    refresh();
    await waitFor(async () => expect(document.activeElement).toBe(await row("a.tex")));
    press("End");
    press("Delete");
    await waitFor(() => expect(files()).not.toContain("refs.bib"));
    refresh();
    await waitFor(async () => expect(document.activeElement).toBe(await row("plot.png")));
  });

  it("deletes the focused file after asking, and moves on to the next one", async () => {
    sidebar();
    (await row("main.tex")).focus();
    press("Delete");
    await waitFor(() => expect(files()).not.toContain("main.tex"));
    expect(h.asked).toHaveLength(1);
    expect(h.asked[0]).toContain(`"main.tex"`);
    refresh();
    await waitFor(async () => expect(document.activeElement).toBe(await row("plot.png")));
  });
});

it("keeps folders open while another tab of the sidebar is shown", async () => {
  const [tab, setTab] = createSignal<LeftTab>("files");
  render(() => (
    <EditorSidebar
      tab={tab()}
      setTab={setTab}
      outlineCollapsed
      setOutlineCollapsed={() => {}}
      onSelectFile={async () => true}
    />
  ));
  fireEvent.click(await row("parts"));
  await row("intro.tex");
  setTab("todo");
  expect(screen.queryByRole("tree")).toBeNull();
  setTab("files");
  await row("intro.tex");
  fireEvent.click(await row("parts"));
  setTab("todo");
  setTab("files");
  await row("parts");
  expect(screen.queryByRole("treeitem", { name: "intro.tex" })).toBeNull();
});

it("leaves the room of the outline to the matches of a search", async () => {
  const [tab, setTab] = createSignal<LeftTab>("files");
  render(() => (
    <EditorSidebar
      tab={tab()}
      setTab={setTab}
      outlineCollapsed={false}
      setOutlineCollapsed={() => {}}
      onSelectFile={async () => true}
    />
  ));
  const outline = () => screen.queryByRole("button", { name: /^Outline/ });
  expect(outline()).not.toBeNull();
  setTab("search");
  expect(outline()).toBeNull();
  setTab("files");
  expect(outline()).not.toBeNull();
});

describe("several files at once", () => {
  it("are picked with Ctrl and Shift, without opening them", async () => {
    sidebar();
    fireEvent.click(await row("main.tex"));
    fireEvent.click(await row("refs.bib"), { ctrlKey: true });
    expect(selected()).toEqual(["main.tex", "refs.bib"]);
    fireEvent.click(await row("parts"), { ctrlKey: true });
    fireEvent.click(await row("plot.png"), { shiftKey: true });
    expect(selected()).toEqual(["parts", "main.tex", "plot.png"]);
    expect(h.opened).toEqual(["main.tex"]);
    // In a narrow window the sidebar is a drawer, which closes on Escape.
    const closeDrawer = vi.fn();
    document.addEventListener("keydown", closeDrawer);
    press("Escape");
    document.removeEventListener("keydown", closeDrawer);
    expect(closeDrawer).not.toHaveBeenCalled();
    expect(selected()).toEqual(["plot.png"]);
    press("ArrowUp", { shiftKey: true });
    expect(selected()).toEqual(["main.tex", "plot.png"]);
  });

  it("are deleted together, a folder with what is in it once", async () => {
    sidebar();
    fireEvent.click(await row("parts"));
    fireEvent.click(await row("intro.tex"), { ctrlKey: true });
    fireEvent.click(await row("plot.png"), { ctrlKey: true });
    expect(selected()).toEqual(["parts", "intro.tex", "plot.png"]);
    press("Delete");
    await waitFor(() =>
      expect(files()).toEqual(["figures/a.png", "main.aux", "main.tex", "refs.bib"]),
    );
    expect(h.asked).toHaveLength(1);
    expect(h.asked[0]).toContain("2 items");
    expect(h.toasts).toEqual([]);
  });

  it("are moved together, and a name that is taken is reported", async () => {
    memoryFs.put(`${ROOT}/figures/plot.png`, "other");
    sidebar();
    fireEvent.click(await row("main.tex"));
    fireEvent.click(await row("refs.bib"), { shiftKey: true });
    fireEvent.contextMenu(await row("plot.png"));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Move 3 items to…" }));
    const dialog = await screen.findByRole("dialog");
    // The root holds all of them already.
    await within(dialog).findByRole("button", { name: "parts" });
    expect(within(dialog).queryByRole("button", { name: "Project root" })).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "figures" }));
    await waitFor(() => expect(h.toasts).toHaveLength(1));
    expect(h.toasts[0]).toContain("plot.png");
    expect(memoryFs.text(`${ROOT}/figures/plot.png`)).toBe("other");
    expect(files()).toEqual([
      "figures/a.png",
      "figures/main.tex",
      "figures/plot.png",
      "figures/refs.bib",
      "main.aux",
      "parts/intro.tex",
      "parts/method.tex",
      "plot.png",
    ]);
  });

  it("does not touch picked rows that a closed folder hides", async () => {
    sidebar();
    fireEvent.click(await row("parts"));
    fireEvent.click(await row("intro.tex"));
    fireEvent.click(await row("main.tex"), { ctrlKey: true });
    fireEvent.click(await row("parts"));
    (await row("main.tex")).focus();
    press("Delete");
    await waitFor(() => expect(files()).not.toContain("main.tex"));
    expect(files()).toContain("parts/intro.tex");
  });
});

describe("after creating or duplicating a file", () => {
  it("puts the cursor in the editor of a new file", async () => {
    const editor = document.createElement("textarea");
    document.body.append(editor);
    setActiveEditorView(editor as never);
    sidebar();
    const button = screen.getByRole("button", { name: "New file" });
    button.focus();
    fireEvent.click(button);
    fireEvent.input(await screen.findByRole("textbox", { name: "New file" }), {
      target: { value: "new.tex" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    await waitFor(() => expect(h.opened).toEqual(["new.tex"]));
    await waitFor(() => expect(document.activeElement).toBe(editor));
    editor.remove();
  });

  it("opens the copy of a source, but not the copy of a figure", async () => {
    sidebar();
    for (const name of ["main.tex", "plot.png"]) {
      fireEvent.contextMenu(await row(name));
      fireEvent.click(await screen.findByRole("menuitem", { name: "Duplicate" }));
      await waitFor(() => expect(files()).toContain(name.replace(".", " copy.")));
    }
    await waitFor(() => expect(h.toasts).toEqual([`Duplicated as "plot copy.png"`]));
    expect(h.opened).toEqual(["main copy.tex"]);
  });
});
