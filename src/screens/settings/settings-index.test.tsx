import { MemoryRouter, Route, createMemoryHistory } from "@solidjs/router";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SpellDictionary } from "~/ipc";

const h = vi.hoisted(() => ({ tablet: false, narrow: false }));

vi.mock("~/ipc", async () => {
  const { ipcMock } = await import("~/test/ipc-mock");
  return ipcMock({
    isDesktop: () => !h.tablet,
    loadSettings: async () => Promise.reject(new Error("no settings in tests")),
    saveSettings: async () => undefined,
    detectTex: async () => ({ engines: [], anyLatexAvailable: false, tectonicBundled: true }),
    customThemesList: async () => ({
      themes: [{ id: "harbor", name: "Harbor", base: "dark", tokens: {} }],
      warnings: [],
    }),
    grammarListWords: async () => ["Typeward"],
    grammarClearIgnored: async () => undefined,
    GRAMMAR_DIALECTS: ["en-US", "en-GB"],
    spellDictionaries: async () =>
      ["cs", "de"].map(
        (id, i): SpellDictionary => ({
          id,
          name: id,
          license: "MPL-2.0",
          source: "LibreOffice",
          size: 1,
          installed: i === 0,
        }),
      ),
  });
});
vi.mock("~/lib/platform", async (original) => ({
  ...(await original<typeof import("~/lib/platform")>()),
  isTauriMobile: () => h.tablet,
  isMobilePlatform: () => h.tablet,
}));
vi.mock("~/stores/viewport-store", async (original) => ({
  ...(await original<typeof import("~/stores/viewport-store")>()),
  isTabletViewport: () => h.tablet || h.narrow,
}));
vi.mock("~/integrations/auth/credentials", () => ({
  credentialExists: async () => true,
  setCredential: async () => undefined,
  deleteCredential: async () => undefined,
}));
vi.mock("~/integrations/http", () => ({
  httpRequest: async () => ({ status: 200, headers: {}, body: '{"models":[{"name":"gemma3"}]}' }),
}));
vi.mock("@tauri-apps/api/app", () => ({ getVersion: async () => "1.2.3" }));
vi.mock("~/components/layout/TopBar", () => ({ TopBar: () => null }));

const { default: SettingsScreen } = await import("./SettingsScreen");
const { SECTIONS, SETTINGS, rowAbove, searchSettings, sectionsHere, settingsHere } = await import(
  "./settings-index"
);
const { openSettings } = await import("~/commands/actions");
const nav = await import("~/stores/nav-store");

const store = await import("~/stores/settings-store");
const themes = await import("~/themes/theme-store");
const ui = await import("~/stores/ui-store");

function show(at?: Parameters<typeof openSettings>[0]) {
  if (at) nav.setSettingsSectionIntent(at);
  const history = createMemoryHistory();
  history.set({ value: "/settings" });
  render(() => (
    <MemoryRouter history={history}>
      <Route path="/settings" component={SettingsScreen} />
      <Route path="*" component={() => <p>elsewhere</p>} />
    </MemoryRouter>
  ));
  return history;
}
const settle = () => new Promise((r) => setTimeout(r, 30));

const CONTROLS = 'button, input, select, textarea, a[href], [role="slider"], [role="button"]';
const ROLES = [
  "button",
  "checkbox",
  "combobox",
  "link",
  "radio",
  "searchbox",
  "slider",
  "spinbutton",
  "switch",
  "textbox",
];
const isHidden = (el: Element) => el.closest('[aria-hidden="true"], [hidden]') !== null;
const panel = () => document.querySelector<HTMLElement>("[data-settings-panel]")!;
const marked = () => document.querySelector("[data-found]");

/** Switches on whatever has settings of its own that only then show. */
function everythingOn() {
  const s = store.integrationsSettings();
  store.setIntegrationsSettings({
    ...s,
    grammar: { ...s.grammar, enabled: true },
    ai: { ...s.ai, enabled: true },
  });
  ui.setCustomThemesEnabled(true);
  themes.setAccent("emerald-teal");
}
function everythingOff() {
  const s = store.integrationsSettings();
  store.setIntegrationsSettings({
    ...s,
    grammar: { ...s.grammar, enabled: false },
    ai: { ...s.ai, enabled: false },
  });
  ui.setCustomThemesEnabled(false);
  ui.setAnimations(false);
  ui.setAccentGradient(false);
}

beforeEach(() => {
  localStorage.clear();
  h.tablet = false;
  h.narrow = false;
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  cleanup();
  nav.setPreviousRoute(null);
});

