import { EditorView } from "@codemirror/view";
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Project } from "~/adapters/types";
import type { GrammarReport, SpellDictionary } from "~/ipc";

const PROJECT: Project = {
  rootPath: "/thesis",
  rootFile: "main.tex",
  format: "latex",
  name: "Thesis",
};

// A Czech thesis. Words can only be judged once a dictionary for one of its
// languages is there, and only "kapitolla" is wrong.
const backend = vi.hoisted(() => ({
  installed: new Set<string>(),
  chosen: [] as string[],
  offline: false,
  tablet: false,
}));

const dictionary = (id: string, name: string, license: string): SpellDictionary => ({
  id,
  name,
  license,
  source: "LibreOffice",
  size: 3_767_937,
  installed: backend.installed.has(id),
});

vi.mock("~/ipc", async () => {
  const { ipcMock } = await import("~/test/ipc-mock");
  return ipcMock({
    loadSettings: vi.fn(async () => Promise.reject(new Error("no IPC"))),
    saveSettings: vi.fn(async () => undefined),
    trustGet: vi.fn(async () => null),
    listProjectLatexmkrc: vi.fn(async () => []),
    grammarCheck: vi.fn(async (_root, text, file): Promise<GrammarReport> => {
      const languages = backend.chosen.length > 0 ? backend.chosen : ["cs"];
      const missing = languages.filter((tag) => !backend.installed.has(tag));
      const col = text.indexOf("kapitolla") + 1;
      return {
        diagnostics:
          missing.length > 0 || col === 0
            ? []
            : [
                {
                  severity: "warning",
                  message: '"kapitolla" is not in the Czech dictionary.',
                  file,
                  line: 1,
                  col,
                  endLine: 1,
                  endCol: col + 9,
                  source: "harper",
                  replacements: [],
                  kind: "Spelling",
                  word: "kapitolla",
                  contextHash: "1",
                },
              ],
        languages,
        missing,
        unclear: false,
        complete: true,
      };
    }),
    spellDictionaries: vi.fn(async () => [
      dictionary("cs", "Czech", "GPL"),
      dictionary("sk", "Slovak", "MPL 1.1"),
    ]),
    spellDownloadDictionary: vi.fn(async (id: string) => {
      if (backend.offline) throw "could not download the dictionary: no connection";
      backend.installed.add(id);
    }),
    spellSuggest: vi.fn(async () => ["kapitola", "kapitolka"]),
    setProjectLanguages: vi.fn(async (_root: string, languages: string[]) => {
      backend.chosen = languages;
      return { ...PROJECT, languages };
    }),
  });
});
vi.mock("~/lib/platform", async (original) => ({
  ...(await original<typeof import("~/lib/platform")>()),
  isMobilePlatform: () => backend.tablet,
}));
vi.mock("@tauri-apps/plugin-fs", () => ({ readDir: vi.fn(async () => []) }));

const ipc = await import("~/ipc");
const { harperLinter } = await import("~/lib/grammar/cm6");
const { pendingToasts } = await import("~/lib/toast");
const { openFile, resetTabs, setProject } = await import("~/stores/editor-store");
const { setActiveEditorView } = await import("~/stores/editor-view-store");
const { clearGrammarReports, grammarTotalCount } = await import("~/stores/grammar-store");
const { buildEditorMenuContext } = await import("./context-menu/registry");
const { EditorContextMenu } = await import("./context-menu/EditorContextMenu");
const { GrammarProblemsPanel } = await import("./GrammarProblemsPanel");
const { ProjectSettingsDialog, openProjectSettings } = await import("./ProjectSettingsDialog");

const TEXT = "Tato kapitolla je první.";
let view: EditorView;

beforeEach(() => {
  backend.installed.clear();
  backend.chosen = [];
  backend.offline = false;
  backend.tablet = false;
  clearGrammarReports();
  setProject(PROJECT);
  openFile({ path: "/thesis/main.tex", relPath: "main.tex", content: TEXT, dirty: false });
  view = new EditorView({
    doc: TEXT,
    extensions: [
      harperLinter({ projectRoot: PROJECT.rootPath, syntax: "latex", file: "main.tex" }),
    ],
    parent: document.body,
  });
  setActiveEditorView(view);
});

afterEach(() => {
  cleanup();
  setActiveEditorView(null);
  view.destroy();
  resetTabs();
});

