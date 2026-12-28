import { history, undo } from "@codemirror/commands";
import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Project } from "~/adapters/types";
import type { SearchedFile, SearchEvent, SearchQuery } from "~/ipc";
import type { ToastRequest } from "~/lib/toast";

// The real panel, stores, replacing and toasts over a disk in memory. The
// search itself is Rust, so a plain stand-in for it runs over that disk.
const h = vi.hoisted(() => ({
  send: (_: { payload: unknown }) => {},
  searches: [] as { id: string; stopped: boolean }[],
  /** Set to answer a search by hand. */
  answer: null as null | ((id: string) => void),
  fail: null as string | null,
  more: { moreMatches: false, moreFiles: false, unread: [] as string[] },
  refresh: () => {},
  cloud: [] as string[],
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: async (_: string, handler: typeof h.send) => {
    h.send = handler;
    return () => {};
  },
}));
vi.mock("~/integrations/cloud/init", () => ({
  notifyLocalSave: () => {},
  notifyLocalPathsChanged: (_: string, change: { changed: string[] }) =>
    h.cloud.push(...change.changed),
}));
vi.mock("~/adapters/latex/LatexAdapter", () => ({ LatexAdapter: { commands: [] } }));
vi.mock("~/adapters/typst/TypstAdapter", () => ({ TypstAdapter: { commands: [] } }));
vi.mock("~/stores/watcher-store", async () => {
  const [fsVersion, setFsVersion] = (await import("solid-js")).createSignal(0);
  h.refresh = () => setFsVersion((n) => n + 1);
  return { fsVersion, startWatching: async () => {}, stopWatching: async () => {} };
});
vi.mock("~/ipc", async () => {
  const { ipcMock } = await import("~/test/ipc-mock");
  const { fakeDisk } = await import("~/test/fake-disk");
  const { sha256Hex } = await import("~/lib/hash");
  return ipcMock({
    ...fakeDisk.ipc,
    saveSettings: async () => {},
    searchStop: async (id) => {
      const search = h.searches.find((s) => s.id === id);
      if (search) search.stopped = true;
    },
    searchProject: async (id, _root, query, open) => {
      h.searches.push({ id, stopped: false });
      if (h.fail) throw h.fail;
      if (h.answer) return h.answer(id);
      const texts = new Map(fakeDisk.files);
      for (const f of open) texts.set(f.relPath, f.text);
      for (const [relPath, text] of [...texts].sort(([a], [b]) => (a < b ? -1 : 1))) {
        const matches = matchesIn(text, query);
        if (matches.length === 0) continue;
        const files = [{ relPath, hash: await sha256Hex(text), matches }];
        h.send({ payload: { searchId: id, files, done: null } satisfies SearchEvent });
      }
      h.send({ payload: { searchId: id, files: [], done: h.more } satisfies SearchEvent });
    },
  });
});

function matchesIn(text: string, q: SearchQuery): SearchedFile["matches"] {
  const source = q.regex ? q.text : q.text.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
  return [...text.matchAll(new RegExp(source, q.matchCase ? "g" : "gi"))].map((m) => ({
    from: m.index,
    to: m.index + m[0].length,
    line: text.slice(0, m.index).split("\n").length,
    before: text.slice(0, m.index).split("\n").pop()!,
    found: m[0],
    after: text.slice(m.index + m[0].length).split("\n")[0],
    ...(q.replacement !== null && { replacement: q.replacement.replace("$1", m[1] ?? "") }),
  }));
}

import { SearchPanel } from "./SearchPanel";
import { keptState } from "~/lib/editing/kept-states";
import { flushAutosave, setupAutosave } from "~/lib/autosave";
import { sha256Hex } from "~/lib/hash";
import { openProjectFile } from "~/lib/open-project";
import { pendingToasts } from "~/lib/toast";
import {
  activeFile,
  clearGotoSource,
  gotoSourceIntent,
  openFiles,
  resetTabs,
  setProject,
  updateFileContentByPath,
} from "~/stores/editor-store";
import { openProjectSearch, resetSearch } from "~/stores/search-store";
import { fakeDisk } from "~/test/fake-disk";

const A: Project = { rootPath: "/A", rootFile: "main.tex", format: "latex", name: "A" };
const FILES = {
  "chapters/one.tex": "The colour of a bee.\nColour again.",
  "main.tex": "A colour.",
  "notes.md": "Nothing here.",
};

setupAutosave();

let toastsBefore = 0;
beforeEach(async () => {
  resetSearch();
  // A closed tab would still be saved, into the files of the next test.
  await flushAutosave();
  resetTabs();
  clearGotoSource();
  fakeDisk.reset(FILES);
  setProject(A);
  toastsBefore = pendingToasts().at(-1)?.id ?? 0;
  Object.assign(h, { searches: [], answer: null, fail: null, cloud: [] });
  h.more = { moreMatches: false, moreFiles: false, unread: [] };
});

