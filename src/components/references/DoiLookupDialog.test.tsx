import { EditorView } from "@codemirror/view";
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bootCoreCommands } from "~/commands/boot";
import { getCommand } from "~/commands/registry";
import { registerCitationProvider } from "~/integrations/references/registry";
import { pendingToasts } from "~/lib/toast";
import type { CitationProvider } from "~/integrations/types";
import { openFile, resetTabs, setProject } from "~/stores/editor-store";
import { setActiveEditorView } from "~/stores/editor-view-store";
import { DoiLookupDialog } from "./DoiLookupDialog";

const h = vi.hoisted(() => ({
  disk: new Map<string, string>(),
  answer: async (_url: string): Promise<string> => "",
}));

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
  httpRequest: async ({ url }: { url: string }) => ({
    status: 200,
    headers: {},
    body: await h.answer(url),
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
    h.answer = async () => "@article{Smith_2020, title={A paper}, year={2020}}";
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
    // Without biblatex that line is an unknown command.
    expect(screen.getByText("\\bibliography{.typeward/citations/library}")).toBeTruthy();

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

  it("does not take another paper with the same key for the one in the library", async () => {
    // Crossref makes its keys from the first author and the year.
    h.answer = async (url) =>
      `@article{Wang_2021, title={${url.slice(-1)}}, DOI={${url.replace("https://doi.org/", "")}}}`;
    await lookUp("10.1000/a");
    await screen.findByText("Wang_2021");
    await lookUp("10.1000/b");
    await screen.findByText("Wang_2021a");
    expect(h.disk.get(LIBRARY)).toMatch(/\{Wang_2021, title=\{a\}[\s\S]*\{Wang_2021a, title=\{b\}/);

    await lookUp("10.1000/B");
    await waitFor(() => expect(screen.getByRole("status").textContent).toContain("Already in"));
    expect(screen.getByText("Wang_2021a")).toBeTruthy();
    expect(h.disk.get(LIBRARY)!.match(/Wang/g)).toHaveLength(2);

    // A reference manager can have the key as well.
    h.disk.set(LIBRARY, "% Source: zotero\n\n@book{Li_2020, title={Z}, doi={10.1000/z}}\n");
    h.answer = async () => "@article{Li_2020, title={New}, DOI={10.1000/li}}";
    await lookUp("10.1000/li");
    await screen.findByText("Li_2020a");
  });

  it("finishes a lookup after it was closed, and leaves the next one alone", async () => {
    let answer: (bibtex: string) => void = () => undefined;
    h.answer = () => new Promise((resolve) => (answer = resolve));
    await lookUp("10.1000/a");
    await fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await command().run();
    const field = (await screen.findByLabelText("DOI or arXiv ID")) as HTMLInputElement;
    await fireEvent.input(field, { target: { value: "10.1000/b" } });

    answer("@article{Late_2020, title={A}, DOI={10.1000/a}}");
    await waitFor(() => expect(h.disk.get(LIBRARY)).toContain("Late_2020"));
    await waitFor(() => expect(pendingToasts().map((t) => t.title)).toContain("Added Late_2020"));
    expect(field.value).toBe("10.1000/b");
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("gives an arXiv paper a key that can be cited", async () => {
    // As DataCite answers for arXiv and Zenodo.
    h.answer = async () =>
      "@misc{https://doi.org/10.48550/arxiv.2403.04132,\n  doi = {10.48550/ARXIV.2403.04132},\n  author = {Mu\u0308ller-Lu\u0308denscheidt, Wei and Li, Tianle},\n  year = {2024}\n}";
    setProject({ rootPath: "/p", rootFile: "main.typ", format: "typst", name: "P" });
    const view = new EditorView({ doc: "", parent: document.body });
    openFile({ path: "/p/main.typ", relPath: "main.typ", content: "", dirty: false });
    setActiveEditorView(view);
    await lookUp("arXiv:2403.04132");
    await fireEvent.click(await screen.findByRole("button", { name: "Insert citation" }));
    expect(view.state.doc.toString()).toBe("@Muller_Ludenscheidt_2024");
    expect(h.disk.get(LIBRARY)).toContain("@misc{Muller_Ludenscheidt_2024,");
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
