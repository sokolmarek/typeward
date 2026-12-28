import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Project } from "~/adapters/types";

// A small stand-in for trust.rs: one decision per kind, and a native dialog
// whose answer the test picks.
const backend = vi.hoisted(() => ({
  rcFiles: [] as string[],
  decisions: new Map<string, string>(),
  dialogAnswer: true,
  dialogs: 0,
  /** What project.json holds, and how to let a write that waits go on. */
  build: null as unknown,
  writes: [] as (() => void)[],
}));

vi.mock("~/ipc", async () => {
  const { ipcMock } = await import("~/test/ipc-mock");
  return ipcMock({
    saveSettings: async () => {},
    listProjectLatexmkrc: async () => backend.rcFiles,
    setProjectBuild: async (_root, build) => {
      await new Promise<void>((done) => backend.writes.push(done));
      backend.build = build;
      return latexProject(build ?? undefined);
    },
    trustGet: async (_root, kind) =>
      (backend.decisions.get(kind) as "granted" | "denied" | undefined) ?? null,
    trustClearDenial: async (_root, kind) => {
      if (backend.decisions.get(kind) === "denied") backend.decisions.delete(kind);
    },
    trustSet: async (_root, kind, grant) => {
      let effective = grant;
      if (grant === "granted") {
        if (backend.decisions.get(kind) === "denied") return "denied";
        backend.dialogs++;
        effective = backend.dialogAnswer ? "granted" : "denied";
      }
      backend.decisions.set(kind, effective);
      return effective;
    },
  });
});

import { BuildConfigMenu } from "./BuildConfigMenu";
import { project, setProject } from "~/stores/editor-store";

const latexProject = (build: Project["build"] = {}): Project => ({
  rootPath: "/A",
  rootFile: "main.tex",
  format: "latex",
  name: "A",
  build: { engine: "pdflatex", recipe: "latexmk", ...build },
});

const mount = () =>
  render(() => <BuildConfigMenu direction="down" onClose={() => {}} onOpenSettings={() => {}} />);

const rcSwitch = (container: HTMLElement): HTMLInputElement => {
  const row = [...container.querySelectorAll("div")].find(
    (d) => d.textContent?.startsWith("Project latexmkrc") && d.querySelector("input"),
  );
  return row!.querySelector("input")!;
};

beforeEach(() => {
  backend.rcFiles = [];
  backend.decisions.clear();
  backend.dialogAnswer = true;
  backend.dialogs = 0;
  backend.build = null;
  backend.writes = [];
  setProject(latexProject());
});

it("names its switches for a screen reader", () => {
  const { getByRole } = mount();
  expect(getByRole("switch", { name: "SyncTeX" })).toBeTruthy();
  expect(getByRole("switch", { name: "Stop on first error" })).toBeTruthy();
});

describe("Project latexmkrc approval", () => {
  it("stays out of the menu for a project without an rc file", async () => {
    const { queryByText } = mount();
    await new Promise((r) => setTimeout(r, 0));
    expect(queryByText("Project latexmkrc")).toBeNull();
  });

  it("says an rc file is not used, and allows it after the native dialog", async () => {
    backend.rcFiles = ["latexmkrc"];
    const { findByText, container } = mount();
    await findByText(/Not used, because it can run programs/);
    expect(rcSwitch(container).checked).toBe(false);

    fireEvent.click(rcSwitch(container));
    await findByText(/latexmk runs the code/);
    expect(backend.decisions.get("latexmkrc")).toBe("granted");
    expect(backend.decisions.has("shell-escape")).toBe(false);
    expect(rcSwitch(container).checked).toBe(true);
  });

  it("asks again after a refusal when the user turns it on", async () => {
    backend.rcFiles = [".latexmkrc"];
    backend.decisions.set("latexmkrc", "denied");
    const { findByText, container } = mount();
    await findByText(/Blocked on this machine/);

    fireEvent.click(rcSwitch(container));
    await waitFor(() => expect(backend.decisions.get("latexmkrc")).toBe("granted"));
    expect(backend.dialogs).toBe(1);
  });

  it("takes the approval back without a dialog", async () => {
    backend.rcFiles = [".latexmkrc"];
    backend.decisions.set("latexmkrc", "granted");
    const { findByText, container } = mount();
    await findByText(/latexmk runs the code/);

    fireEvent.click(rcSwitch(container));
    await findByText(/Blocked on this machine/);
    expect(backend.dialogs).toBe(0);
  });

  it("is hidden for builds that do not go through latexmk", async () => {
    backend.rcFiles = ["latexmkrc"];
    setProject(latexProject({ recipe: "engine-biber" }));
    const { queryByText } = mount();
    await new Promise((r) => setTimeout(r, 0));
    expect(queryByText("Project latexmkrc")).toBeNull();
  });
});

describe("the switches of the build menu", () => {
  const write = async (): Promise<void> => {
    await waitFor(() => expect(backend.writes).not.toHaveLength(0));
    backend.writes.shift()!();
  };

  it("say what they switch", async () => {
    backend.rcFiles = ["latexmkrc"];
    mount();
    await screen.findByText("Project latexmkrc");
    const names = screen.getAllByRole("switch").map((el) => el.getAttribute("aria-label"));
    expect(names).toEqual([
      "Shell-escape",
      "Project latexmkrc",
      "SyncTeX",
      "Stop on first error",
      "Compile after autosave",
    ]);
  });

  it("keep both of two changes made one right after the other", async () => {
    mount();
    fireEvent.click(screen.getByRole("switch", { name: "SyncTeX" }));
    const stop = screen.getByRole<HTMLInputElement>("switch", { name: "Stop on first error" });
    const stops = stop.checked;
    fireEvent.click(stop);
    await write();
    await write();
    const both = { synctex: false, stopOnFirstError: !stops };
    await waitFor(() => expect(project()?.build).toMatchObject(both));
    expect(backend.build).toMatchObject({ engine: "pdflatex", ...both });
  });

  it("keep both when another project opens before they are written", async () => {
    mount();
    fireEvent.click(screen.getByRole("switch", { name: "SyncTeX" }));
    const stop = screen.getByRole<HTMLInputElement>("switch", { name: "Stop on first error" });
    const stops = stop.checked;
    fireEvent.click(stop);
    await waitFor(() => expect(backend.writes).toHaveLength(1));
    setProject({ ...latexProject(), rootPath: "/B", name: "B" });
    await write();
    await write();
    await waitFor(() => expect(backend.build).toMatchObject({ stopOnFirstError: !stops }));
    expect(backend.build).toMatchObject({ synctex: false });
  });

  it("ask about shell-escape only in the project they were pressed in", async () => {
    mount();
    fireEvent.click(screen.getByRole("switch", { name: "Shell-escape" }));
    setProject({ ...latexProject(), rootPath: "/B", name: "B" });
    await write();
    await waitFor(() => expect(backend.build).toMatchObject({ shellEscape: true }));
    await new Promise((r) => setTimeout(r, 50));
    expect(backend.dialogs).toBe(0);
  });

  it("write to the project they were pressed in", async () => {
    mount();
    fireEvent.click(screen.getByRole("switch", { name: "SyncTeX" }));
    const other = { ...latexProject({ engine: "xelatex" }), rootPath: "/B", name: "B" };
    setProject(other);
    await write();
    await waitFor(() => expect(backend.build).toMatchObject({ engine: "pdflatex", synctex: false }));
    expect(project()).toEqual(other);
  });
});