describe.each([
  ["a desktop", false],
  ["a tablet", true],
])("the index of settings on %s", (_, tablet) => {
  describe.each([
    ["everything switched on", everythingOn],
    ["everything switched off", everythingOff],
  ])("with %s", (_, prepare) => {
    beforeEach(() => {
      h.tablet = tablet;
      store.setCompileEngine(tablet ? "texlive-wasm" : "tectonic");
      prepare();
    });

    it("has every control on screen, and each has a name", async () => {
      const problems: string[] = [];
      for (const section of sectionsHere()) {
        show(section);
        await settle();
        const controls = [...panel().querySelectorAll(CONTROLS)].filter((el) => !isHidden(el));
        const named = new Set([
          ...ROLES.flatMap((role) => within(panel()).queryAllByRole(role, { name: /\S/ })),
          // A password field has no role to ask for.
          ...within(panel()).queryAllByLabelText(/\S/, { selector: "input[type=password]" }),
        ]);
        for (const el of controls) {
          const what = `${section}: ${el.outerHTML.slice(0, 120)}`;
          if (!named.has(el as HTMLElement)) problems.push(`no name, ${what}`);
          if (el.closest("[data-section-link]")) continue;
          const id = el.closest("[data-setting]")?.getAttribute("data-setting");
          if (!id) problems.push(`not in the index, ${what}`);
          else if (SETTINGS[id as keyof typeof SETTINGS]?.section !== section) {
            problems.push(`"${id}" is listed under another section, ${what}`);
          }
        }
        cleanup();
      }
      expect(problems).toEqual([]);
    });

    // The real control of a switch is invisible and absolute. When it is placed
    // by something around the panel, Tab scrolls the whole screen away.
    it("keeps the hidden control of a switch in its row", async () => {
      const loose: string[] = [];
      for (const section of sectionsHere()) {
        show(section);
        await settle();
        for (const input of panel().querySelectorAll("input.sr-only")) {
          const row = input.closest("[data-setting]");
          if (!row?.contains(input.closest(".relative"))) loose.push(`${section}: ${input.id}`);
        }
        cleanup();
      }
      expect(loose).toEqual([]);
    });

    it("leads to a row that is there", async () => {
      const missing: string[] = [];
      for (const section of sectionsHere()) {
        show(section);
        await settle();
        const shown = new Set(
          [...panel().querySelectorAll("[data-setting]")].map((el) =>
            el.getAttribute("data-setting"),
          ),
        );
        for (const id of settingsHere().filter((s) => SETTINGS[s].section === section)) {
          const above = rowAbove(id);
          if (!shown.has(id) && !(above && shown.has(above))) missing.push(id);
        }
        cleanup();
      }
      expect(missing).toEqual([]);
    });
  });
});

describe("finding a setting", () => {
  it.each([
    ["dark mode", "theme"],
    ["night", "theme"],
    ["word wrap", "line-wrap"],
    ["indent", "tab-size"],
    ["vim", "keybindings"],
    ["auto-compile on save", "auto-compile"],
    ["tectonic", "latex-engine"],
    ["dictionary", "personal-dictionary"],
    ["grammar", "int-grammar"],
    ["cloud", "int-cloud"],
    ["font", "font-size"],
    ["pdf zoom", "pdf-zoom"],
    ["reset", "reset"],
    ["help", "documentation"],
    ["changelog", "whats-new"],
    ["privacy", "privacy-policy"],
    ["license", "licenses"],
  ])("%s", (query, id) => {
    expect(searchSettings(query)[0]?.id).toBe(id);
  });

  it("puts what is called exactly that first", () => {
    for (const id of settingsHere()) {
      const { label } = SETTINGS[id];
      expect(searchSettings(label)[0]?.label, label).toBe(label);
    }
  });

  it("does not find something for anything", () => {
    expect(searchSettings("xyzzy")).toEqual([]);
    expect(searchSettings("  ")).toEqual([]);
  });

  const type = (value: string) =>
    fireEvent.input(screen.getByLabelText("Search settings"), { target: { value } });

  it("shows the row, focuses it and marks it for a moment", async () => {
    show("appearance");
    type("autosave del");
    const hit = screen.getByRole("button", { name: /^Autosave delay/ });
    expect(hit.textContent).toContain("Editor");
    fireEvent.click(hit);

    await waitFor(() => expect(marked()?.getAttribute("data-setting")).toBe("autosave-delay"));
    expect(document.activeElement).toBe(
      within(panel()).getByRole("button", { name: /^Autosave delay/ }),
    );
    await waitFor(() => expect(marked()).toBeNull(), { timeout: 4000 });
  });

  it("scrolls the panel to the row, and nothing around the panel", async () => {
    show("editor");
    await settle();
    const row = document.querySelector<HTMLElement>('[data-setting="autosave-delay"]')!;
    row.getBoundingClientRect = () => new DOMRect(0, 900, 600, 70);
    panel().getBoundingClientRect = () => new DOMRect(0, 100, 600, 400);
    type("autosave del");
    fireEvent.click(screen.getByRole("button", { name: /^Autosave delay\s*Editor/ }));
    await waitFor(() => expect(marked()).toBe(row));
    expect(panel().scrollTop).toBeGreaterThan(0);
    expect(Element.prototype.scrollIntoView).not.toHaveBeenCalled();
  });

  it("opens the first result with Enter, and goes through them with the arrows", async () => {
    show("appearance");
    type("autosave del");
    const field = screen.getByLabelText("Search settings");
    field.focus();
    fireEvent.keyDown(field, { key: "ArrowDown" });
    expect(document.activeElement?.textContent).toContain("Autosave delay");
    fireEvent.keyDown(field, { key: "Enter" });
    await waitFor(() => expect(marked()?.getAttribute("data-setting")).toBe("autosave-delay"));
  });

  it("leads to the switch that brings a hidden row up", async () => {
    everythingOff();
    show("appearance");
    type("ollama");
    fireEvent.click(screen.getByRole("button", { name: /^Ollama/ }));
    await waitFor(() => expect(marked()?.getAttribute("data-setting")).toBe("ai-assistant"));
  });

  it("finds a command by its name, also when the list is filtered", async () => {
    show("shortcuts");
    const filter = panel().querySelector<HTMLInputElement>('input[type="search"]')!;
    fireEvent.input(filter, { target: { value: "zoom" } });
    type("jump to pdf");
    fireEvent.click(screen.getByRole("button", { name: /^Jump to PDF/ }));
    await waitFor(() => expect(marked()?.textContent).toContain("Jump to PDF"));
    expect(filter.value).toBe("");
  });

  it("says when nothing matches", async () => {
    show("appearance");
    type("xyzzy");
    expect(screen.getByText('No setting matches "xyzzy".')).toBeTruthy();
  });
});

