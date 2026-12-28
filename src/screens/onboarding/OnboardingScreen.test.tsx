import { MemoryRouter, Route, createMemoryHistory } from "@solidjs/router";
import { fireEvent, render, screen } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EngineProbe } from "~/ipc";

const computer = vi.hoisted(() => ({
  detect: null as null | (() => Promise<unknown>),
  mobile: false,
}));
vi.mock("~/ipc", async () => {
  const { ipcMock } = await import("~/test/ipc-mock");
  const { fakeLibraryIpc } = await import("~/test/fake-library");
  return ipcMock({
    ...fakeLibraryIpc,
    detectTex: () => {
      if (computer.mobile) throw new Error('"detect_tex" is a desktop-only feature');
      return computer.detect!() as Promise<EngineProbe>;
    },
  });
});
vi.mock("~/lib/platform", async (original) => ({
  ...(await original<object>()),
  isTauriMobile: () => computer.mobile,
  isTauriAndroid: () => computer.mobile,
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
vi.mock("~/lib/watcher/client", () => ({
  watchProject: async (projectId: string) => ({ projectId, onEvent: () => () => {}, stop: async () => {} }),
}));
vi.mock("~/lib/lsp/client", () => ({
  wrap: (c: unknown) => c,
  startLsp: async () => Promise.reject(new Error("no language server")),
}));

import { closeProject } from "~/lib/open-project";
import { compileState, project } from "~/stores/editor-store";
import {
  buildSettings,
  compileEngine,
  hydrateSettings,
  onboarded,
  setCompileEngine,
  setOnboarded,
  setProjectsRoot,
} from "~/stores/settings-store";
import { fakeLibrary } from "~/test/fake-library";
import OnboardingScreen from "./OnboardingScreen";

function has(installed: string[], tectonicBundled = true): void {
  const probe: EngineProbe = {
    engines: ["pdflatex", "xelatex", "lualatex", "latexmk", "tectonic", "typst", "pandoc"].map(
      (name) => ({
        name,
        path: null,
        version: installed.includes(name) ? `${name} 1.2` : null,
        installed: installed.includes(name),
      }),
    ),
    anyLatexAvailable: installed.includes("pdflatex"),
    tectonicBundled,
  };
  computer.detect = async () => probe;
}

function start() {
  const history = createMemoryHistory();
  history.set({ value: "/onboarding" });
  render(() => (
    <MemoryRouter history={history}>
      <Route path="/onboarding" component={OnboardingScreen} />
      <Route path="*" component={() => null} />
    </MemoryRouter>
  ));
  return () => history.get();
}

const verdict = () => screen.getByRole("status").textContent;
const sample = (name: string) => screen.getByRole<HTMLInputElement>("radio", { name });
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const page = () => document.body.textContent;

beforeEach(async () => {
  await closeProject({ ask: false });
  hydrateSettings(buildSettings());
  setProjectsRoot(fakeLibrary.root);
  setOnboarded(false);
  setCompileEngine("system-tex");
  fakeLibrary.reset();
  computer.mobile = false;
});
afterEach(() => {
  computer.detect = null;
});

describe("the first run", () => {
  it("ends on a compiled LaTeX sample where TeX is installed", async () => {
    has(["pdflatex", "latexmk"]);
    const route = start();
    await vi.waitFor(() => expect(verdict()).toBe("Ready to compile LaTeX and Typst"));
    expect(sample("LaTeX").checked).toBe(true);
    press("Open the sample");

    await vi.waitFor(() => expect(compileState()).toBe("ok"));
    expect(project()?.format).toBe("latex");
    expect(route()).toBe(`/editor?path=${encodeURIComponent("/projects/LaTeX-sample")}`);
    expect(compileEngine()).toBe("system-tex");
    expect(onboarded()).toBe(true);
  });

  it("offers Typst first where LaTeX needs a download, and says so", async () => {
    has([]);
    start();
    await vi.waitFor(() => expect(verdict()).toBe("Ready to compile LaTeX and Typst"));
    expect(sample("Typst").checked).toBe(true);
    expect(page()).toContain("Downloads about 40 MB the first time");
    expect(compileEngine()).toBe("tectonic");
    press("Open the sample");
    await vi.waitFor(() => expect(project()?.format).toBe("typst"));
  });

  it("opens the sample that was chosen instead", async () => {
    has([]);
    start();
    await vi.waitFor(() => expect(sample("LaTeX").disabled).toBe(false));
    fireEvent.click(sample("LaTeX"));
    press("Open the sample");
    await vi.waitFor(() => expect(project()?.format).toBe("latex"));
  });

  it("says what to install when nothing compiles LaTeX, and looks again", async () => {
    has(["latexmk"], false);
    start();
    await vi.waitFor(() =>
      expect(verdict()).toBe("Ready for Typst. LaTeX needs one more thing."),
    );
    expect(screen.getByRole("button", { name: "TeX Live" })).toBeDefined();
    expect(page()).not.toContain("comes with Typeward");
    expect(sample("LaTeX").disabled).toBe(true);
    expect(sample("Typst").checked).toBe(true);
    // The engine that the advice installs, not one that this build lacks.
    expect(compileEngine()).toBe("system-tex");

    has(["pdflatex"], false);
    press("Check again");
    await vi.waitFor(() => expect(verdict()).toBe("Ready to compile LaTeX and Typst"));
    expect(sample("LaTeX").checked).toBe(true);
  });

  it("waits for the check when the user is faster", async () => {
    let answer: (v: unknown) => void = () => {};
    has(["pdflatex"]);
    const found = await computer.detect!();
    computer.detect = () => new Promise((resolve) => (answer = resolve));
    const route = start();
    expect(verdict()).toContain("Checking");
    press("Open the sample");
    await Promise.resolve();
    expect(route()).toBe("/onboarding");
    answer(found);
    await vi.waitFor(() => expect(project()?.format).toBe("latex"));
  });

  it("keeps the list of engines behind Details, in plain words", async () => {
    has(["pdflatex"]);
    start();
    await vi.waitFor(() => expect(screen.getByRole("button", { name: "Details" })).toBeDefined());
    expect(page()).not.toContain("XeLaTeX");
    press("Details");
    const row = (name: string) =>
      screen.getAllByRole("listitem").find((li) => li.textContent!.startsWith(name))?.textContent;
    expect(row("pdfLaTeX")).toMatch(/1\.2$/);
    expect(row("XeLaTeX")).toContain("Not installed");
    expect(row("Typst")).toContain("Built in");
    expect(page()).not.toContain("pandoc");
  });

  it("goes on when the check fails, with the engine setting as it was", async () => {
    computer.detect = async () => Promise.reject("the probe crashed");
    const route = start();
    await vi.waitFor(() => expect(page()).toContain("the probe crashed"));
    press("Go to the library");
    await vi.waitFor(() => expect(route()).toBe("/projects"));
    expect(onboarded()).toBe(true);
    expect(compileEngine()).toBe("system-tex");
    expect(fakeLibrary.projects).toEqual([]);
  });

  it("stays, with the buttons in reach, when the sample cannot be made", async () => {
    has(["pdflatex"]);
    fakeLibrary.diskFull = true;
    const route = start();
    await vi.waitFor(() => expect(verdict()).toContain("Ready"));
    press("Open the sample");
    const button = screen.getByRole<HTMLButtonElement>("button", { name: "Open the sample" });
    await vi.waitFor(() => expect(button.disabled).toBe(false));
    expect(route()).toBe("/onboarding");
    expect(onboarded()).toBe(false);
  });

  it("does not look for engines on a tablet, nor touch its engine", async () => {
    computer.mobile = true;
    setCompileEngine("texlive-wasm");
    start();
    expect(verdict()).toBe("Ready to compile LaTeX and Typst");
    expect(page()).not.toContain("desktop-only");
    expect(screen.queryByRole("button", { name: "Details" })).toBeNull();
    expect(sample("Typst").checked).toBe(true);
    press("Open the sample");
    await vi.waitFor(() => expect(project()?.format).toBe("typst"));
    expect(compileEngine()).toBe("texlive-wasm");
  });
});
