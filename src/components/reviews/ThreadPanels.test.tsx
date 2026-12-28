import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Project } from "~/adapters/types";
import type { TodoItem } from "~/ipc";

// The panels and both stores are real; only the disk and the scan are not.
const h = vi.hoisted(() => ({
  scan: null as unknown as () => TodoItem[],
  setScan: null as unknown as (items: TodoItem[]) => void,
}));

vi.mock("~/ipc", async () => {
  const { ipcMock } = await import("~/test/ipc-mock");
  const { fakeDisk } = await import("~/test/fake-disk");
  return ipcMock({
    ...fakeDisk.ipc,
    listReviewShards: async () =>
      [...fakeDisk.files.keys()]
        .filter((p) => p.startsWith(".typeward/reviews/"))
        .map((p) => p.slice(".typeward/reviews/".length, -".json".length)),
  });
});
vi.mock("~/stores/todo-store", async () => {
  const { createSignal } = await import("solid-js");
  const [scan, setScan] = createSignal<TodoItem[]>([]);
  h.scan = scan;
  h.setScan = setScan;
  return { scannedTodos: scan };
});
vi.mock("~/stores/settings-store", () => ({
  profile: () => ({ displayName: "Me" }),
  profileLocalId: () => "meId",
}));

import { ReviewComposePopover } from "./ReviewComposePopover";
import { ReviewPanel } from "./ReviewPanel";
import { TodoPanel } from "~/components/editor/TodoPanel";
import { createThread } from "~/lib/reviews/types";
import { pendingToasts } from "~/lib/toast";
import { fakeDisk } from "~/test/fake-disk";
import {
  clearGotoSource,
  gotoSourceIntent,
  openFile,
  resetTabs,
  setProject,
  updateFileContentByPath,
} from "~/stores/editor-store";
import { setActiveEditorView } from "~/stores/editor-view-store";
import {
  addThread,
  allThreads,
  loadThreads,
  requestReviewCompose,
  resetThreads,
  updateThreadOffsets,
} from "~/stores/review-store";

const projectA: Project = { rootPath: "/A", rootFile: "main.tex", format: "latex", name: "A" };
const ME = { id: "meId", name: "Me" };
const MAIN = "one\ntwo\nthree\nfour\n";

const open = (relPath: string, content: string) =>
  openFile({ path: `/A/${relPath}`, relPath, content, dirty: false, baseHash: "h" });

const toast = () => pendingToasts().at(-1);

beforeEach(async () => {
  fakeDisk.reset();
  h.setScan([]);
  resetTabs();
  resetThreads();
  clearGotoSource();
  setActiveEditorView(null);
  setProject(projectA);
  open("main.tex", MAIN);
  await loadThreads();
});

