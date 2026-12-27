import { EditorView } from "@codemirror/view";
import { cleanup, render, waitFor } from "@solidjs/testing-library";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runAiAction } from "~/integrations/ai/actions";
import { openFile } from "~/stores/editor-store";
import { setActiveEditorView } from "~/stores/editor-view-store";
import { integrationsSettings, setIntegrationsSettings } from "~/stores/settings-store";
import { AiView } from "./AiView";

vi.mock("~/ipc", async () =>
  (await import("~/test/ipc-mock")).ipcMock({
    loadSettings: async () => {
      throw new Error("no settings in tests");
    },
    saveSettings: async () => undefined,
  }),
);
vi.mock("~/integrations/ai/registry", () => ({
  activeProviderId: () => "ollama",
  activeProvider: () => ({
    id: "ollama",
    displayName: "Ollama (local)",
    models: async () => [{ id: "m", displayName: "m", supportsStreaming: true }],
  }),
}));
vi.mock("~/integrations/ai/capabilities", () => ({ modelSupportsImages: async () => false }));

describe("the composer", () => {
  afterEach(cleanup);

  it("has the focus after asking about the selection, so typing does not replace it", async () => {
    const settings = integrationsSettings();
    setIntegrationsSettings({ ...settings, ai: { ...settings.ai, enabled: true } });
    openFile({ path: "/p/a.tex", relPath: "a.tex", content: "One. Two.", dirty: false });
    const view = new EditorView({
      doc: "One. Two.",
      selection: { anchor: 0, head: 4 },
      parent: document.body,
    });
    setActiveEditorView(view);
    const { getByPlaceholderText } = render(() => <AiView />);
    view.focus();

    runAiAction("ai.askSelection");
    // The menu that started the action hands the focus back.
    view.focus();
    const composer = getByPlaceholderText("Ask the assistant…") as HTMLTextAreaElement;
    await waitFor(() => expect(document.activeElement).toBe(composer));
    expect(composer.value).toBe("> One.\n\n");
    expect(composer.selectionStart).toBe(composer.value.length);
    view.destroy();
  });
});
