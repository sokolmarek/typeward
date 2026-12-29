import { beforeEach, describe, expect, it, vi } from "vitest";
import { tr } from "~/i18n";
import type { Snippet } from "~/ipc";

const disk = vi.hoisted(() => ({
  snippets: [] as Snippet[],
  readable: true,
  picked: "" as string | null,
  file: "",
  written: "",
  exported: "",
  android: false,
}));
vi.mock("~/lib/platform", async (original) => ({
  ...(await original<typeof import("~/lib/platform")>()),
  isTauriAndroid: () => disk.android,
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: async () => disk.picked,
  save: async () => disk.picked,
}));
vi.mock("@tauri-apps/plugin-fs", () => ({
  writeFile: async (_path: string, bytes: Uint8Array) => {
    disk.written = new TextDecoder().decode(bytes);
  },
}));
vi.mock("~/integrations/cloud/init", () => ({ notifyLocalPathsChanged: () => {} }));
vi.mock("~/ipc", async () => {
  const { ipcMock } = await import("~/test/ipc-mock");
  return ipcMock({
    saveSettings: async () => undefined,
    snippetsLoad: async () => {
      if (!disk.readable) throw "snippets.json has errors, and no copy could be made: denied";
      return { snippets: disk.snippets, problems: [] };
    },
    snippetsSave: async (snippets) => (disk.snippets = snippets),
    snippetsReadFile: async () => ({ snippets: JSON.parse(disk.file).snippets, problems: [] }),
    exportText: async (text) => {
      disk.exported = text;
      return true;
    },
  });
});

import { installSnippetCommands } from "~/commands/snippet-commands";
import { getCommand } from "~/commands/registry";
import { pendingToasts } from "~/lib/toast";
import { openFile, resetTabs } from "~/stores/editor-store";
import {
  changeSnippets,
  exportSnippets,
  importSnippets,
  loadSnippets,
  snippetProblems,
  snippetsFor,
  userSnippets,
} from "./snippet-store";

const snippet = (id: string, more: Partial<Snippet> = {}): Snippet => ({
  id, name: id.toUpperCase(), trigger: "", body: "x", format: "any", ...more,
});

beforeEach(async () => {
  Object.assign(disk, {
    snippets: [], readable: true, picked: "/x.json", file: "", written: "", android: false,
  });
  await loadSnippets();
});

describe("changing snippets", () => {
  it("applies changes made at the same time one after the other", async () => {
    await Promise.all([
      changeSnippets((all) => [...all, snippet("a")]),
      changeSnippets((all) => [...all, snippet("b")]),
    ]);
    expect(disk.snippets.map((s) => s.id)).toEqual(["a", "b"]);
    expect(userSnippets()).toEqual(disk.snippets);
  });

  it("never writes over a file that could not be read", async () => {
    disk.snippets = [snippet("a")];
    disk.readable = false;
    await loadSnippets();
    expect(snippetProblems()).toHaveLength(1);
    await expect(changeSnippets(() => [])).rejects.toThrow("no copy could be made");
    expect(disk.snippets).toHaveLength(1);
    disk.readable = true;
    await changeSnippets((all) => [...all, snippet("b")]);
    expect(disk.snippets.map((s) => s.id)).toEqual(["a", "b"]);
  });
});

describe("a file with snippets", () => {
  it("is exported without ids, and adds only what is new when it is imported", async () => {
    await changeSnippets(() => [snippet("a", { body: "${1:x}\n" }), snippet("b")]);
    await exportSnippets();
    expect(JSON.parse(disk.written).snippets[0]).toEqual({
      name: "A", trigger: "", body: "${1:x}\n", format: "any",
    });
    disk.file = disk.written;
    await changeSnippets((all) => all.slice(0, 1));
    await importSnippets();
    expect(pendingToasts().at(-1)).toMatchObject({
      title: "Imported 1 snippet",
      description: "1 was there already.",
    });
    expect(disk.snippets.map((s) => s.name)).toEqual(["A", "B"]);
    expect(new Set(disk.snippets.map((s) => s.id)).size).toBe(2);
    expect(disk.snippets[1].id).toMatch(/^[a-z\d-]{36}$/);
  });

  it("is saved by the backend on Android, where a picked place is no path", async () => {
    disk.android = true;
    await changeSnippets(() => [snippet("a")]);
    await exportSnippets();
    expect(disk.written).toBe("");
    expect(JSON.parse(disk.exported).snippets).toHaveLength(1);
  });

  it("changes nothing when no file is picked", async () => {
    disk.picked = null;
    await importSnippets();
    await exportSnippets();
    expect(disk.written).toBe("");
  });
});

it("hides a built-in snippet behind one of the user's with its trigger", async () => {
  const triggers = () => snippetsFor("latex").filter((s) => s.trigger === "thm");
  expect(triggers().map((s) => s.name)).toEqual(["Theorem"]);
  await changeSnippets(() => [snippet("a", { trigger: "thm", format: "latex" })]);
  expect(triggers().map((s) => s.name)).toEqual(["A"]);
  expect(snippetsFor("typst").some((s) => s.name === "A")).toBe(false);
});

it("has a command for every snippet, as long as it exists", async () => {
  installSnippetCommands();
  expect(getCommand("snippet.latex-figure")?.group).toBe("Snippets");
  await changeSnippets(() => [snippet("a", { name: "Mine", format: "typst" })]);
  expect(tr(getCommand("snippet.a")!.title)).toBe("Mine");
  resetTabs();
  openFile({ path: "/A/a.tex", relPath: "a.tex", content: "", dirty: false });
  expect(getCommand("snippet.a")?.when?.()).toBe(false);
  await changeSnippets(() => []);
  expect(getCommand("snippet.a")).toBeUndefined();
});
