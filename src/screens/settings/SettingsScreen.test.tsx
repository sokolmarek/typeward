import { MemoryRouter, Route } from "@solidjs/router";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Project } from "~/adapters/types";
import type { AppSettings } from "~/ipc";

const h = vi.hoisted(() => ({
  /** settings.json, and whether another program is holding it. */
  file: null as unknown,
  locked: true,
  disk: new Map<string, string>(),
  servers: 0,
  /** What the reset found when it ran. */
  atReset: null as null | { text: string | undefined; servers: number },
}));

vi.mock("~/ipc", async () => {
  const { ipcMock } = await import("~/test/ipc-mock");
  return ipcMock({
    loadSettings: vi.fn(async () => {
      if (h.locked) throw "The process cannot access the file (os error 32)";
      return h.file as AppSettings;
    }),
    saveSettings: vi.fn(async (s: AppSettings) => {
      h.file = JSON.parse(JSON.stringify(s));
    }),
    resetSettings: vi.fn(async () => {
      h.atReset = { text: h.disk.get("/A/main.tex"), servers: h.servers };
    }),
    openProject: vi.fn(
      async (rootPath: string) =>
        ({ rootPath, rootFile: "main.tex", format: "latex", name: "A" }) as Project,
    ),
    readProjectTextFile: vi.fn(
      async (root: string, rel: string) =>
        h.disk.get(`${root}/${rel}`) ?? Promise.reject("os error 2"),
    ),
    writeProjectTextFile: vi.fn(async (root: string, rel: string, text: string) => {
      h.disk.set(`${root}/${rel}`, text);
    }),
    clearSnapshot: vi.fn(async () => undefined),
    listOrphanSnapshots: vi.fn(async () => []),
    listReviewShards: vi.fn(async () => []),
    touchProjectOpened: vi.fn(async () => undefined as never),
    probeLastBuildOutput: vi.fn(async () => null),
    historyRecord: vi.fn(async () => true),
    indexProject: vi.fn(async () => ({ labels: [], citations: [], truncated: false })),
    unindexProject: vi.fn(async () => undefined),
    spellDictionaries: vi.fn(async () => []),
    grammarListWords: vi.fn(async () => Promise.reject("dictionary.txt is not in UTF-8.")),
    GRAMMAR_DIALECTS: ["en-US", "en-GB"],
  });
});
vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: vi.fn(async () => "C:/Users/me/Documents/New folder"),
  ask: vi.fn(async () => true),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("~/integrations/cloud/init", () => ({ notifyLocalSave: vi.fn() }));
vi.mock("~/stores/lsp-store", () => ({
  startSession: vi.fn(async () => {
    h.servers++;
  }),
  stopAllSessions: vi.fn(async () => {
    h.servers = 0;
  }),
}));
vi.mock("~/stores/watcher-store", () => ({ startWatching: vi.fn(), stopWatching: vi.fn() }));
vi.mock("~/components/layout/TopBar", () => ({ TopBar: () => null }));

const until = (check: () => void) => vi.waitFor(check, { timeout: 4_000, interval: 10 });