describe("comments of every file", () => {
  it("open the file they belong to and show no line of another one", () => {
    addThread(createThread("chapters/results.tex", 9, 14, "yield", ME, "Units?"));
    addThread(createThread("main.tex", 8, 13, "three", ME, "Really?"));
    render(() => <ReviewPanel />);

    expect(screen.queryByText('"yield"')).toBeNull();
    const all = screen.getByRole("button", { name: "All files" });
    expect(all.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(all);
    expect(all.getAttribute("aria-pressed")).toBe("true");

    expect(screen.getByText("chapters/results.tex").textContent).toBe("chapters/results.tex");
    expect(screen.getByText(/^main\.tex/).textContent).toBe("main.tex:3");
    fireEvent.click(screen.getByText('"yield"'));
    expect(gotoSourceIntent()).toMatchObject({
      relPath: "chapters/results.tex",
      range: { from: 9, to: 14 },
    });
  });
});

describe.each([
  ["Review", "comment", () => <ReviewPanel />],
  ["TODO", "todo", () => <TodoPanel />],
] as const)("the %s panel", (_name, kind, panel) => {
  const add = (from: number, to: number, text: string) => {
    const thread = createThread("main.tex", from, to, text, ME, "Look here", kind);
    addThread(thread);
    return thread;
  };
  const toggle = () => screen.getByRole("button", { name: /^Replies and actions/ });

  it("keeps a half-typed reply and its focus while the comment moves", async () => {
    const thread = add(8, 13, "three");
    render(panel);
    expect(toggle().getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle());
    expect(toggle().getAttribute("aria-expanded")).toBe("true");
    const box = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Reply" });
    box.focus();
    fireEvent.input(box, { target: { value: "half a sen" } });

    updateFileContentByPath("/A/main.tex", `zero\n${MAIN}`);
    updateThreadOffsets("main.tex", [
      { id: thread.id, fromOffset: 13, toOffset: 18, anchorText: "three" },
    ]);
    h.setScan([{ file: "main.tex", line: 1, kind: "todo", text: "scan again" }]);

    expect(document.activeElement).toBe(box);
    expect(box.value).toBe("half a sen");
    expect(screen.getByText(/^main\.tex:4$/)).toBeTruthy();
  });

  it("keeps the reply when the panel is left and opened again", () => {
    add(8, 13, "three");
    const first = render(panel);
    fireEvent.click(toggle());
    fireEvent.input(screen.getByRole("textbox"), { target: { value: "half a sen" } });
    first.unmount();
    render(panel);
    fireEvent.click(toggle());
    expect(screen.getByRole<HTMLTextAreaElement>("textbox").value).toBe("half a sen");
  });

  it("offers to undo a deletion", () => {
    const thread = add(8, 13, "three");
    render(panel);
    fireEvent.click(toggle());
    fireEvent.click(screen.getByRole("button", { name: "Delete thread" }));
    expect(allThreads()).toEqual([]);
    toast()!.actions![0].run();
    expect(allThreads().map((t) => t.id)).toEqual([thread.id]);
  });

  it("says when the text of a thread is gone, and attaches it to a new selection", () => {
    add(8, 13, "three");
    render(panel);
    updateFileContentByPath("/A/main.tex", "one\ntwo\nfour\n");
    fireEvent.click(screen.getByText("(anchor lost) three"));
    expect(gotoSourceIntent()).toMatchObject({ relPath: "main.tex", range: undefined });

    fireEvent.click(toggle());
    fireEvent.click(screen.getByRole("button", { name: "Re-anchor" }));
    expect(toast()?.title).toBe("Select the new text first");

    const view = new EditorView({
      state: EditorState.create({
        doc: "one\ntwo\nfour\n",
        selection: { anchor: 8, head: 12 },
      }),
    });
    setActiveEditorView(view);
    fireEvent.click(screen.getByRole("button", { name: "Re-anchor" }));
    expect(allThreads()[0]).toMatchObject({ fromOffset: 8, toOffset: 12, anchorText: "four" });
    expect(screen.getByText('"four"')).toBeTruthy();
    view.destroy();
  });

  it("explains why nothing can be saved and takes no replies until it can", async () => {
    resetThreads();
    fakeDisk.files.set(".typeward/reviews/meId.json", "{ broken");
    await loadThreads();
    render(panel);
    expect(screen.getByRole("alert").textContent).toContain(".typeward/reviews/meId.json");
    expect(screen.queryByText(/^No (review threads|TODOs found)$/)).toBeNull();
    add(8, 13, "three");
    fireEvent.click(toggle());
    expect(screen.getByRole<HTMLTextAreaElement>("textbox").disabled).toBe(true);
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Delete thread" }).disabled).toBe(true);

    fakeDisk.files.set(".typeward/reviews/meId.json", '{"schema":1}');
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    // What was written meanwhile is still there.
    expect(allThreads()).toHaveLength(1);
    expect(screen.getByRole<HTMLTextAreaElement>("textbox").disabled).toBe(false);
  });
});

describe("the keys that send a comment", () => {
  // The shortcuts of the app listen on the window, and these keys compile there.
  const seen = vi.fn();
  beforeEach(() => {
    seen.mockClear();
    window.addEventListener("keydown", seen);
    return () => window.removeEventListener("keydown", seen);
  });

  it("send a reply and nothing else", () => {
    const thread = createThread("main.tex", 8, 13, "three", ME, "Look here");
    addThread(thread);
    render(() => <ReviewPanel />);
    fireEvent.click(screen.getByRole("button", { name: /^Replies and actions/ }));
    const box = screen.getByRole("textbox");
    fireEvent.input(box, { target: { value: "Done" } });
    fireEvent.keyDown(box, { key: "Enter", ctrlKey: true });
    expect(allThreads()[0].comments.map((c) => c.body)).toEqual(["Look here", "Done"]);
    expect(seen).not.toHaveBeenCalled();
  });

  it("add a new comment and nothing else", () => {
    const view = new EditorView({ parent: document.body, doc: MAIN });
    view.coordsAtPos = () => null;
    setActiveEditorView(view);
    render(() => <ReviewComposePopover />);
    requestReviewCompose({ kind: "comment", from: 8, to: 13, anchorText: "three" });
    const box = screen.getByPlaceholderText("Add a note…");
    fireEvent.input(box, { target: { value: "Look here" } });
    fireEvent.keyDown(box, { key: "Enter", ctrlKey: true });
    expect(allThreads().map((t) => t.anchorText)).toEqual(["three"]);
    expect(seen).not.toHaveBeenCalled();
    view.destroy();
  });
});

describe("the TODO panel", () => {
  it("can show its resolved entries when nothing else is left", () => {
    const thread = createThread("main.tex", 8, 13, "three", ME, "Look here", "todo");
    addThread({ ...thread, status: "resolved" });
    render(() => <TodoPanel />);
    fireEvent.click(screen.getByLabelText("Resolved"));
    expect(screen.getByText('"three"')).toBeTruthy();
  });
});
