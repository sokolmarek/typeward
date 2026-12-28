import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Project } from "~/adapters/types";
import type { GitBranch, GitChangeKind, GitCommit, GitFileSide } from "~/ipc";

// A repository small enough to read, over the project folder of `fakeDisk`. The
// panel, the save path and the editor store are real.
const git = vi.hoisted(() => ({
  branch: "main" as string | null,
  /** Newest first; each has the whole project as it was. */
  commits: [] as { oid: string; message: string; files: Record<string, string> }[],
  other: { name: "review", files: {} as Record<string, string> },
  refuse: null as string | null,
  kept: [] as [string, string | undefined][],
  cannotKeep: false,
  logs: [] as { start?: string; skip?: number }[],
  logFails: false,
  stagedDeleted: new Set<string>(),
}));

vi.mock("~/ipc", async () => {
  const { ipcMock } = await import("~/test/ipc-mock");
  const { fakeDisk } = await import("~/test/fake-disk");
  const side = (text: string | undefined): GitFileSide | null =>
    text === undefined
      ? null
      : text.startsWith("\0")
        ? { kind: "binary", text: null }
        : text.startsWith("[large]")
          ? { kind: "large", text: null, lossy: text.includes("[latin1]") }
          : text.startsWith("[latin1]")
            ? { kind: "text", text: text.replace(/[^\0-~]/g, "\uFFFD"), lossy: true }
            : { kind: "text", text, lossy: false };
  const kind = (before?: string, after?: string): GitChangeKind =>
    before === after ? "none" : before === undefined ? "added" : after === undefined ? "deleted" : "modified";
  const head = () => git.commits[0]?.files ?? {};
  const index = (path: string) => (git.stagedDeleted.has(path) ? undefined : head()[path]);
  const at = (oid: string) => git.commits.findIndex((c) => c.oid === oid);
  return ipcMock({
    ...fakeDisk.ipc,
    gitAvailable: () => true,
    gitStatus: async () => ({
      branch: git.branch,
      upstream: "origin/main",
      ahead: 2,
      behind: 1,
      head: git.commits[0]?.oid ?? null,
      more: 0,
      files: [...new Set([...Object.keys(head()), ...fakeDisk.files.keys()])]
        .filter((path) => kind(index(path), fakeDisk.files.get(path)) !== "none")
        .map((path) => ({
          path,
          staged: git.stagedDeleted.has(path) ? ("deleted" as const) : ("none" as const),
          unstaged: kind(index(path), fakeDisk.files.get(path)),
          untracked: index(path) === undefined,
        })),
    }),
    gitLog: async (_root, page) => {
      if (git.logFails) throw "io error: the object database is busy";
      git.logs.push(page);
      const from = at(page.start!) + (page.skip ?? 0);
      return git.commits.slice(from, from + page.limit!).map(
        (c): GitCommit => ({
          oid: c.oid,
          shortOid: c.oid.slice(0, 7),
          message: c.message.split("\n")[0],
          authorName: "Ada",
          authorEmail: "ada@example.com",
          timestamp: 1_700_000_000,
        }),
      );
    },
    gitCommitDetail: async (_root, oid) => {
      const [commit, parent] = git.commits.slice(at(oid));
      const paths = new Set([...Object.keys(commit.files), ...Object.keys(parent?.files ?? {})]);
      return {
        message: commit.message,
        parent: parent?.oid ?? null,
        more: 0,
        files: [...paths]
          .map((path) => ({
            path,
            oldPath: null,
            kind: kind(parent?.files[path], commit.files[path]),
          }))
          .filter((f) => f.kind !== "none"),
      };
    },
    gitFileDiff: async (_root, { path, commit }) => {
      if (!commit) return { before: side(index(path)), after: side(fakeDisk.files.get(path)) };
      const [here, parent] = git.commits.slice(at(commit));
      return { before: side(parent?.files[path]), after: side(here.files[path]) };
    },
    gitRestoreFile: async (_root, path, commit) => {
      const files = commit ? git.commits[at(commit)].files : head();
      fakeDisk.files.set(path, files[path]);
    },
    historyRecord: async (_root, rel, forced) => {
      if (forced) git.kept.push([rel, fakeDisk.files.get(rel)]);
      return !git.cannotKeep;
    },
    gitBranchList: async (): Promise<GitBranch[]> => [
      { name: git.branch ?? "main", isHead: git.branch !== null, remote: null, lastCommit: 1 },
      { name: git.other.name, isHead: false, remote: `origin/${git.other.name}`, lastCommit: 1 },
    ],
    gitBranchCreate: async (_root, name) => {
      if (name === git.other.name) throw `There is already a branch named "${name}".`;
      git.branch = name;
    },
    gitBranchCheckout: async (_root, name, track) => {
      if (git.refuse) throw git.refuse;
      expect([name, track]).toEqual([git.other.name, `origin/${git.other.name}`]);
      const removed = Object.keys(head()).filter((path) => !(path in git.other.files));
      for (const path of removed) fakeDisk.files.delete(path);
      const changed = Object.keys(git.other.files);
      for (const path of changed) fakeDisk.files.set(path, git.other.files[path]);
      git.branch = name;
      git.commits = [{ oid: "f".repeat(40), message: "theirs", files: git.other.files }];
      return { changed, removed };
    },
  });
});
vi.mock("~/integrations/cloud/init", () => ({
  notifyLocalSave: vi.fn(),
  notifyLocalPathsChanged: vi.fn(),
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
import { sha256Hex } from "~/lib/hash";
import { pendingToasts } from "~/lib/toast";
import {
  openFile,
  openFiles,
  resetTabs,
  setProject,
  updateFileContentByPath,
} from "~/stores/editor-store";
import { fakeDisk } from "~/test/fake-disk";

const projectA: Project = { rootPath: "/A", rootFile: "main.tex", format: "latex", name: "A" };

const open = async (rel: string): Promise<void> => {
  const content = fakeDisk.files.get(rel)!;
  openFile({
    path: `/A/${rel}`,
    relPath: rel,
    content,
    dirty: false,
    baseHash: await sha256Hex(content),
  });
};
const tab = (rel: string) => openFiles().find((f) => f.relPath === rel);

const click = async (name: string | RegExp, role = "button"): Promise<void> => {
  const el = await waitFor(() => {
    const found = screen.getByRole(role, { name });
    expect((found as HTMLButtonElement).disabled).not.toBe(true);
    expect(found.getAttribute("aria-disabled")).not.toBe("true");
    return found;
  });
  fireEvent.click(el);
};
/** Kobalte opens its menus on pointerdown, and its items act on pointerup. */
const press = async (name: string | RegExp, role = "button"): Promise<void> => {
  const el = await waitFor(() => screen.getByRole(role, { name }));
  fireEvent.keyDown(el, { key: "Enter" });
  fireEvent.keyUp(el, { key: "Enter" });
};
const dialog = () => screen.getByRole("dialog");
const compared = async (sign: "removed" | "added"): Promise<string> => {
  const cls = sign === "removed" ? ".cm-deletedChunk, .cm-deletedText" : ".cm-changedLine, .cm-changedText";
  return waitFor(() => {
    const found = dialog().querySelector(cls);
    expect(found).toBeTruthy();
    return found!.textContent!;
  });
};
const inHistory = async () => {
  render(() => <CommitPanel />);
  const history = await screen.findByRole("tab", { name: "History" });
  fireEvent.pointerDown(history, { pointerType: "mouse", button: 0 });
  fireEvent.mouseDown(history, { button: 0 });
  fireEvent.click(history);
};

beforeEach(async () => {
  git.branch = "main";
  git.commits = [
    { oid: "c".repeat(40), message: "Drop the notes", files: { "main.tex": "third" } },
    {
      oid: "b".repeat(40),
      message: "Rework the start\n\nThe referee asked for it.",
      files: { "main.tex": "second", "notes.tex": "notes" },
    },
    { oid: "a".repeat(40), message: "Begin", files: { "main.tex": "first" } },
  ];
  git.other = { name: "review", files: { "main.tex": "reviewed" } };
  git.refuse = null;
  git.kept = [];
  git.cannotKeep = false;
  git.logs = [];
  git.logFails = false;
  git.stagedDeleted.clear();
  fakeDisk.reset({ "main.tex": "third" });
  resetTabs();
  setProject(projectA);
  await open("main.tex");
});

describe("a change that is not committed", () => {
  it("can be looked at and discarded, and its text is kept", async () => {
    updateFileContentByPath("/A/main.tex", "edited on disk");
    fakeDisk.files.set("main.tex", "edited on disk");
    render(() => <CommitPanel />);
    await click("main.tex");
    expect(await compared("removed")).toContain("third");
    expect(await compared("added")).toContain("edited on disk");
    // Typed while the comparison was open; this must not get lost either.
    updateFileContentByPath("/A/main.tex", "edited again");

    await click("Discard changes…");
    expect(within(dialog()).getByRole("alert").textContent).toContain("Project history");
    expect(fakeDisk.files.get("main.tex")).toBe("edited on disk");
    await click("Discard changes");

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(fakeDisk.files.get("main.tex")).toBe("third");
    expect(tab("main.tex")).toMatchObject({ content: "third", dirty: false });
    expect(git.kept).toEqual([["main.tex", "edited again"]]);
    expect(autosaveHeld()).toBe(false);
  });

  it("stays when the text cannot be kept, and says so", async () => {
    fakeDisk.files.set("main.tex", "edited");
    git.cannotKeep = true;
    render(() => <CommitPanel />);
    await click("main.tex");
    await click("Discard changes…");
    await click("Discard changes");
    await waitFor(() => within(dialog()).getByText(/could not be kept in Project history/));
    expect(fakeDisk.files.get("main.tex")).toBe("edited");
  });

  it("warns that a file that is not text is gone for good", async () => {
    git.commits[0].files["fig.png"] = "\0old";
    fakeDisk.files.set("fig.png", "\0new");
    render(() => <CommitPanel />);
    await click("fig.png");
    await waitFor(() => within(dialog()).getByText(/not a text file/));
    await click("Discard changes…");
    expect(within(dialog()).getByRole("alert").textContent).toContain("You cannot undo this");
    await click("Discard changes");
    await waitFor(() => expect(fakeDisk.files.get("fig.png")).toBe("\0old"));
    expect(git.kept).toEqual([]);
  });

  it.each([
    ["is too long to compare", "[large]new"],
    ["has a replacement character in it", "copied from a PDF: \uFFFD"],
  ])("keeps a text that %s", async (_why, text) => {
    git.commits[0].files["data.csv"] = "old";
    fakeDisk.files.set("data.csv", text);
    render(() => <CommitPanel />);
    await click("data.csv");
    await click("Discard changes…");
    expect(within(dialog()).getByRole("alert").textContent).toContain("stays available");
    await click("Discard changes");
    await waitFor(() => expect(fakeDisk.files.get("data.csv")).toBe("old"));
    expect(git.kept).toEqual([["data.csv", text]]);
  });

  it.each(["[latin1]", "[large][latin1]"])(
    "warns about text in an encoding that Project history cannot keep: %s",
    async (text) => {
      git.cannotKeep = true;
      git.commits[0].files["old.tex"] = `${text}a`;
      fakeDisk.files.set("old.tex", `${text}b`);
      render(() => <CommitPanel />);
      await click("old.tex");
      await click("Discard changes…");
      expect(within(dialog()).getByRole("alert").textContent).toContain("You cannot undo this");
      await click("Discard changes");
      await waitFor(() => expect(fakeDisk.files.get("old.tex")).toBe(`${text}a`));
    },
  );

  it("does not call two texts the same when it cannot tell", async () => {
    git.commits[0].files["old.tex"] = "[latin1]\u00e9";
    fakeDisk.files.set("old.tex", "[latin1]\u00e8");
    render(() => <CommitPanel />);
    await click("old.tex");
    await screen.findByText(/look the same here/);
    expect(screen.queryByText("Both have the same text.")).toBeNull();
  });

  it("does not call a file new when only its deletion is staged", async () => {
    git.stagedDeleted.add("main.tex");
    render(() => <CommitPanel />);
    const rows = await screen.findAllByTitle("Show what changed in main.tex");
    fireEvent.click(rows[rows.length - 1]);
    await screen.findByText(/Its deletion is staged/);
    await click("Delete file…");
    const text = within(dialog()).getByRole("alert").textContent;
    expect(text).not.toContain("No commit has this file");
    expect(text).toContain("trash");
  });

  it("brings a deleted file back, and moves a new one to the trash", async () => {
    fakeDisk.files.delete("main.tex");
    fakeDisk.files.set("draft.tex", "new file");
    await open("draft.tex");
    render(() => <CommitPanel />);
    await click("main.tex");
    await click("Bring the file back");
    await waitFor(() => expect(fakeDisk.files.get("main.tex")).toBe("third"));

    await click("draft.tex");
    await click("Delete file…");
    expect(fakeDisk.files.has("draft.tex")).toBe(true);
    await click("Move to trash");
    await waitFor(() => expect(fakeDisk.files.has("draft.tex")).toBe(false));
    expect(tab("draft.tex")).toBeUndefined();
  });
});

// Opening a file from the file manager can open its project over a window.
describe("another project opens", () => {
  const openOther = () => setProject({ ...projectA, rootPath: "/B", name: "B" });

  it("closes the question about a file of the one before", async () => {
    fakeDisk.files.set("draft.tex", "new file");
    render(() => <CommitPanel />);
    await click("draft.tex");
    await click("Delete file…");
    openOther();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("closes the question about a new branch", async () => {
    render(() => <CommitPanel />);
    await press(/Switch or create a branch/);
    await press("New branch…", "menuitem");
    await screen.findByLabelText("Branch name");
    openOther();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
});

describe("the history of the branch", () => {
  it("shows what a commit says and changed, and brings one file back", async () => {
    await inHistory();
    await click(/Rework the start/);
    await screen.findByText("The referee asked for it.");
    await click(/^main\.tex, /);
    expect(await compared("removed")).toContain("first");

    await click("Restore this version…");
    // Now against the text that would be replaced.
    await waitFor(() => within(dialog()).getByText("Only in your current text"));
    expect(await compared("added")).toContain("third");
    expect(fakeDisk.files.get("main.tex")).toBe("third");
    await click("Restore this version");

    await waitFor(() => expect(tab("main.tex")?.content).toBe("second"));
    expect(fakeDisk.files.get("main.tex")).toBe("second");
    expect(git.kept).toEqual([["main.tex", "third"]]);
  });

  it("brings back a file that a commit deleted", async () => {
    await inHistory();
    await click(/Drop the notes/);
    await click(/^notes\.tex, /);
    await click("Restore this version…");
    await waitFor(() => within(dialog()).getByText(/does not have this file now/));
    await click("Restore this version");
    await waitFor(() => expect(fakeDisk.files.get("notes.tex")).toBe("notes"));
  });

  it("offers to restore a text that only seems to be the same", async () => {
    git.commits[0].files["old.tex"] = "[latin1]\u00e9";
    fakeDisk.files.set("old.tex", "[latin1]\u00e8");
    await inHistory();
    await click(/Drop the notes/);
    await click(/^old\.tex, /);
    await click("Restore this version…");
    await click("Restore this version");
    await waitFor(() => expect(fakeDisk.files.get("old.tex")).toBe("[latin1]\u00e9"));
  });

  it("does not offer to restore what the file already says", async () => {
    await inHistory();
    await click(/Drop the notes/);
    await click(/^main\.tex, /);
    await click("Restore this version…");
    await waitFor(() => within(dialog()).getByText(/already has the text of this version/));
    expect(
      within(dialog()).getByRole<HTMLButtonElement>("button", { name: "Restore this version" })
        .disabled,
    ).toBe(true);
  });

  it("reads older commits on request, from the same starting point", async () => {
    git.commits = Array.from({ length: 70 }, (_, i) => ({
      oid: String(i).padStart(40, "0"),
      message: `commit ${70 - i}`,
      files: { "main.tex": "third" },
    }));
    await inHistory();
    await screen.findByText("commit 70");
    expect(screen.queryByText("commit 20")).toBeNull();
    await click("Show older commits");
    await screen.findByText("commit 1");
    expect(screen.queryByRole("button", { name: "Show older commits" })).toBeNull();
    const start = "0".padStart(40, "0");
    expect(git.logs).toEqual([
      { start, skip: 0, limit: 50 },
      { start, skip: 50, limit: 50 },
    ]);
  });

  it("starts over when the list of a new commit could not be read", async () => {
    await inHistory();
    await screen.findByText("Begin");
    git.logFails = true;
    git.commits.unshift({ oid: "d".repeat(40), message: "After lunch", files: { "main.tex": "third" } });
    // The panel looks at the repository every two seconds.
    await screen.findByText(/database is busy/, undefined, { timeout: 4000 });
    git.logFails = false;
    await click("Try again");
    await screen.findByText("After lunch");
    const rows = within(screen.getByRole("list", { name: "Commits" })).getAllByRole("listitem");
    expect(rows.map((row) => row.querySelector("button span span")!.textContent)).toEqual([
      "After lunch",
      "Drop the notes",
      "Rework the start",
      "Begin",
    ]);
  });
});

describe("branches", () => {
  const trigger = /Switch or create a branch/;

  it("shows the branch and how far it is from the remote", async () => {
    render(() => <CommitPanel />);
    expect((await screen.findByRole("button", { name: trigger })).textContent).toContain("main");
    expect(screen.getByText("2 commits to push · 1 commit to pull")).toBeTruthy();
  });

  it("saves open text, then shows the files of the other branch", async () => {
    git.commits[0].files["only-here.tex"] = "one";
    fakeDisk.files.set("only-here.tex", "one");
    await open("only-here.tex");
    updateFileContentByPath("/A/main.tex", "typed");
    let saved: string | undefined;
    git.other = {
      name: "review",
      get files() {
        saved ??= fakeDisk.files.get("main.tex");
        return { "main.tex": "reviewed" };
      },
    };
    render(() => <CommitPanel />);
    await press(trigger);
    await press(/^review/, "menuitemradio");

    await waitFor(() => expect(tab("main.tex")?.content).toBe("reviewed"));
    expect(saved).toBe("typed");
    // The other branch has it, so its tab goes without a question.
    expect(tab("only-here.tex")).toBeUndefined();
    await waitFor(() => expect(pendingToasts().at(-1)?.title).toBe("Switched to review"));
    expect(autosaveHeld()).toBe(false);
  });

  it("leaves everything as it is when the switch would lose changes", async () => {
    git.refuse = "Switching would overwrite changes that are not committed: main.tex.";
    updateFileContentByPath("/A/main.tex", "typed");
    render(() => <CommitPanel />);
    await press(trigger);
    await press(/^review/, "menuitemradio");
    expect((await screen.findByRole("alert")).textContent).toContain("main.tex");
    expect(tab("main.tex")?.content).toBe("typed");
    expect(git.branch).toBe("main");
  });

  it("creates one from a typed name, and says what is wrong with it", async () => {
    render(() => <CommitPanel />);
    await press(trigger);
    await press("New branch…", "menuitem");
    const field = await screen.findByLabelText("Branch name");
    fireEvent.input(field, { target: { value: "review" } });
    fireEvent.keyDown(field, { key: "Enter" });
    await waitFor(() => within(dialog()).getByText(/already a branch named/));

    fireEvent.input(field, { target: { value: " second draft " } });
    expect(within(dialog()).getByText("second-draft")).toBeTruthy();
    await click("Create branch");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(git.branch).toBe("second-draft");
  });
});
