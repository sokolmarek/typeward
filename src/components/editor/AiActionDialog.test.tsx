import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { EditorView } from "@codemirror/view";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { requestAiAction_, setRequestAiAction } from "~/commands/palette-store";
import { runAiAction } from "~/integrations/ai/actions";
import type { ChatChunk, ChatOptions } from "~/integrations/types";
import { openFile, resetTabs } from "~/stores/editor-store";
import { setActiveEditorView } from "~/stores/editor-view-store";
import { integrationsSettings, setIntegrationsSettings } from "~/stores/settings-store";
import { AiActionDialog } from "./AiActionDialog";

const { openUrl } = vi.hoisted(() => ({ openUrl: vi.fn(async () => {}) }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl }));

const ai = vi.hoisted(() => ({
  models: async () => [{ id: "m", displayName: "m", supportsStreaming: true }],
  chat: null as null | ((opts: ChatOptions) => AsyncIterable<ChatChunk>),
}));

vi.mock("~/ipc", async () => (await import("~/test/ipc-mock")).ipcMock({ saveSettings: async () => undefined }));
vi.mock("~/integrations/ai/registry", () => ({
  activeProviderId: () => "ollama",
  activeProvider: () => ({
    id: "ollama",
    models: () => ai.models(),
    chat: (_: unknown, opts: ChatOptions) => ai.chat!(opts),
  }),
}));

// jsdom has no layout, and scrolling to the cursor asks for some.
Range.prototype.getClientRects = () => [] as unknown as DOMRectList;

const reply = (...chunks: ChatChunk[]) => {
  ai.chat = async function* () {
    yield* chunks;
    yield { delta: "", done: true };
  };
};

/** An open file with `selected` selected in it (or the cursor after `selected`). */
function edit(doc: string, selected: string, cursor = false): EditorView {
  openFile({ path: "/p/a.tex", relPath: "a.tex", content: doc, dirty: false });
  const from = doc.indexOf(selected);
  const to = from + selected.length;
  const view = new EditorView({ doc, selection: { anchor: cursor ? to : from, head: to } });
  setActiveEditorView(view);
  return view;
}

const button = (name: string) => screen.findByRole("button", { name }) as Promise<HTMLButtonElement>;

