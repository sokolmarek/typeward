import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SpellDictionary } from "~/ipc";

const backend = vi.hoisted(() => ({ installed: new Set<string>(), listed: 0 }));

const dictionary = (id: string, name: string): SpellDictionary => ({
  id,
  name,
  license: "GPL",
  source: "LibreOffice",
  size: 3_767_937,
  installed: backend.installed.has(id),
});

vi.mock("~/ipc", async () => {
  const { ipcMock } = await import("~/test/ipc-mock");
  return ipcMock({
    saveSettings: vi.fn(async () => undefined),
    spellDictionaries: vi.fn(async () => {
      backend.listed += 1;
      return [
        dictionary("cs", "Czech"),
        dictionary("de", "German"),
        dictionary("de-AT", "Austrian German"),
        dictionary("pt-BR", "Brazilian Portuguese"),
        dictionary("pt-PT", "European Portuguese"),
        dictionary("sr", "Serbian"),
        dictionary("sr-Latn", "Serbian (Latin script)"),
      ];
    }),
    spellDownloadDictionary: vi.fn(async (id: string) => {
      backend.installed.add(id);
    }),
  });
});

const ipc = await import("~/ipc");
const { openFile, resetTabs } = await import("~/stores/editor-store");
const { clearGrammarReports, setGrammarFileReport } = await import("~/stores/grammar-store");
const { hasDictionary, offersFor, refreshDictionaries } = await import("~/stores/dictionary-store");
const { integrationsSettings, setIntegrationsSettings } = await import("~/stores/settings-store");
const { SpellingItem } = await import("./SpellingItem");

const enable = (enabled: boolean) =>
  setIntegrationsSettings({ ...integrationsSettings(), grammar: { enabled } });
const show = (relPath: string) =>
  openFile({ path: `/thesis/${relPath}`, relPath, content: "", dirty: false });
const report = (languages: string[], missing = languages, unclear = false) =>
  setGrammarFileReport({ file: "main.tex", items: [], languages, missing, unclear });

beforeEach(() => {
  backend.installed.clear();
  backend.listed = 0;
  vi.mocked(ipc.spellDownloadDictionary).mockClear();
  clearGrammarReports();
  enable(false);
  show("main.tex");
});
afterEach(() => {
  cleanup();
  resetTabs();
});

describe("spelling in the status bar", () => {
  it("asks nothing of Rust while the check is off, and one tap turns it on", () => {
    render(() => <SpellingItem />);
    expect(backend.listed).toBe(0);
    fireEvent.click(screen.getByText("Spelling off"));
    expect(integrationsSettings().grammar.enabled).toBe(true);
    expect(screen.queryByText("Spelling off")).toBeNull();
  });

  it("is not there for a file without prose", () => {
    show("references.bib");
    render(() => <SpellingItem />);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("downloads the dictionary of the document on a tap, and not before", async () => {
    enable(true);
    report(["cs"]);
    render(() => <SpellingItem />);
    const get = await screen.findByText("Get Czech dictionary, 3.8 MB");
    expect(ipc.spellDownloadDictionary).not.toHaveBeenCalled();
    fireEvent.click(get);
    await waitFor(() => expect(backend.installed.has("cs")).toBe(true));
    expect(ipc.spellDownloadDictionary).toHaveBeenCalledExactlyOnceWith("cs");
  });

  it("leaves a choice between dictionaries to the panel", async () => {
    enable(true);
    report(["pt"]);
    render(() => <SpellingItem />);
    await waitFor(() => expect(screen.getByRole("button").textContent).toBe("No Portuguese dictionary"));
  });

  it("says that the language is not clear, and counts the problems", () => {
    enable(true);
    report(["cs"], [], true);
    render(() => <SpellingItem />);
    expect(screen.getByText("Language not clear")).toBeTruthy();
    report(["cs"], []);
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("the dictionaries for a language", () => {
  it("do not serve another alphabet", async () => {
    backend.installed.add("sr");
    await refreshDictionaries();
    expect([hasDictionary("sr"), hasDictionary("sr-Latn")]).toEqual([true, false]);
  });

  const ids = (language: string) => offersFor(language).map((d) => d.id);

  it("are only the exact one, unless it has two alphabets", async () => {
    await refreshDictionaries();
    expect(ids("de")).toEqual(["de"]);
    expect(ids("de-AT")).toEqual(["de-AT"]);
    expect(ids("de-CH")).toEqual(["de"]);
    expect(ids("pt")).toEqual(["pt-BR", "pt-PT"]);
    expect(ids("sr")).toEqual(["sr", "sr-Latn"]);
    expect(ids("sr-Latn")).toEqual(["sr-Latn"]);
    expect(ids("sr-Cyrl")).toEqual(["sr"]);
  });
});