describe("opening the settings", () => {
  it("shows the section that was open last", async () => {
    show("snippets");
    await settle();
    cleanup();
    show();
    expect(screen.getByRole("button", { current: "page" }).textContent).toBe("Snippets");
  });

  it("starts with the appearance, also when the last one is gone", () => {
    localStorage.setItem("typeward.settings-section", "billing");
    show();
    expect(screen.getByRole("button", { current: "page" }).textContent).toBe("Appearance");
  });

  it("goes to one setting when it is asked for", async () => {
    show("english-variety");
    await waitFor(() =>
      expect(screen.getByRole("button", { current: "page" }).textContent).toBe(
        SECTIONS["int-grammar"].label,
      ),
    );
  });
});

describe("Escape", () => {
  const escape = (on: Element = document.activeElement ?? document.body) =>
    fireEvent.keyDown(on, { key: "Escape" });

  beforeEach(() => nav.setPreviousRoute("/editor?path=/thesis"));

  it("goes back to where the user came from", async () => {
    const history = show("editor");
    escape(document.body);
    await waitFor(() => expect(history.get()).toBe("/editor?path=/thesis"));
  });

  it("clears the search first", async () => {
    const history = show("editor");
    const field = screen.getByLabelText<HTMLInputElement>("Search settings");
    fireEvent.input(field, { target: { value: "font" } });
    escape(field);
    expect(field.value).toBe("");
    expect(screen.queryByRole("button", { name: /^Font size\s*Editor/ })).toBeNull();
    expect(history.get()).toBe("/settings");
    escape(field);
    await waitFor(() => expect(history.get()).toBe("/editor?path=/thesis"));
  });

  it("closes an open list first", async () => {
    const history = show("editor");
    const size = [...panel().querySelectorAll<HTMLElement>('[aria-haspopup="listbox"]')][0];
    size.focus();
    fireEvent.keyDown(size, { key: "Enter" });
    await screen.findByRole("listbox");
    escape();
    await waitFor(() => expect(size.getAttribute("aria-expanded")).toBe("false"));
    expect(history.get()).toBe("/settings");
  });

  it("keeps what was typed in a field", async () => {
    const history = show("profile");
    const field = await screen.findByLabelText<HTMLInputElement>(/^Display name/);
    field.focus();
    fireEvent.input(field, { target: { value: "Ada" } });
    escape(field);
    expect(store.profile().displayName).toBe("Ada");
    expect(history.get()).toBe("/settings");
  });

  it("goes from a section to the list on a tablet, and then back", async () => {
    h.narrow = true;
    const history = show("editor");
    expect(screen.queryByLabelText("Search settings")).toBeNull();
    escape(document.body);
    expect(screen.getByLabelText("Search settings")).toBeTruthy();
    expect(history.get()).toBe("/settings");
    escape(document.body);
    await waitFor(() => expect(history.get()).toBe("/editor?path=/thesis"));
  });
});