describe("AiActionDialog", () => {
  const models = ai.models;

  beforeEach(() => {
    resetTabs();
    setActiveEditorView(null);
    const settings = integrationsSettings();
    setIntegrationsSettings({ ...settings, ai: { ...settings.ai, enabled: true } });
    render(() => <AiActionDialog />);
  });

  afterEach(() => {
    setRequestAiAction(null);
    ai.models = models;
  });

  it("replaces the selection and keeps the line break after it", async () => {
    const view = edit("Old text.\nNext line.\n", "Old text.\n");
    reply({ delta: "```latex\nNew " }, { delta: "text.\n```" });
    runAiAction("ai.rewrite");
    fireEvent.click(await button("Replace"));
    expect(view.state.doc.toString()).toBe("New text.\nNext line.\n");
    expect(requestAiAction_()).toBeNull();
  });

  it("inserts below the line and never into the middle of it", async () => {
    const view = edit("One two three.\nNext line.\n", "two");
    reply({ delta: "2" });
    runAiAction("ai.rewrite");
    fireEvent.click(await button("Insert below"));
    expect(view.state.doc.toString()).toBe("One two three.\n2\nNext line.\n");
  });

  it("continues where the cursor was, wherever it is now", async () => {
    const view = edit("First.\nThe results show\nLast.\n", "show", true);
    reply({ delta: "that it works." });
    runAiAction("ai.continueWriting");
    const insert = await button("Insert at cursor");
    view.dispatch({
      changes: { from: 0, to: 0, insert: "New first line.\n" },
      selection: { anchor: 0, head: 9 },
    });
    fireEvent.click(insert);
    expect(view.state.doc.toString()).toBe(
      "New first line.\nFirst.\nThe results show that it works.\nLast.\n",
    );
  });

  it("does not glue the new sentence to the one after the cursor", async () => {
    const view = edit("First. Last.\n", "First. ", true);
    reply({ delta: "Second." });
    runAiAction("ai.continueWriting");
    fireEvent.click(await button("Insert at cursor"));
    expect(view.state.doc.toString()).toBe("First. Second. Last.\n");
  });

  it("continues after a selection instead of replacing it", async () => {
    const view = edit("It works.\n", "It works.");
    reply({ delta: "Mostly." });
    runAiAction("ai.continueWriting");
    fireEvent.click(await button("Insert at cursor"));
    expect(view.state.doc.toString()).toBe("It works. Mostly.\n");
  });

  it("touches neither another file nor a passage that has changed", async () => {
    const view = edit("Old text.\n", "Old text.");
    reply({ delta: "New text." });
    runAiAction("ai.rewrite");
    fireEvent.click(await button("Copy"));

    view.dispatch({ changes: { from: 0, to: 3, insert: "Other" } });
    fireEvent.click(await button("Replace"));
    fireEvent.click(await button("Insert below"));
    expect(view.state.doc.toString()).toBe("Other text.\n");

    const other = new EditorView({ doc: "Old text.\n" });
    openFile({ path: "/p/b.tex", relPath: "b.tex", content: "Old text.\n", dirty: false });
    setActiveEditorView(other);
    await waitFor(async () => expect((await button("Replace")).disabled).toBe(true));
    expect((await button("Insert below")).disabled).toBe(true);
    expect(screen.getByText(/passage has changed/)).toBeTruthy();
    expect(other.state.doc.toString()).toBe("Old text.\n");
  });

  it("does not replace the selection with a reply that was cut off", async () => {
    const view = edit("A long passage.\n", "A long passage.");
    reply({ delta: "A long" }, { delta: "", cutOff: true });
    runAiAction("ai.fixGrammar");
    const replace = await button("Replace");
    expect(replace.disabled).toBe(true);
    expect(screen.getByText(/reached its length limit/)).toBeTruthy();
    fireEvent.click(replace);
    expect(view.state.doc.toString()).toBe("A long passage.\n");
  });

  it("does not replace the selection with a reply that failed", async () => {
    edit("A long passage.\n", "A long passage.");
    ai.chat = async function* () {
      yield { delta: "A long" };
      throw new Error("Overloaded");
    };
    runAiAction("ai.fixGrammar");
    expect((await button("Replace")).disabled).toBe(true);
    expect(screen.getByRole("alert").textContent).toBe("Overloaded");
  });

  it("stops at once and does not replace the selection with half a reply", async () => {
    edit("A long passage.\n", "A long passage.");
    ai.chat = async function* (opts) {
      yield { delta: "A long" };
      await new Promise<void>((resolve) => {
        opts.signal?.addEventListener("abort", () => resolve());
      });
    };
    runAiAction("ai.fixGrammar");
    await screen.findByText("A long");
    fireEvent.click(await button("Stop"));
    expect((await button("Replace")).disabled).toBe(true);
    expect(screen.getByText(/You stopped this reply/)).toBeTruthy();
  });

  it("says that a reply can be wrong, and reports it without a word of it in the address", async () => {
    edit("Old text.\n", "Old text.");
    reply({ delta: "New text." });
    runAiAction("ai.rewrite");
    const report = await button("Report this answer");
    expect(screen.getByText("Answers are made by a model and can be wrong.")).toBeTruthy();
    expect(openUrl).not.toHaveBeenCalled();
    fireEvent.click(report);
    expect(openUrl.mock.calls).toEqual([["https://github.com/sokolmarek/typeward/issues/new"]]);
    expect(requestAiAction_()).not.toBeNull();
  });

  it("stops while the provider has not even named its models", async () => {
    edit("A long passage.\n", "A long passage.");
    ai.models = () => new Promise(() => undefined);
    runAiAction("ai.fixGrammar");
    fireEvent.click(await button("Stop"));
    expect(await screen.findByText("Stopped before anything came back.")).toBeTruthy();
  });

  it("keeps the draft while there is no file to insert it into", async () => {
    setRequestAiAction({
      actionId: "ai.continueWriting",
      kind: "continue",
      label: "Continue writing",
      messages: [],
      snapshot: { path: "/p/a.tex", doc: "", from: 0, to: 0, text: "" },
      presetResult: "A new sentence.",
      generation: -1,
    });
    fireEvent.click(await button("Insert at cursor"));
    expect(requestAiAction_()).not.toBeNull();

    const view = edit("", "");
    fireEvent.click(await button("Insert at cursor"));
    expect(view.state.doc.toString()).toBe("A new sentence.");
    expect(requestAiAction_()).toBeNull();
  });
});