const panel = () => render(() => <SearchPanel onSelectFile={openProjectFile} />);
const field = () => screen.getByRole("textbox", { name: "Search the project" });
const type = (label: string, value: string) =>
  fireEvent.input(screen.getByRole("textbox", { name: label }), { target: { value } });
const press = (name: string | RegExp, i = 0) =>
  fireEvent.click(screen.getAllByRole("button", { name })[i]);
const status = () => screen.getByRole("status").textContent;
const until = (check: () => void) => waitFor(check, { timeout: 3_000, interval: 5 });
/** File rows and match rows, as they read. */
const rows = () =>
  [...document.querySelectorAll("[data-row]")].map((r) => r.textContent!.replace(/\s+/g, " "));
const search = async (text: string, expected: string) => {
  type("Search the project", text);
  await until(() => expect(status()).toBe(expected));
};
const toasts = () => pendingToasts().filter((t) => t.id > toastsBefore);
const lastToast = async (kind: ToastRequest["kind"]) => {
  await until(() => expect(toasts().at(-1)?.kind).toBe(kind));
  return toasts().at(-1)!;
};
const tab = (rel: string) => openFiles().find((f) => f.relPath === rel)!;
const replaceAll = async () => {
  press("Replace all…");
  const dialog = await screen.findByRole("dialog");
  fireEvent.click(within(dialog).getByRole("button", { name: "Replace all" }));
  return dialog;
};

describe("searching the project", () => {
  it("lists the matches by file, with the text around them", async () => {
    panel();
    await search("colour", "3 matches in 2 files");
    expect(rows()).toEqual([
      "one.texchapters, matches: 2",
      "Line 1The colour of a bee.",
      "Line 2Colour again.",
      "main.tex, matches: 1",
      "Line 1A colour.",
    ]);
  });

  it("shows results while the rest is still searched, and can be stopped", async () => {
    h.answer = () => {};
    panel();
    type("Search the project", "x");
    await until(() => expect(h.searches).toHaveLength(1));
    const [{ id }] = h.searches;
    const match = { from: 0, to: 1, line: 1, before: "", found: "x", after: "" };
    const files = [{ relPath: "main.tex", hash: "", matches: [match] }];
    h.send({ payload: { searchId: id, files, done: null } });
    expect(rows()).toHaveLength(2);
    expect(status()).toBe("1 match in 1 file, still searching…");

    press("Stop searching");
    expect(h.searches[0].stopped).toBe(true);
    h.send({ payload: { searchId: id, files: [{ ...files[0], relPath: "b.tex" }], done: null } });
    expect(rows()).toHaveLength(2);
    expect(status()).toBe("Stopped after 1 match in 1 file");
    // A change in the files does not start it again.
    vi.useFakeTimers();
    h.refresh();
    vi.advanceTimersByTime(5_000);
    vi.useRealTimers();
    expect(h.searches).toHaveLength(1);
    // Enter in the field does.
    fireEvent.keyDown(field(), { key: "Enter" });
    await until(() => expect(h.searches).toHaveLength(2));
    expect(status()).toContain("still searching…");
  });

  it("does not mix in the results of an earlier search", async () => {
    h.answer = () => {};
    panel();
    type("Search the project", "old");
    await until(() => expect(h.searches).toHaveLength(1));
    h.answer = null;
    await search("colour", "3 matches in 2 files");
    const late = { relPath: "old.tex", hash: "", matches: [] };
    h.send({ payload: { searchId: h.searches[0].id, files: [late], done: h.more } });
    expect(rows()[0]).toContain("one.tex");
  });

  it("finds unsaved text, and follows what is typed and what changes on disk", async () => {
    await openProjectFile("main.tex");
    updateFileContentByPath("/A/main.tex", "A color, not saved.");
    panel();
    await search("color,", "1 match in 1 file");
    updateFileContentByPath("/A/main.tex", "A color, and a color, not saved.");
    await until(() => expect(status()).toBe("2 matches in 1 file"));
    fakeDisk.files.set("notes.md", "color,");
    h.refresh();
    await until(() => expect(status()).toBe("3 matches in 2 files"));
  });

  it("opens the file at the match", async () => {
    panel();
    await search("again", "1 match in 1 file");
    press(/again/);
    await until(() => expect(activeFile()?.relPath).toBe("chapters/one.tex"));
    expect(gotoSourceIntent()).toMatchObject({
      relPath: "chapters/one.tex",
      range: { from: 28, to: 33 },
    });
  });

  it("explains a wrong expression next to the field", async () => {
    h.fail = "Not a valid regular expression: unclosed group";
    panel();
    type("Search the project", "(");
    expect(await screen.findByText(h.fail)).toBeTruthy();
    expect(field().getAttribute("aria-invalid")).toBe("true");
    expect(status()).toBe("");
  });

  it("says what was left out", async () => {
    h.more = { moreMatches: true, moreFiles: true, unread: ["old.tex"] };
    panel();
    await search("colour", "3 matches in 2 files");
    expect(screen.getByText(/Only the first 3 matches are listed/)).toBeTruthy();
    expect(screen.getByText(/too many files to search at once/)).toBeTruthy();
    expect(screen.getByText("1 file not searched")).toBeTruthy();
    expect(screen.getByText("old.tex")).toBeTruthy();
  });

  it("takes the selected text along, as text even when expressions are on", async () => {
    panel();
    openProjectSearch("a.b");
    expect(field()).toHaveProperty("value", "a.b");
    await until(() => expect(document.activeElement).toBe(field()));
    press("Regular expression");
    openProjectSearch("a.b");
    expect(field()).toHaveProperty("value", "a\\.b");
  });

  it("starts on the selected text at once, whatever the search before it did", async () => {
    const first = panel();
    await search("colour", "3 matches in 2 files");
    h.answer = () => {};
    type("Search the project", "bee");
    await until(() => expect(h.searches).toHaveLength(2));
    press("Stop searching");
    // Nothing of the new search was found, and the old matches are not its own.
    expect(rows()).toEqual([]);
    first.unmount();

    openProjectSearch("again");
    panel();
    await until(() => expect(h.searches).toHaveLength(3));
    expect(status()).toBe("Searching…");
    const match = { from: 28, to: 33, line: 2, before: "Colour ", found: "again", after: "." };
    const files = [{ relPath: "chapters/one.tex", hash: "", matches: [match] }];
    h.send({ payload: { searchId: h.searches[2].id, files, done: null } });
    expect(status()).toBe("1 match in 1 file, still searching…");
  });

  it("works with the keyboard alone", async () => {
    panel();
    await search("colour", "3 matches in 2 files");
    const key = (name: string) => fireEvent.keyDown(document.activeElement!, { key: name });
    const here = () => rows().indexOf(document.activeElement!.textContent!.replace(/\s+/g, " "));
    const stops = () =>
      [...document.querySelectorAll<HTMLElement>("[data-row]")].filter((r) => r.tabIndex === 0);
    field().focus();
    key("ArrowDown");
    await until(() => expect(here()).toBe(0));
    key("ArrowDown");
    key("ArrowDown");
    expect(here()).toBe(2);
    expect(stops()).toEqual([document.activeElement]);
    key("ArrowLeft");
    expect(here()).toBe(0);
    key("ArrowLeft");
    expect(document.activeElement!.getAttribute("aria-expanded")).toBe("false");
    expect(rows()).toHaveLength(3);
    key("End");
    expect(here()).toBe(2);
    key("Home");
    key("ArrowUp");
    expect(document.activeElement).toBe(field());
  });
});