describe("a document whose language has no dictionary yet", () => {
  it("is checked as soon as the dictionary has been downloaded", async () => {
    render(() => <GrammarProblemsPanel />);
    await screen.findByText("Czech has no dictionary on this device yet.");
    await screen.findByText("3.8 MB · License: GPL");
    expect(grammarTotalCount()).toBe(0);

    fireEvent.click(screen.getByText("Download Czech"));

    await screen.findByText('"kapitolla" is not in the Czech dictionary.');
    expect(screen.queryByText("Czech has no dictionary on this device yet.")).toBeNull();
  });

  it("says why the download failed, and can try again", async () => {
    backend.offline = true;
    render(() => <GrammarProblemsPanel />);
    const button = (await screen.findByText("Download Czech")).closest("button")!;
    fireEvent.click(button);

    await waitFor(() =>
      expect(pendingToasts().at(-1)).toMatchObject({
        title: "Couldn't download the Czech dictionary",
        description: "could not download the dictionary: no connection",
      }),
    );
    expect(button.disabled).toBe(false);
  });
});

describe("a language nobody offers a dictionary for", () => {
  const notice = "Croatian has no dictionary on this device yet.";
  beforeEach(() => (backend.chosen = ["hr"]));

  it("leads to the import in Settings", async () => {
    render(() => <GrammarProblemsPanel />);
    await screen.findByText(notice);
    await screen.findByText("Import one in Settings");
  });

  it("does not on a tablet, which cannot import", async () => {
    backend.tablet = true;
    render(() => <GrammarProblemsPanel />);
    await screen.findByText(notice);
    await waitFor(() => expect(ipc.spellDictionaries).toHaveBeenCalled());
    expect(screen.queryByText("Import one in Settings")).toBeNull();
  });
});

describe("a misspelled word", () => {
  beforeEach(async () => {
    backend.installed.add("cs");
    await waitFor(() => expect(grammarTotalCount()).toBe(1), { timeout: 3000 });
  });

  it("can be corrected from the panel", async () => {
    render(() => <GrammarProblemsPanel />);
    fireEvent.click(screen.getByLabelText("Expand"));
    fireEvent.click(await screen.findByText("kapitola"));
    expect(view.state.doc.toString()).toBe("Tato kapitola je první.");
  });

  it("can be corrected from the context menu", async () => {
    const at = TEXT.indexOf("pitolla");
    render(() => (
      <EditorContextMenu
        x={0}
        y={0}
        ctx={buildEditorMenuContext(view, "/thesis/main.tex", "main.tex", at)}
        onClose={cleanup}
      />
    ));
    fireEvent.click(await screen.findByText("kapitolka"));
    expect(view.state.doc.toString()).toBe("Tato kapitolka je první.");
  });

  it("is not learned by mistake while the menu looks for corrections", async () => {
    let answer!: (words: string[]) => void;
    vi.mocked(ipc.spellSuggest).mockReturnValueOnce(new Promise((r) => (answer = r)));
    const at = TEXT.indexOf("pitolla");
    render(() => (
      <EditorContextMenu
        x={0}
        y={0}
        ctx={buildEditorMenuContext(view, "/thesis/main.tex", "main.tex", at)}
        onClose={cleanup}
      />
    ));
    const focused = () => document.activeElement?.textContent;
    await waitFor(() => expect(focused()).toBe("Looking for suggestions…"));
    answer(["kapitola"]);
    await waitFor(() => expect(focused()).toBe("kapitola"));
  });

  it("is not on offer in the context menu of another word", () => {
    render(() => (
      <EditorContextMenu
        x={0}
        y={0}
        ctx={buildEditorMenuContext(view, "/thesis/main.tex", "main.tex", TEXT.length)}
        onClose={cleanup}
      />
    ));
    expect(screen.queryByText("Add to dictionary")).toBeNull();
  });
});

describe("the languages of a project", () => {
  const pressed = () =>
    screen
      .getByRole("group", { name: "Languages" })
      .querySelectorAll('[aria-pressed="true"]');
  const labels = () => [...pressed()].map((chip) => chip.textContent);

  it("come from the document until they are chosen", async () => {
    render(() => <ProjectSettingsDialog />);
    openProjectSettings();
    // Only the languages at hand are listed at first.
    const more = await screen.findByText("More languages");
    expect(screen.queryByText("Slovak")).toBeNull();
    fireEvent.click(more);
    fireEvent.click(await screen.findByText("Slovak"));
    await waitFor(() => expect(labels()).toEqual(["Slovak"]));
    fireEvent.click(screen.getByText("English"));
    await waitFor(() => expect(labels()).toEqual(["English", "Slovak"]));
    expect(backend.chosen).toEqual(["sk", "en"]);
    // English is built in.
    await screen.findByText("Slovak has no dictionary on this device yet.");
    expect(screen.queryByText("English has no dictionary on this device yet.")).toBeNull();

    fireEvent.click(screen.getByText("Automatic"));
    await waitFor(() => expect(labels()).toEqual(["Automatic"]));
    expect(backend.chosen).toEqual([]);
  });
});
