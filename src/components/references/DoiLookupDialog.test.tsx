import { EditorView } from "@codemirror/view";
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bootCoreCommands } from "~/commands/boot";
import { getCommand } from "~/commands/registry";
import { registerCitationProvider } from "~/integrations/references/registry";
import type { CitationProvider } from "~/integrations/types";
import { openFile, resetTabs, setProject } from "~/stores/editor-store";
import { setActiveEditorView } from "~/stores/editor-view-store";
import { DoiLookupDialog } from "./DoiLookupDialog";

const h = vi.hoisted(() => ({ disk: new Map<string, string>() }));

vi.mock("~/ipc", async () =>
  (await import("~/test/ipc-mock")).ipcMock({
    loadSettings: async () => {
      throw new Error("no settings in tests");
    },
    saveSettings: async () => undefined,
    gitAvailable: () => false,
    readProjectTextFile: async (_root: string, rel: string) =>
      h.disk.get(rel) ?? Promise.reject("os error 2"),
    writeProjectTextFile: async (_root: string, rel: string, text: string) =>
      void h.disk.set(rel, text),
  }),
);
vi.mock("~/integrations/http", () => ({
  httpRequest: async () => ({
    status: 200,
    headers: {},
    body: "@article{Smith_2020, title={A paper}, year={2020}}",
  }),
}));

// jsdom has no layout, and scrolling to the cursor asks for some.
Range.prototype.getClientRects = () => [] as unknown as DOMRectList;

const LIBRARY = ".typeward/citations/library.bib";
const command = () => getCommand("references.addFromDoi")!;

async function lookUp(text: string) {
  await command().run();
  const field = await screen.findByLabelText("DOI or arXiv ID");
  await fireEvent.input(field, { target: { value: text } });
  await fireEvent.click(screen.getByRole("button", { name: "Add" }));
}

describe("adding a citation by DOI", () => {
  beforeEach(() => {
    h.disk.clear();
    resetTabs();
    bootCoreCommands();
    setProject({ rootPath: "/p", rootFile: "main.tex", format: "latex", name: "P" });
    render(() => <DoiLookupDialog />);
  });
  afterEach(cleanup);

  it("needs an open project and nothing else", async () => {
    const doc = "As shown in .\n";
    openFile({ path: "/p/main.tex", relPath: "main.tex", content: doc, dirty: false });
    const view = new EditorView({ doc, selection: { anchor: 12 }, parent: document.body });
    setActiveEditorView(view);
    expect(command().when!()).toBe(true);

    await lookUp("doi:10.1145/3290605.3300479");
    await screen.findByText("Smith_2020");
    expect(h.disk.get(LIBRARY)).toContain("@article{Smith_2020");
    expect(screen.getByText(`\\addbibresource{${LIBRARY}}`)).toBeTruthy();

    await fireEvent.click(screen.getByRole("button", { name: "Insert citation" }));
    expect(view.state.doc.toString()).toBe("As shown in \\cite{Smith_2020}.\n");
    expect(screen.queryByLabelText("DOI or arXiv ID")).toBeNull();
    // Typing goes on in the text, and the next lookup starts empty.
    await waitFor(() => expect(view.hasFocus).toBe(true));
    await command().run();
    const again = (await screen.findByLabelText("DOI or arXiv ID")) as HTMLInputElement;
    expect(again.value).toBe("");
    expect(screen.queryByText("Smith_2020")).toBeNull();
    await fireEvent.click(screen.getByRole("button", { name: "Close" }));

    setProject(null);
    expect(command().when!()).toBe(false);
  });

  it("says when a reference manager did not answer, and keeps its entries", async () => {
    h.disk.set(LIBRARY, "% Source: zotero\n\n@book{Kept_1999, title={Kept}}\n");
    const close = registerCitationProvider({
      id: "zotero",
      displayName: "Zotero",
      exportAllAsBibTex: async () => {
        throw new Error("Zotero is closed.");
      },
    } as unknown as CitationProvider);
    await lookUp("10.1145/3290605.3300479");
    expect(await screen.findByText("Zotero did not answer.")).toBeTruthy();
    expect(screen.getByText(/citation from the last refresh is kept/)).toBeTruthy();
    expect(h.disk.get(LIBRARY)).toMatch(/Kept_1999[\s\S]*Smith_2020/);
    close();
  });
});