describe("replacing in the project", () => {
  it("shows the old and the new text of every match", async () => {
    panel();
    await search("colour", "3 matches in 2 files");
    press("Show replace");
    type("Replace with", "color");
    expect(rows()[1]).toBe("Line 1The colour becomes color of a bee.");
    // The row is cut off in a narrow sidebar, and its tooltip is not.
    expect(screen.getByTitle(/of a bee/).title).toBe("The colour of a bee.\nThe color of a bee.");
    press("Regular expression");
    type("Search the project", "(col)our");
    type("Replace with", "$1or");
    await until(() => expect(rows()[2]).toBe("Line 2Colour becomes Color again."));
  });

  it("changes open files in the editor and the others on disk, and can take both back", async () => {
    await openProjectFile("main.tex");
    // Autosave follows the tab in front only.
    await openProjectFile("notes.md");
    panel();
    await search("colour", "3 matches in 2 files");
    press("Show replace");
    type("Replace with", "color");
    const dialog = await replaceAll();
    expect(dialog.textContent).toContain("Replace 3 matches in 2 files?");

    await until(() => expect(fakeDisk.files.get("chapters/one.tex")).toBe(
      "The color of a bee.\ncolor again.",
    ));
    await until(() => expect(tab("main.tex")).toMatchObject({ content: "A color.", dirty: false }));
    expect(fakeDisk.files.get("main.tex")).toBe("A color.");
    expect(h.cloud).toEqual(["chapters/one.tex"]);
    await until(() => expect(status()).toBe("No matches"));
    await until(() => expect(document.activeElement).toBe(field()));

    // Undo in the tab.
    let state = keptState("/A/main.tex", "A color.", [history()])!.state;
    undo({ state, dispatch: (tr) => void (state = tr.state) });
    expect(state.doc.toString()).toBe("A colour.");
    // The version history for the file without one.
    const toast = await lastToast("info");
    expect(toast.title).toBe("Replaced 3 matches in 2 files");
    expect(toast.actions![0].label).toBe("Restore 1 closed file");
    toast.actions![0].run();
    await until(() =>
      expect(fakeDisk.files.get("chapters/one.tex")).toBe(FILES["chapters/one.tex"]),
    );
    expect(toast.until!()).toBe(true);
  });

  it("does not restore a file over what was written to it since", async () => {
    panel();
    await search("colour", "3 matches in 2 files");
    press("Show replace");
    type("Replace with", "color");
    await replaceAll();
    const { actions } = await lastToast("info");
    fakeDisk.files.set("main.tex", "A color. More.");
    actions![0].run();
    expect((await lastToast("success")).title).toBe("Restored 1 file");
    expect(fakeDisk.files.get("main.tex")).toBe("A color. More.");
    expect(toasts().at(-2)!.description).toContain(`"main.tex": it has changed again`);
  });

  it("leaves a file alone that changed after the search", async () => {
    await openProjectFile("main.tex");
    panel();
    await search("colour", "3 matches in 2 files");
    press("Show replace");
    type("Replace with", "color");
    press("Replace all…");
    const dialog = await screen.findByRole("dialog");
    updateFileContentByPath("/A/main.tex", "My colour.");
    fakeDisk.files.set("chapters/one.tex", "One colour.");
    fireEvent.click(within(dialog).getByRole("button", { name: "Replace all" }));
    const toast = await lastToast("error");
    expect(toast.title).toBe("2 files were not changed");
    expect(tab("main.tex").content).toBe("My colour.");
    expect(fakeDisk.files.get("chapters/one.tex")).toBe("One colour.");
  });

  it("replaces one match in the editor, and goes on to the next one", async () => {
    panel();
    await search("colour", "3 matches in 2 files");
    press("Show replace");
    type("Replace with", "hue");
    press("Replace this match");
    await until(() =>
      expect(tab("chapters/one.tex")?.content).toBe("The hue of a bee.\nColour again."),
    );
    expect(fakeDisk.files.get("chapters/one.tex")).toBe(FILES["chapters/one.tex"]);
    await until(() => expect(document.activeElement!.textContent).toContain("again."));
    // At once, before the search has run again.
    press("Replace this match");
    await until(() => expect(tab("chapters/one.tex").content).toBe("The hue of a bee.\nhue again."));
    await until(() => expect(status()).toBe("1 match in 1 file"));
    expect(toasts()).toEqual([]);
  });

  it("waits until the list shows what the replacement in the field does", async () => {
    panel();
    press("Regular expression");
    await search("(col)our", "3 matches in 2 files");
    h.answer = () => {};
    press("Show replace");
    type("Replace with", "$1or");
    const all = () => screen.getByRole("button", { name: "Replace all…" });
    const one = () => screen.getAllByRole("button", { name: "Replace this match" })[0];
    // Without the groups filled in, "$1or" itself would be written.
    expect(all()).toHaveProperty("disabled", true);
    expect(one()).toHaveProperty("disabled", true);
    await until(() => expect(h.searches).toHaveLength(2));
    expect(all()).toHaveProperty("disabled", true);
    h.answer = null;
    type("Replace with", "$1ors");
    await until(() => expect(all()).toHaveProperty("disabled", false));
    expect(rows()[2]).toBe("Line 2Colour becomes Colors again.");
  });

  it("searches again for a new replacement after a search that was stopped", async () => {
    panel();
    press("Show replace");
    h.answer = () => {};
    press("Regular expression");
    type("Search the project", "(col)our");
    await until(() => expect(h.searches).toHaveLength(1));
    // Turning expressions on is a new search, not a quiet update of the list.
    expect(status()).toBe("Searching…");
    press("Stop searching");
    h.answer = null;
    type("Replace with", "$1or");
    await until(() => expect(status()).toBe("3 matches in 2 files"));
    expect(rows()[2]).toBe("Line 2Colour becomes Color again.");
    expect(screen.getByRole("button", { name: "Replace all…" })).toHaveProperty("disabled", false);
  });

  it("replaces in one file only", async () => {
    panel();
    await search("colour", "3 matches in 2 files");
    press("Show replace");
    type("Replace with", "");
    press("Replace all in one.tex");
    await until(() =>
      expect(fakeDisk.files.get("chapters/one.tex")).toBe("The  of a bee.\n again."),
    );
    expect(fakeDisk.files.get("main.tex")).toBe(FILES["main.tex"]);
    expect(await sha256Hex(fakeDisk.versions[0].text)).toBe(
      await sha256Hex(FILES["chapters/one.tex"]),
    );
  });
});
