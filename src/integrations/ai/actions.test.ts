import { EditorView } from "@codemirror/view";
import { describe, expect, it, vi } from "vitest";
import { requestAiAction_, setRequestAiAction } from "~/commands/palette-store";
import { pendingToasts } from "~/lib/toast";
import { chatDraft, setChatDraft } from "~/stores/ai-chat-store";
import { openFile } from "~/stores/editor-store";
import { setActiveEditorView } from "~/stores/editor-view-store";
import { integrationsSettings, setIntegrationsSettings } from "~/stores/settings-store";
import { runAiAction } from "./actions";
import { SELECTION_CAP } from "./context";

vi.mock("~/ipc", async () => (await import("~/test/ipc-mock")).ipcMock({ saveSettings: async () => undefined }));

describe("asking about the selection", () => {
  it("keeps the question that is already written", () => {
    const settings = integrationsSettings();
    setIntegrationsSettings({ ...settings, ai: { ...settings.ai, enabled: true } });
    openFile({ path: "/p/b.tex", relPath: "b.tex", content: "One. Two.", dirty: false });
    const view = new EditorView({ doc: "One. Two.", selection: { anchor: 0, head: 4 } });
    setActiveEditorView(view);
    setChatDraft("Is this right?");
    runAiAction("ai.askSelection");
    expect(chatDraft()).toMatch(/^Is this right\?\n\n[\s\S]*One\./);
    setChatDraft("");
  });
});

describe("an AI action on the selection", () => {
  it("is refused when only part of the selection could be sent", () => {
    const settings = integrationsSettings();
    setIntegrationsSettings({ ...settings, ai: { ...settings.ai, enabled: true } });
    const doc = "a".repeat(SELECTION_CAP + 1);
    openFile({ path: "/p/a.tex", relPath: "a.tex", content: doc, dirty: false });
    const view = new EditorView({ doc, selection: { anchor: 0, head: doc.length } });
    setActiveEditorView(view);
    const before = pendingToasts().length;

    for (const id of ["ai.fixGrammar", "ai.explain", "ai.askSelection"] as const) {
      runAiAction(id);
    }
    expect(requestAiAction_()).toBeNull();
    expect(chatDraft()).toBe("");
    expect(new Set(pendingToasts().slice(before).map((t) => t.title))).toEqual(
      new Set(["The selection is too long"]),
    );

    view.dispatch({ selection: { anchor: 0, head: SELECTION_CAP } });
    runAiAction("ai.fixGrammar");
    expect(requestAiAction_()?.snapshot.text).toHaveLength(SELECTION_CAP);
    setRequestAiAction(null);
  });
});