// The settings store only treats a failed load as a failure inside Tauri.
(window as Window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {
  invoke: () => Promise.reject(new Error("not stubbed")),
};

const { default: SettingsScreen } = await import("./SettingsScreen");
const { openProject, tabsReady, unsavedPrompt } = await import("~/lib/open-project");
const { pendingToasts } = await import("~/lib/toast");
const { activeFile, project, updateFileContentByPath } = await import("~/stores/editor-store");
const { setSettingsSectionIntent } = await import("~/stores/nav-store");
const store = await import("~/stores/settings-store");
const { goBack } = await import("~/lib/android-shell");
const { setNavigator } = await import("~/commands/palette-store");

const show = (section: string) => {
  setSettingsSectionIntent(section);
  render(() => (
    <MemoryRouter>
      <Route path="/" component={SettingsScreen} />
    </MemoryRouter>
  ));
};
const saved = () => h.file as AppSettings;

beforeEach(async () => {
  h.locked = true;
  h.file = {
    ...store.buildSettings(),
    onboarded: true,
    projectsRoot: "C:/Users/me/Documents/Thesis",
  };
  await until(() => expect(store.settingsLoaded()).toBe(true));
});
afterEach(cleanup);

describe("choosing another projects folder", () => {
  it("leaves settings.json alone while the saved settings have not loaded", async () => {
    expect(store.settingsLoadFailed()).toBe(true);
    const before = JSON.stringify(h.file);
    // The other program lets go of the file, so a write would succeed now.
    h.locked = false;

    show("projects-files");
    fireEvent.click(await screen.findByText("Change…"));
    await until(() =>
      expect(pendingToasts().at(-1)?.title).toBe("Couldn't change the projects folder"),
    );
    expect(JSON.stringify(h.file)).toBe(before);
  });

  it("works once they have, and keeps everything else in the file", async () => {
    h.locked = false;
    pendingToasts()
      .flatMap((t) => t.actions ?? [])
      .find((a) => a.label === "Retry")!
      .run();
    await until(() => expect(store.settingsLoadFailed()).toBe(false));

    show("projects-files");
    fireEvent.click(await screen.findByText("Change…"));
    await until(() => expect(saved().projectsRoot).toBe("C:/Users/me/Documents/New folder"));
    expect(saved().onboarded).toBe(true);
    expect(store.projectsRoot()).toBe("C:/Users/me/Documents/New folder");
  });
});

// The page reloads afterwards, which takes everything that is only in memory
// with it, but not the processes that Rust runs for the page.
describe("resetting the app while a project is open", () => {
  const press = async () => {
    show("reset");
    fireEvent.click(await screen.findByText("Reset"));
  };

  beforeEach(async () => {
    h.atReset = null;
    h.disk.set("/A/main.tex", "on disk");
    store.setEditorSettings((s) => ({ ...s, autosaveEnabled: false }));
    await openProject("/A");
    await until(() => expect(tabsReady()).toBe(true));
    updateFileContentByPath("/A/main.tex", "typed");
  });

  it("does nothing when the user would rather go on editing", async () => {
    await press();
    await until(() => expect(unsavedPrompt()?.files).toEqual(["main.tex"]));
    unsavedPrompt()!.answer("cancel");
    await new Promise((r) => setTimeout(r, 20));
    expect(h.atReset).toBeNull();
    expect(activeFile()).toMatchObject({ content: "typed", dirty: true });
  });

  it("saves the text and stops the language server first", async () => {
    await press();
    await until(() => expect(unsavedPrompt()).not.toBeNull());
    unsavedPrompt()!.answer("save");
    await until(() => expect(h.atReset).toEqual({ text: "typed", servers: 0 }));
    expect(project()).toBeNull();
  });
});

describe("a personal dictionary that cannot be read", () => {
  it("is not shown as an empty one without a word", async () => {
    const integrations = store.integrationsSettings();
    store.setIntegrationsSettings({
      ...integrations,
      grammar: { ...integrations.grammar, enabled: true },
    });
    show("int-grammar");
    await until(() =>
      expect(pendingToasts().at(-1)).toMatchObject({
        title: "Couldn't read your personal dictionary",
        description: "dictionary.txt is not in UTF-8.",
      }),
    );
  });
});

describe("the back gesture of Android in a field", () => {
  it("leaves the field first when something is in it", async () => {
    const gone = vi.fn();
    setNavigator(gone);
    show("profile");
    const name = await vi.waitFor(() => screen.getByLabelText<HTMLInputElement>("Display name"));
    fireEvent.input(name, { target: { value: "Ada" } });
    name.focus();
    goBack("/settings");
    expect(document.activeElement).not.toBe(name);
    expect(gone).not.toHaveBeenCalled();
    expect(name.isConnected).toBe(true);
  });
});
