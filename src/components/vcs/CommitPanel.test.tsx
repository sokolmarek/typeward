import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Project } from "~/adapters/types";
import type { GitFileStatus, GitStatusSummary } from "~/ipc";

// The panel, the save path and the editor store are real. Git is a stand-in
// that records what was on disk when each command ran.
const h = vi.hoisted(() => ({
  status: null as unknown,
  gitStage: vi.fn(),
  gitCommit: vi.fn(),
  gitPull: vi.fn(),
  notifyLocalPathsChanged: vi.fn(),
  gitPush: vi.fn(),
  gitFetch: vi.fn(),
  gitInit: vi.fn(),
}));

vi.mock("~/ipc", async () => {
  const { ipcMock } = await import("~/test/ipc-mock");
  const { fakeDisk } = await import("~/test/fake-disk");
  return ipcMock({
    ...fakeDisk.ipc,
    gitAvailable: () => true,
    gitStatus: async () => {
      if (typeof h.status === "string") throw h.status;
      return h.status as GitStatusSummary;
    },
    gitStage: h.gitStage,
    gitCommit: h.gitCommit,
    gitPull: h.gitPull,
    gitPush: h.gitPush,
    gitFetch: h.gitFetch,
    gitInit: h.gitInit,
  });
});
vi.mock("~/integrations/cloud/init", () => ({
  notifyLocalSave: vi.fn(),
  notifyLocalPathsChanged: h.notifyLocalPathsChanged,
}));
vi.mock("~/adapters/latex/LatexAdapter", () => ({ LatexAdapter: {} }));
vi.mock("~/adapters/typst/TypstAdapter", () => ({ TypstAdapter: {} }));
vi.mock("~/stores/settings-store", () => ({
  editorSettings: () => ({ autoCompile: false }),
  compileEngine: () => "system-tex",
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));

import { CommitPanel } from "./CommitPanel";
import { autosaveHeld } from "~/lib/autosave/save-queue";
import { fakeDisk } from "~/test/fake-disk";
import { sha256Hex } from "~/lib/hash";
import { pendingToasts } from "~/lib/toast";
import {
  openFile,
  openFiles,
  resetTabs,
  setProject,
  updateFileContentByPath,
} from "~/stores/editor-store";

const projectA: Project = { rootPath: "/A", rootFile: "main.tex", format: "latex", name: "A" };

const fileStatus = (path: string, over: Partial<GitFileStatus> = {}): GitFileStatus => ({
  path,
  staged: "none",
  unstaged: "none",
  untracked: false,
  ...over,
});

const setStatus = (files: GitFileStatus[], over: Partial<GitStatusSummary> = {}): void => {
  h.status = { branch: "main", upstream: "origin/main", ahead: 0, behind: 0, files, ...over };
};

const openEdited = async (rel: string, text: string): Promise<void> => {
  const content = fakeDisk.files.get(rel)!;
  openFile({
    path: `/A/${rel}`,
    relPath: rel,
    content,
    dirty: false,
    baseHash: await sha256Hex(content),
  });
  updateFileContentByPath(`/A/${rel}`, text);
};

let toastMark = 0;
const toastTitles = (): string[] =>
  pendingToasts()
    .filter((t) => t.id > toastMark)
    .map((t) => t.title);

const button = (name: string | RegExp): HTMLElement => screen.getByRole("button", { name });
const press = async (name: string | RegExp): Promise<void> => {
  await waitFor(() => button(name));
  fireEvent.click(button(name));
};
const section = (title: string): HTMLElement =>
  screen.getByRole("region", { name: title });

beforeEach(() => {
  for (const f of [h.gitStage, h.gitCommit, h.gitPull, h.gitPush, h.gitFetch, h.gitInit]) {
    f.mockReset().mockResolvedValue(undefined);
  }
  fakeDisk.reset({ "main.tex": "old" });
  resetTabs();
  setProject(projectA);
  setStatus([]);
  toastMark = pendingToasts().at(-1)?.id ?? 0;
});

describe("the file lists", () => {
  it("shows a partly staged file in both, each with its own change", async () => {
    setStatus([fileStatus("main.tex", { staged: "added", unstaged: "modified" })]);
    render(() => <CommitPanel />);
    await waitFor(() => section("Staged"));
    expect(within(section("Staged")).getByText("main.tex")).toBeTruthy();
    expect(within(section("Staged")).getByTitle("added")).toBeTruthy();
    expect(within(section("Changes")).getByText("main.tex")).toBeTruthy();
    expect(within(section("Changes")).getByTitle("modified")).toBeTruthy();
  });

  it("stages every change at once", async () => {
    setStatus([fileStatus("a.tex", { untracked: true }), fileStatus("b.tex", { unstaged: "deleted" })]);
    render(() => <CommitPanel />);
    await press("Stage all");
    await waitFor(() => expect(h.gitStage).toHaveBeenCalledWith("/A", []));
  });

  it("does not claim to be committing while it stages", async () => {
    setStatus([
      fileStatus("a.tex", { unstaged: "modified" }),
      fileStatus("b.tex", { staged: "modified" }),
    ]);
    let done!: () => void;
    h.gitStage.mockReturnValue(new Promise<void>((r) => (done = r)));
    render(() => <CommitPanel />);
    await press("Stage a.tex");
    await waitFor(() => expect(h.gitStage).toHaveBeenCalled());
    expect(screen.queryByText("Committing…")).toBeNull();
    done();
  });
});

describe("unsaved edits", () => {
  it("are saved before a file is staged", async () => {
    await openEdited("main.tex", "new");
    setStatus([fileStatus("main.tex", { unstaged: "modified" })]);
    let staged: string | undefined;
    h.gitStage.mockImplementation(async () => {
      staged = fakeDisk.files.get("main.tex");
    });
    render(() => <CommitPanel />);
    await press("Stage main.tex");
    await waitFor(() => expect(staged).toBe("new"));
  });

  it("stop the action when they cannot be saved, naming the file", async () => {
    await openEdited("main.tex", "new");
    fakeDisk.locked.add("main.tex");
    render(() => <CommitPanel />);
    await press("Pull");
    await waitFor(() => screen.getByText(/Could not save "main\.tex"/));
    expect(h.gitPull).not.toHaveBeenCalled();
  });

  it("are pointed out when a commit left them behind", async () => {
    await openEdited("main.tex", "new");
    setStatus([fileStatus("main.tex", { staged: "modified" })]);
    h.gitCommit.mockImplementation(async () => {
      expect(fakeDisk.files.get("main.tex")).toBe("new");
      setStatus([fileStatus("main.tex", { unstaged: "modified" })]);
      return "abc";
    });
    render(() => <CommitPanel />);
    fireEvent.input(await screen.findByPlaceholderText("Commit message"), {
      target: { value: "first" },
    });
    await press("Commit");
    await waitFor(() => expect(toastTitles()).toEqual(["Committed"]));
    const toast = pendingToasts().at(-1);
    expect(toast?.description).toContain("main.tex");
  });
});

describe("a commit that a hook refuses", () => {
  it("leaves the focus on the button, to try again", async () => {
    setStatus([fileStatus("main.tex", { staged: "modified" })]);
    let refuse!: (reason: string) => void;
    h.gitCommit.mockReturnValue(new Promise((_, reject) => (refuse = reject)));
    render(() => <CommitPanel />);
    fireEvent.input(await screen.findByPlaceholderText("Commit message"), {
      target: { value: "first" },
    });
    const commit = await screen.findByRole<HTMLButtonElement>("button", { name: "Commit" });
    commit.focus();
    fireEvent.click(commit);
    await waitFor(() => expect(h.gitCommit).toHaveBeenCalled());
    // A disabled button would drop the focus in a browser.
    expect(commit.disabled).toBe(false);
    expect(commit.textContent).toBe("Committing…");
    fireEvent.click(commit);

    refuse("The pre-commit hook failed.");
    await screen.findByText("The pre-commit hook failed.");
    expect(document.activeElement).toBe(commit);
    expect(h.gitCommit).toHaveBeenCalledTimes(1);
  });
});

describe("pull, push and fetch", () => {
  it("puts pulled text into open tabs and says how much came in", async () => {
    await openEdited("main.tex", "mine");
    let heldDuringPull = false;
    h.gitPull.mockImplementation(async () => {
      heldDuringPull = autosaveHeld();
      expect(fakeDisk.files.get("main.tex")).toBe("mine");
      fakeDisk.files.set("main.tex", "pulled");
      return { upstream: "origin/main", commits: 3, changed: ["main.tex"], removed: ["old.tex"] };
    });
    render(() => <CommitPanel />);
    await press("Pull");
    await waitFor(() => expect(toastTitles()).toEqual(["Pulled 3 commits"]));
    expect(openFiles()[0]).toMatchObject({ content: "pulled", dirty: false });
    // A project can sync with a cloud folder as well, and that has to follow.
    expect(h.notifyLocalPathsChanged).toHaveBeenCalledWith("/A", {
      changed: ["main.tex"],
      removed: ["old.tex"],
    });
    expect(heldDuringPull).toBe(true);
    expect(autosaveHeld()).toBe(false);
  });

  it("resumes autosave and refreshes tabs even when the pull fails", async () => {
    await openEdited("main.tex", "mine");
    h.gitPull.mockImplementation(async () => {
      fakeDisk.files.set("main.tex", "half done");
      throw "Your branch and the remote have both changed.";
    });
    render(() => <CommitPanel />);
    await press("Pull");
    await waitFor(() => screen.getByText(/have both changed/));
    expect(openFiles()[0].content).toBe("half done");
    expect(autosaveHeld()).toBe(false);
    expect(toastTitles()).toEqual([]);
  });

  it.each([
    ["Pull", "gitPull", { upstream: "origin/main", commits: 0, changed: [], removed: [] }, "Already up to date"],
    ["Pull", "gitPull", { upstream: "origin/main", commits: 1, changed: [], removed: [] }, "Pulled 1 commit"],
    ["Push", "gitPush", { upstream: "origin/main", created: false, commits: 2 }, "Pushed 2 commits"],
    ["Push", "gitPush", { upstream: "origin/main", created: false, commits: 0 }, "Already up to date"],
    ["Push", "gitPush", { upstream: "origin/main", created: true, commits: 0 }, "Published the branch"],
    ["Fetch", "gitFetch", { remote: "origin", updated: 0 }, "Already up to date"],
  ] as const)("%s reports %s -> %o as %s", async (name, command, result, title) => {
    h[command].mockResolvedValue(result);
    render(() => <CommitPanel />);
    await press(name);
    await waitFor(() => expect(toastTitles()).toEqual([title]));
  });

  it("says after a fetch how many commits wait to be pulled", async () => {
    h.gitFetch.mockImplementation(async () => {
      setStatus([], { behind: 2 });
      return { remote: "origin", updated: 1 };
    });
    render(() => <CommitPanel />);
    await press("Fetch");
    await waitFor(() => expect(toastTitles()).toEqual(["2 commits to pull"]));
  });

  it("still reports a failure after the panel was closed", async () => {
    let fail!: (reason: string) => void;
    h.gitPush.mockReturnValue(new Promise((_, reject) => (fail = reject)));
    const panel = render(() => <CommitPanel />);
    await press("Push");
    await waitFor(() => expect(h.gitPush).toHaveBeenCalled());
    panel.unmount();
    fail("The remote refused the push: protected branch");
    await waitFor(() => expect(toastTitles()).toEqual(["Push failed"]));
  });
});
