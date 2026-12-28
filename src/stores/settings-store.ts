import { batch, createEffect, createRoot, createSignal } from "solid-js";
import type { ZoomMode } from "~/components/pdf/zoom";
import { isLanguageSetting, languageSetting, msg, setLanguage, t, tr } from "~/i18n";
import * as ipc from "~/ipc";
import { describeIpcError } from "~/lib/errors";
import { inBackground } from "~/lib/in-background";
import { applyInterfaceSize, scalesPage } from "~/lib/interface-size";
import { isTauriMobile } from "~/lib/platform";
import { recordError } from "~/lib/telemetry";
import { notifyError } from "~/lib/toast";
import { isPreviewWindow } from "~/lib/window-role";
import {
  ACCENTS,
  type Accent,
  THEME_SETTINGS,
  type ThemeSetting,
  accent,
  setAccent,
  setTheme,
  themeSetting,
} from "~/themes/theme-store";
import {
  accentGradient,
  activeCustomTheme,
  ambientLights,
  animations,
  centerSplit,
  type ConsolePosition,
  consolePosition,
  customThemesEnabled,
  type Density,
  density,
  type EditorLayout,
  editorLayout,
  glowEffects,
  setAccentGradient,
  setActiveCustomTheme,
  setAmbientLights,
  setAnimations,
  setCenterSplit,
  setConsolePosition,
  setCustomThemesEnabled,
  setDensity,
  setEditorLayout,
  setGlowEffects,
  setShowHiddenFiles,
  setSidebarPx,
  showHiddenFiles,
  sidebarPx,
} from "~/stores/ui-store";
import {
  coerceSpaceTint,
  dashboardEnabled,
  dashboardOrder,
  defaultSort,
  defaultView,
  enableSpaces,
  enableTags,
  notificationsPanelDefault,
  projectCardWords,
  type ProjectsSort,
  type ProjectsView,
  setDashboardEnabled,
  setDashboardOrder,
  setDefaultSort,
  setDefaultView,
  setEnableSpaces,
  setEnableTags,
  setNotificationsPanelDefault,
  setProjectCardWords,
  setSpaces,
  setStatsCards,
  setWidgetEnabled,
  spaces,
  statsCards,
  widgetEnabled,
} from "~/stores/workspace-store";
import {
  setShortcutOverrides,
  type ShortcutOverrides,
  shortcutOverrides,
  validOverrides,
} from "~/stores/shortcut-store";
import { isCoarsePointer } from "~/stores/viewport-store";

export type CompileEngine = "system-tex" | "tectonic" | "texlive-wasm";

/**
 * settings.json is an external boundary — values may predate the current
 * enum (removed themes, renamed sorts). An invalid value would otherwise be
 * applied verbatim AND re-persisted, making it sticky forever.
 */
export function validEnum<T extends string>(
  raw: string,
  allowed: readonly T[],
  fallback: T,
): T {
  return (allowed as readonly string[]).includes(raw) ? (raw as T) : fallback;
}

/** The engine a platform starts on. Tablets have no system TeX to fall back to. */
function defaultCompileEngine(): CompileEngine {
  return isTauriMobile() ? "texlive-wasm" : "system-tex";
}

/**
 * The WASM engine is the only one a tablet can run and the only one a desktop
 * cannot, so the platform decides first. Rust answers a missing settings.json
 * with the desktop defaults, which makes this the first-boot path on mobile too.
 */
function migrateCompileEngine(raw: string): CompileEngine {
  if (isTauriMobile()) return "texlive-wasm";
  return raw === "system-tex" || raw === "tectonic" ? raw : defaultCompileEngine();
}

export type LineHeightMode = "compact" | "normal" | "relaxed";

/** Source-pane keybinding engine; "none" = the standard CodeMirror bindings. */
export type EditorKeybindings = "none" | "vim" | "emacs";

export interface EditorSettings {
  autoCompile: boolean;
  keybindings: EditorKeybindings;
  lineWrap: boolean;
  fontSize: number;
  /** Pass -halt-on-error to latexmk/pdflatex (Tectonic always halts). */
  stopOnFirstError: boolean;
  lineNumbers: boolean;
  highlightActiveLine: boolean;
  autocomplete: boolean;
  bracketMatching: boolean;
  mathPreview: boolean;
  autoCloseBrackets: boolean;
  /** Editor indent width in spaces; one of 2/4/8. */
  tabSize: number;
  lineHeight: LineHeightMode;
  /** When on, the idle debounce writes the buffer to disk (a real save); when
   *  off, it only writes a crash-recovery snapshot. */
  autosaveEnabled: boolean;
  /** Autosave debounce in ms (frontend timer). */
  autosaveDelayMs: number;
  /** The zoom a project that was never zoomed opens at. */
  pdfDefaultZoom: ZoomMode;
  /** Invert the PDF (dark-mode reading) when a dark theme is active. */
  pdfInvertDark: boolean;
  /** Visual editing mode for LaTeX (.tex) — hidden-source WYSIWYG layer. */
  visualModeLatex: boolean;
}

/** The text sizes on offer, in px. */
export const EDITOR_FONT_SIZES: readonly number[] = [10, 11, 12, 13, 14, 15, 16, 18, 20];

const DEFAULT_EDITOR: EditorSettings = {
  autoCompile: false,
  keybindings: "none",
  lineWrap: true,
  fontSize: 13,
  stopOnFirstError: true,
  lineNumbers: true,
  highlightActiveLine: true,
  autocomplete: true,
  bracketMatching: true,
  mathPreview: true,
  autoCloseBrackets: true,
  tabSize: 2,
  lineHeight: "normal",
  autosaveEnabled: true,
  autosaveDelayMs: 500,
  pdfDefaultZoom: "fit-width",
  pdfInvertDark: false,
  visualModeLatex: false,
};

/** 110% was the default for everyone once and cannot be chosen any more, so a
 *  file that has it holds nobody's choice. */
const validPdfZoom = (raw: unknown): ZoomMode =>
  typeof raw === "number" && raw !== 110
    ? clampNumber(raw, 50, 300, 100)
    : validEnum(String(raw), ["fit-width", "fit-page"], "fit-width");

/** Line-height multipliers for the three modes (consumed by CodeMirror). */
export const LINE_HEIGHT_VALUES: Record<LineHeightMode, string> = {
  compact: "1.5",
  normal: "1.65",
  relaxed: "1.85",
};

function clampNumber(raw: number, min: number, max: number, fallback: number): number {
  return typeof raw === "number" && Number.isFinite(raw)
    ? Math.min(max, Math.max(min, raw))
    : fallback;
}

/** Snap the interface scale onto the picker's 90–150 step-5 grid; anything
 * non-numeric lands back on 100 (the stylesheet default). */
function coerceUiScale(raw: number): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return 100;
  const clamped = Math.min(150, Math.max(90, raw));
  return Math.round(clamped / 5) * 5;
}

const DEFAULT_INTEGRATIONS: ipc.IntegrationsSettings = {
  references: {
    betterBibTex: { enabled: false },
    zoteroWeb: {},
    mendeley: {},
  },
  cloud: { accounts: [] },
  // Off until the user configures a provider — every AI surface stays hidden.
  ai: { enabled: false, perProviderModel: {} },
  grammar: { enabled: false },
  templates: { recentTemplateIds: [] },
};

/** The user-editable half of the profile. `avatarPath` and `localId` are
 *  deliberately absent: Rust owns both (see `profileAvatarPath`,
 *  `profileLocalId`). */
export type ProfileFields = Omit<ipc.ProfileSettings, "avatarPath" | "localId">;

const DEFAULT_PROFILE: ProfileFields = {
  displayName: "",
  email: "",
  affiliation: "",
};

const [editorSettings, setEditorSettings] = createSignal<EditorSettings>({
  ...DEFAULT_EDITOR,
});

const updateEditorSetting = <K extends keyof EditorSettings>(
  key: K,
  value: EditorSettings[K],
): void => {
  setEditorSettings((prev) => ({ ...prev, [key]: value }));
};
const [projectsRoot, setProjectsRoot] = createSignal<string>("");
const [compileEngine, setCompileEngine] = createSignal<CompileEngine>(
  defaultCompileEngine(),
);
const [typstEngine, setTypstEngine] = createSignal<ipc.TypstEngine>("auto");
/** Compiles never download packages. Off by default: a first compile needs them. */
const [compileOffline, setCompileOffline] = createSignal(false);
const [onboarded, setOnboarded] = createSignal<boolean>(false);
const [integrationsSettings, setIntegrationsSettings] =
  createSignal<ipc.IntegrationsSettings>(DEFAULT_INTEGRATIONS);
const [profile, setProfile] = createSignal<ProfileFields>(DEFAULT_PROFILE);
// Read-only mirror of profile.avatarPath: Rust copies the picked image into app
// data and records its path there, so the TS side only reflects what it loaded
// (or what the set/clear IPC just returned) and never serializes it back.
// `noteProfileAvatar` records a path set mid-session.
const [profileAvatarPath, setProfileAvatarPath] =
  createSignal<string | undefined>(undefined);
// Read-only mirror of profile.localId, minted once by Rust at startup. It
// attributes this install's review comments and names its review shard, so it
// must survive a settings roundtrip untouched — hence the same
// backend-owned treatment as the avatar path, not a ProfileFields member the
// renderer could overwrite. Empty until settings have loaded.
const [profileLocalId, setProfileLocalId] = createSignal<string>("");
export function noteProfileAvatar(path: string | null | undefined): void {
  setProfileAvatarPath(path ?? undefined);
}
// Auto-update check on launch. ON by default — the check is a plain HTTPS GET
// to GitHub with no identifiers (see src/lib/updater.ts). Dormant regardless
// until an updater pubkey is configured.
const [updatesCheckAutomatically, setUpdatesCheckAutomatically] =
  createSignal<boolean>(true);
// Local file-history retention (versions kept per file). Clamped 10–200 at the
// load boundary — mirrored by the Rust clamp in settings.rs, so the store and
// the recorder always agree on the bound.
const [historyMaxVersions, setHistoryMaxVersions] = createSignal<number>(50);
// Interface scale in percent (100 = 1.0). lib/interface-size.ts applies it, from
// the effect below the FIELDS list.
const [uiScale, setUiScale] = createSignal<number>(100);
const [settingsLoaded, setSettingsLoaded] = createSignal<boolean>(false);
/**
 * settings.json exists but could not be read, so the app is running on in-memory
 * defaults. Distinct from `!onboarded()`, which these defaults also satisfy: an
 * existing user must not be sent through onboarding because a file was locked.
 */
const [settingsLoadFailed, setSettingsLoadFailed] = createSignal<boolean>(false);

/**
 * One descriptor per persisted field. Each entry owns BOTH sides of the
 * roundtrip (`hydrate` on load, `serialize` on save) so the two lists can never
 * diverge — the historical failure mode where a field wired into load but
 * omitted from the save object literal loaded once and then silently stopped
 * persisting. Adding a persisted field is a single entry here (plus the owning
 * store's signal and the shared `ipc.AppSettings`/serde struct).
 */
interface FieldSpec {
  /** Dotted settings.json path of this unit. */
  key: string;
  hydrate: (s: ipc.AppSettings) => void;
  serialize: (out: ipc.AppSettings) => void;
}

function field<T>(spec: {
  key: string;
  read: (s: ipc.AppSettings) => T;
  value: () => T;
  apply: (v: T) => void;
  write: (out: ipc.AppSettings, v: T) => void;
  validate?: (raw: T) => T;
}): FieldSpec {
  return {
    key: spec.key,
    hydrate: (s) => {
      const raw = spec.read(s);
      spec.apply(spec.validate ? spec.validate(raw) : raw);
    },
    serialize: (out) => spec.write(out, spec.value()),
  };
}

const FIELDS: FieldSpec[] = [
  // Persists the theme SETTING — "system" stays "system" on disk; only the
  // <html data-theme> attribute carries the resolved concrete theme.
  field<ThemeSetting>({
    key: "theme",
    read: (s) => s.theme as ThemeSetting,
    value: themeSetting,
    apply: setTheme,
    write: (out, v) => {
      out.theme = v;
    },
    validate: (raw) => validEnum<ThemeSetting>(raw, THEME_SETTINGS, "daylight"),
  }),
  field<Accent>({
    key: "accent",
    read: (s) => s.accent as Accent,
    value: accent,
    apply: setAccent,
    write: (out, v) => {
      out.accent = v;
    },
    validate: (raw) => validEnum<Accent>(raw, ACCENTS, "violet-cyan"),
  }),
  field<EditorSettings>({
    key: "editor",
    // lineHeight is the one field the persisted shape types wider (a plain
    // string, mirroring Rust's `String`); the validate below narrows it back to
    // LineHeightMode at the load boundary. Every other field lines up, and the
    // key-set test pins that — serde drops any editor key settings.rs lacks, so
    // a field that only exists here would revert on every launch.
    read: (s) => s.editor as EditorSettings,
    value: editorSettings,
    apply: setEditorSettings,
    write: (out, v) => {
      out.editor = v;
    },
    // Merge over defaults (older settings.json predates the new fields) and
    // clamp the free-numeric/enum fields at the load boundary.
    validate: (raw) => {
      const merged = { ...DEFAULT_EDITOR, ...raw };
      return {
        ...merged,
        tabSize: [2, 4, 8].includes(merged.tabSize) ? merged.tabSize : 2,
        keybindings: validEnum<EditorKeybindings>(
          merged.keybindings,
          ["none", "vim", "emacs"],
          "none",
        ),
        lineHeight: validEnum<LineHeightMode>(
          merged.lineHeight,
          ["compact", "normal", "relaxed"],
          "normal",
        ),
        autosaveDelayMs: clampNumber(merged.autosaveDelayMs, 200, 5000, 500),
        pdfDefaultZoom: validPdfZoom(merged.pdfDefaultZoom),
      };
    },
  }),
  field<string>({
    key: "projectsRoot",
    read: (s) => s.projectsRoot,
    value: projectsRoot,
    apply: setProjectsRoot,
    write: (out, v) => {
      out.projectsRoot = v;
    },
  }),
  field<CompileEngine>({
    key: "compileEngine",
    read: (s) => s.compileEngine as CompileEngine,
    value: compileEngine,
    apply: setCompileEngine,
    write: (out, v) => {
      out.compileEngine = v;
    },
    validate: migrateCompileEngine,
  }),
  field<ipc.TypstEngine>({
    key: "typstEngine",
    read: (s) => (s.typstEngine ?? "auto") as ipc.TypstEngine,
    value: typstEngine,
    apply: setTypstEngine,
    write: (out, v) => {
      out.typstEngine = v;
    },
    validate: (raw) => validEnum<ipc.TypstEngine>(raw, ["auto", "builtin", "cli"], "auto"),
  }),
  field<boolean>({
    key: "compile.strictOffline",
    read: (s) => s.compile?.strictOffline ?? false,
    value: compileOffline,
    apply: setCompileOffline,
    write: (out, v) => {
      out.compile = { strictOffline: v };
    },
  }),
  field<boolean>({
    key: "onboarded",
    read: (s) => s.onboarded,
    value: onboarded,
    apply: setOnboarded,
    write: (out, v) => {
      out.onboarded = v;
    },
  }),
  // --- ui ---
  field<string>({
    key: "ui.language",
    // Without one in the file, the choice this device remembers stays.
    read: (s) => s.ui.language ?? languageSetting(),
    value: languageSetting,
    apply: (v) => inBackground(setLanguage(v)),
    write: (out, v) => {
      out.ui.language = v;
    },
    validate: (raw) => (isLanguageSetting(raw) ? raw : "system"),
  }),
  field<Density>({
    key: "ui.density",
    read: (s) => s.ui.density as Density,
    value: density,
    apply: setDensity,
    write: (out, v) => {
      out.ui.density = v;
    },
    validate: (raw) => validEnum<Density>(raw, ["compact", "cozy", "comfortable"], "cozy"),
  }),
  field<number>({
    key: "ui.uiScale",
    read: (s) => s.ui.uiScale ?? 100,
    value: uiScale,
    apply: setUiScale,
    write: (out, v) => {
      out.ui.uiScale = v;
    },
    validate: coerceUiScale,
  }),
  field<boolean>({
    key: "ui.animations",
    read: (s) => s.ui.animations,
    value: animations,
    apply: setAnimations,
    write: (out, v) => {
      out.ui.animations = v;
    },
  }),
  field<boolean>({
    key: "ui.ambientLights",
    read: (s) => s.ui.ambientLights,
    value: ambientLights,
    apply: setAmbientLights,
    write: (out, v) => {
      out.ui.ambientLights = v;
    },
  }),
  field<boolean>({
    key: "ui.accentGradient",
    read: (s) => s.ui.accentGradient ?? true,
    value: accentGradient,
    apply: setAccentGradient,
    write: (out, v) => {
      out.ui.accentGradient = v;
    },
  }),
  field<boolean>({
    key: "ui.glowEffects",
    read: (s) => s.ui.glowEffects ?? true,
    value: glowEffects,
    apply: setGlowEffects,
    write: (out, v) => {
      out.ui.glowEffects = v;
    },
  }),
  field<boolean>({
    key: "ui.customThemesEnabled",
    read: (s) => s.ui.customThemesEnabled,
    value: customThemesEnabled,
    apply: setCustomThemesEnabled,
    write: (out, v) => {
      out.ui.customThemesEnabled = v;
    },
  }),
  field<string | null>({
    key: "ui.activeCustomTheme",
    read: (s) => s.ui.activeCustomTheme,
    value: activeCustomTheme,
    apply: setActiveCustomTheme,
    write: (out, v) => {
      out.ui.activeCustomTheme = v;
    },
  }),
  // --- workspace ---
  field<boolean>({
    key: "workspace.enableSpaces",
    read: (s) => s.workspace.enableSpaces,
    value: enableSpaces,
    apply: setEnableSpaces,
    write: (out, v) => {
      out.workspace.enableSpaces = v;
    },
  }),
  field<boolean>({
    key: "workspace.enableTags",
    read: (s) => s.workspace.enableTags,
    value: enableTags,
    apply: setEnableTags,
    write: (out, v) => {
      out.workspace.enableTags = v;
    },
  }),
  field<boolean>({
    key: "workspace.notificationsPanelDefault",
    read: (s) => s.workspace.notificationsPanelDefault,
    value: notificationsPanelDefault,
    apply: setNotificationsPanelDefault,
    write: (out, v) => {
      out.workspace.notificationsPanelDefault = v;
    },
  }),
  field<ProjectsView>({
    key: "workspace.defaultView",
    read: (s) => s.workspace.defaultView as ProjectsView,
    value: defaultView,
    apply: setDefaultView,
    write: (out, v) => {
      out.workspace.defaultView = v;
    },
    validate: (raw) => validEnum<ProjectsView>(raw, ["cards", "list"], "cards"),
  }),
  field<ProjectsSort>({
    key: "workspace.defaultSort",
    read: (s) => s.workspace.defaultSort as ProjectsSort,
    value: defaultSort,
    apply: setDefaultSort,
    write: (out, v) => {
      out.workspace.defaultSort = v;
    },
    validate: (raw) =>
      validEnum<ProjectsSort>(
        raw,
        ["last-opened", "created", "name", "name-desc", "modified", "deadline", "format"],
        "last-opened",
      ),
  }),
  field<Record<string, boolean>>({
    key: "workspace.widgets",
    read: (s) => s.workspace.widgets,
    value: widgetEnabled,
    apply: setWidgetEnabled,
    write: (out, v) => {
      out.workspace.widgets = v;
    },
  }),
  field<boolean>({
    key: "workspace.dashboardEnabled",
    read: (s) => s.workspace.dashboardEnabled,
    value: dashboardEnabled,
    apply: setDashboardEnabled,
    write: (out, v) => {
      out.workspace.dashboardEnabled = v;
    },
  }),
  field<string[]>({
    key: "workspace.dashboardOrder",
    read: (s) => s.workspace.dashboardOrder,
    value: dashboardOrder,
    apply: setDashboardOrder,
    write: (out, v) => {
      out.workspace.dashboardOrder = v;
    },
  }),
  field<boolean>({
    key: "workspace.projectCardWords",
    read: (s) => s.workspace.projectCardWords ?? false,
    value: projectCardWords,
    apply: setProjectCardWords,
    write: (out, v) => {
      out.workspace.projectCardWords = v;
    },
  }),
  // statsCards keeps its default when the persisted list is absent/empty, so it
  // can't use the generic setter (which would clobber the default with []).
  {
    key: "workspace.statsCards",
    hydrate: (s) => {
      if (s.workspace.statsCards?.length) setStatsCards(s.workspace.statsCards);
    },
    serialize: (out) => {
      out.workspace.statsCards = statsCards();
    },
  },
  // spaces catalog: drop malformed entries (missing id/name) and coerce each
  // tint to a known palette id so a hand-edited settings.json can't render an
  // untinted/broken space.
  field<ipc.SpaceDef[]>({
    key: "workspace.spaces",
    read: (s) => s.workspace.spaces ?? [],
    value: spaces,
    apply: setSpaces,
    write: (out, v) => {
      out.workspace.spaces = v;
    },
    validate: (raw) =>
      (Array.isArray(raw) ? raw : [])
        .filter(
          (sp) =>
            sp &&
            typeof sp.id === "string" &&
            sp.id.length > 0 &&
            typeof sp.name === "string" &&
            sp.name.length > 0,
        )
        .map((sp) => ({ id: sp.id, name: sp.name, tint: coerceSpaceTint(sp.tint) })),
  }),
  // Editor pane geometry (audit #41): layout mode, console dock, sidebar
  // width, and the editor/preview split fraction survive a relaunch instead
  // of resetting to the Phase-E in-memory defaults.
  field<EditorLayout>({
    key: "workspace.editorLayout",
    read: (s) => (s.workspace.editorLayout ?? "split") as EditorLayout,
    value: editorLayout,
    apply: setEditorLayout,
    write: (out, v) => {
      out.workspace.editorLayout = v;
    },
    validate: (raw) =>
      validEnum<EditorLayout>(raw, ["split", "editor", "preview"], "split"),
  }),
  field<ConsolePosition>({
    key: "workspace.consolePosition",
    read: (s) => (s.workspace.consolePosition ?? "pdf-tab") as ConsolePosition,
    value: consolePosition,
    apply: setConsolePosition,
    write: (out, v) => {
      out.workspace.consolePosition = v;
    },
    validate: (raw) =>
      validEnum<ConsolePosition>(raw, ["drawer", "pdf-tab"], "pdf-tab"),
  }),
  // Nullable on purpose: null = the user never dragged the handle, so the
  // sidebar keeps auto-fitting its tab strip (createSidebarResize desiredPx).
  field<number | null>({
    key: "workspace.sidebarPx",
    read: (s) => s.workspace.sidebarPx ?? null,
    value: sidebarPx,
    apply: setSidebarPx,
    write: (out, v) => {
      out.workspace.sidebarPx = v;
    },
    validate: (raw) =>
      raw == null ? null : Math.round(clampNumber(raw, 200, 440, 300)),
  }),
  // Editor panel's fraction of the editor/preview split. The 0.3 floor
  // mirrors the panel's corvu minSize; the preview's 320px min re-clamps at
  // runtime, so the bound here only has to keep the value sane.
  field<number>({
    key: "workspace.centerSplit",
    read: (s) => s.workspace.centerSplit ?? 0.55,
    value: centerSplit,
    apply: setCenterSplit,
    write: (out, v) => {
      out.workspace.centerSplit = v;
    },
    validate: (raw) => clampNumber(raw, 0.3, 0.8, 0.55),
  }),
  field<boolean>({
    key: "workspace.showHiddenFiles",
    read: (s) => s.workspace.showHiddenFiles ?? false,
    value: showHiddenFiles,
    apply: setShowHiddenFiles,
    write: (out, v) => {
      out.workspace.showHiddenFiles = v;
    },
  }),
  // integrations merges over defaults so a settings.json predating a provider
  // still gets its default block.
  {
    key: "integrations",
    hydrate: (s) => {
      if (s.integrations) {
        setIntegrationsSettings({ ...DEFAULT_INTEGRATIONS, ...s.integrations });
      }
    },
    serialize: (out) => {
      out.integrations = integrationsSettings();
    },
  },
  // --- profile ---
  // Not the generic field() shape: the avatar path and the local id hydrate
  // into their own signals and are deliberately left out of the serialized
  // object, so Rust restores the values it owns instead of taking
  // renderer-invented ones.
  {
    key: "profile",
    hydrate: (s) => {
      setProfile({
        displayName: s.profile?.displayName ?? "",
        email: s.profile?.email ?? "",
        affiliation: s.profile?.affiliation ?? "",
      });
      setProfileAvatarPath(s.profile?.avatarPath ?? undefined);
      setProfileLocalId(s.profile?.localId ?? "");
    },
    serialize: (out) => {
      out.profile = { ...profile() };
    },
  },
  // --- updates ---
  field<boolean>({
    key: "updates.checkAutomatically",
    read: (s) => s.updates?.checkAutomatically ?? true,
    value: updatesCheckAutomatically,
    apply: setUpdatesCheckAutomatically,
    write: (out, v) => {
      out.updates = { checkAutomatically: v };
    },
  }),
  // --- history ---
  field<number>({
    key: "history.maxVersionsPerFile",
    read: (s) => s.history?.maxVersionsPerFile ?? 50,
    value: historyMaxVersions,
    apply: setHistoryMaxVersions,
    write: (out, v) => {
      out.history = { maxVersionsPerFile: v };
    },
    validate: (raw) => clampNumber(raw, 10, 200, 50),
  }),
  field<ShortcutOverrides>({
    key: "shortcuts",
    read: (s) => s.shortcuts ?? {},
    value: shortcutOverrides,
    apply: setShortcutOverrides,
    write: (out, v) => {
      out.shortcuts = { ...v };
    },
    validate: validOverrides,
  }),
];

// Same document guard + page-lifetime root as ui-store's attribute effects. A
// tablet starts with the size of the last time (public/boot-theme.js), which the
// default of the signal must not undo while the settings are still loading.
if (typeof document !== "undefined") {
  createRoot(() => {
    createEffect(() => {
      if (!scalesPage() || settingsLoaded()) applyInterfaceSize(uiScale());
    });
  });
}

/** What a tablet starts with. It is held further away than a screen is read from. */
const TABLET_FONT_SIZE = 15;
const FONT_SIZE_AUTO_APPLIED_KEY = "typeward.fontSizeAutoApplied";

/** Once per device, and only over the default: a size somebody chose stays. */
function maybeAutoDefaultFontSize(): void {
  if (!isTauriMobile() || isPreviewWindow) return;
  try {
    if (localStorage.getItem(FONT_SIZE_AUTO_APPLIED_KEY) !== null) return;
    localStorage.setItem(FONT_SIZE_AUTO_APPLIED_KEY, "1");
  } catch {
    // Unremembered, it would come back over a later choice.
    return;
  }
  if (editorSettings().fontSize === DEFAULT_EDITOR.fontSize) {
    setEditorSettings((s) => ({ ...s, fontSize: TABLET_FONT_SIZE }));
  }
}

// Once-flag for the density auto-default (design/density.md "Default per
// platform"): coarse-pointer devices start Comfortable, but only when the
// user has never chosen a density. There is no "was this explicit?" bit in
// settings.json, so a persisted value that differs from the "cozy" default
// counts as an explicit choice and just latches the flag.
const DENSITY_AUTO_APPLIED_KEY = "typeward.densityAutoApplied";

/**
 * An EXPLICIT density selection (Settings picker) permanently opts this
 * device out of the coarse-pointer auto-default — including choosing "cozy":
 * without the latch, an explicit cozy is indistinguishable from the untouched
 * default and a later first-coarse-mount (or a synced cozy landing from
 * another device) would override it to comfortable.
 */
export function latchDensityChoice(): void {
  if (typeof window === "undefined" || isPreviewWindow) return;
  try {
    window.localStorage.setItem(DENSITY_AUTO_APPLIED_KEY, "1");
  } catch {
    // Full/blocked storage: worst case the auto-default check reruns.
  }
}

function maybeAutoDefaultDensity(): void {
  // The preview window never persists settings and shares this localStorage
  // origin — latching the flag there would starve the main window's pass.
  if (typeof window === "undefined" || isPreviewWindow) return;
  try {
    if (window.localStorage.getItem(DENSITY_AUTO_APPLIED_KEY) !== null) return;
  } catch {
    // Without the once-guard readable, applying would repeat every launch
    // and clobber a later explicit "cozy" — skip entirely.
    return;
  }
  const latch = () => {
    try {
      window.localStorage.setItem(DENSITY_AUTO_APPLIED_KEY, "1");
    } catch {
      // Full/blocked storage: worst case the check reruns next launch.
    }
  };
  if (density() !== "cozy") {
    latch();
    return;
  }
  // Keyed on pointer coarseness, not viewport width — a landscape iPad is
  // 1133-1366 logical px and would never cross the 1024 width breakpoint.
  if (isCoarsePointer()) {
    setDensity("comfortable");
    latch();
  }
  // Fine pointer + untouched default: leave the flag unset so a first mount
  // on a touch device can still apply.
}

/**
 * Pure builder for the persisted object — exported so a roundtrip test can
 * assert load→save symmetry without Tauri mocks. Top-level keys are pre-seeded
 * to keep the on-disk key order (and thus the change-detection JSON) stable.
 */
export function buildSettings(): ipc.AppSettings {
  const out = {
    theme: undefined,
    accent: undefined,
    editor: undefined,
    projectsRoot: undefined,
    compileEngine: undefined,
    typstEngine: undefined,
    onboarded: undefined,
    ui: {},
    workspace: {},
    integrations: undefined,
    profile: undefined,
    updates: undefined,
    history: undefined,
    compile: undefined,
    shortcuts: undefined,
  } as unknown as ipc.AppSettings;
  for (const f of FIELDS) f.serialize(out);
  return out;
}

/**
 * The load half of the roundtrip: push a settings.json into the owning stores
 * through every FieldSpec's validate step, so enum fallbacks, clamps, and
 * merge-over-defaults apply before any value reaches a signal. Keys FIELDS
 * doesn't know are ignored, which is how a file written by a newer build stays
 * loadable. Called from the boot path below; exported so the boundary is
 * testable without a Tauri mock.
 */
export function hydrateSettings(s: ipc.AppSettings): void {
  for (const f of FIELDS) f.hydrate(s);
}

/** Without the settings there is no projects folder to create or import into. */
export const SETTINGS_NOT_LOADED = msg(
  "Your saved settings have not loaded yet. Select Retry in the notification, or restart Typeward, then try again.",
);

/**
 * Move the projects folder. Goes to disk right away instead of through the
 * debounced save: Rust checks the path and may refuse it, and a refused value in
 * the signal would keep the save retrying forever.
 *
 * The write carries every other setting along, so it has to obey the same rule
 * as the debounced one: nothing is written until the saved settings are known.
 */
export async function saveProjectsRoot(path: string): Promise<void> {
  if (!settingsLoaded() || settingsLoadFailed()) {
    throw new Error(tr(SETTINGS_NOT_LOADED));
  }
  await ipc.saveSettings({ ...buildSettings(), projectsRoot: path });
  setProjectsRoot(path);
}

function hasTauriIpc(): boolean {
  if (typeof window === "undefined") return false;
  return (
    typeof (window as Window & { __TAURI_INTERNALS__?: { invoke?: unknown } })
      .__TAURI_INTERNALS__?.invoke === "function"
  );
}

/** Write a change that still waits for its delay. Replaced once the store runs. */
let flushSettings: () => Promise<void> = async () => {};

createRoot(() => {
  // Seeded from the just-loaded state so the persistence effect's first run
  // (triggered when `persistArmed` flips) is a no-op instead of echoing an
  // identical settings.json back to disk on every launch. Advanced only after
  // a write actually lands — advancing it eagerly made a failed write look
  // persisted, so nothing ever retried and the change was lost on quit.
  let lastSavedJson: string | null = null;
  // The app renders nothing until the first load settles, so the whole backoff
  // has to stay short enough to pass for a slow start.
  const LOAD_RETRY_DELAYS_MS = [150, 400, 1_000];

  // Nothing is written until a load has established what is on disk. Rust
  // answers a missing file with defaults, so under Tauri a rejected load means
  // the user's file is there and unreadable (locked by antivirus or a backup
  // tool), and saving would replace it with defaults.
  const [persistArmed, setPersistArmed] = createSignal(false);

  function finishLoading(): void {
    // After hydrate but before the persistence effect arms, so an applied
    // Comfortable lands in settings.json like any other change.
    maybeAutoDefaultDensity();
    maybeAutoDefaultFontSize();
    batch(() => {
      setSettingsLoadFailed(false);
      setPersistArmed(true);
      setSettingsLoaded(true);
    });
  }

  async function loadPersisted(): Promise<void> {
    for (let attempt = 0; ; attempt++) {
      try {
        const s = await ipc.loadSettings();
        hydrateSettings(s);
        lastSavedJson = JSON.stringify(buildSettings());
        finishLoading();
        return;
      } catch (e) {
        // Vitest and plain-browser dev have no settings.json to protect.
        if (!hasTauriIpc()) {
          finishLoading();
          return;
        }
        if (attempt < LOAD_RETRY_DELAYS_MS.length) {
          await new Promise((r) => setTimeout(r, LOAD_RETRY_DELAYS_MS[attempt]));
          continue;
        }
        recordError("settings-load", "reading settings.json failed", e);
        batch(() => {
          setSettingsLoadFailed(true);
          setSettingsLoaded(true);
        });
        // The preview window has no toast surface and never saves anyway.
        if (isPreviewWindow) return;
        notifyError(
          t("Couldn't load your settings"),
          t(
            "Typeward is using default settings for now. Your saved settings are untouched. Changes you make before they load are not saved. Reason: {reason}",
            { reason: describeIpcError(e) },
          ),
          { label: t("Retry"), run: () => inBackground(loadPersisted()) },
        );
        return;
      }
    }
  }
  inBackground(loadPersisted());

  const SAVE_DEBOUNCE_MS = 250;
  // Slower than the debounce so a persistently failing write (disk full,
  // settings.json locked by another process) retries without hammering.
  // Doubles per consecutive failure up to the cap so a deterministic failure
  // can't spam the console or retry-spin forever at 2s.
  const SAVE_RETRY_MS = 2_000;
  const SAVE_RETRY_MAX_MS = 60_000;
  // Generous — a slow write that settles still counts as a success. Without
  // it, one invoke that never settles (AV/backup tool holding settings.json)
  // would hold the single-flight latch for the rest of the session and no
  // later change would ever persist.
  const SAVE_TIMEOUT_MS = 15_000;
  let saveTimer: ReturnType<typeof setTimeout> | null = null;
  let saveInFlight = false;
  // Toast and telemetry fire once per failure streak; a success resets both.
  let saveErrorNotified = false;
  let saveRetryDelay = SAVE_RETRY_MS;
  // Latest serialized state, refreshed on every effect run. The flush reads it
  // at fire time, so a retry (or a write queued behind an in-flight one) can
  // never resurrect a superseded snapshot.
  let latestSnapshot: { next: ipc.AppSettings; json: string } | null = null;

  function armSave(delay: number): void {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveTimer = null;
      inBackground(flushSave());
    }, delay);
  }

  flushSettings = async () => {
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    await flushSave();
  };

  function noteLateSaveSuccess(json: string): void {
    // Settlement order mirrors write-completion order, so a hung write that
    // succeeds after its timeout overwrote whatever a faster retry put on
    // disk in between — adopt it as the baseline and rewrite anything newer.
    lastSavedJson = json;
    saveErrorNotified = false;
    saveRetryDelay = SAVE_RETRY_MS;
    if (latestSnapshot !== null && latestSnapshot.json !== json) armSave(SAVE_DEBOUNCE_MS);
  }

  async function flushSave(): Promise<void> {
    // Single writer: if a write is in flight, its settle handler re-arms when
    // the store is still dirty.
    if (saveInFlight || latestSnapshot === null) return;
    const { next, json } = latestSnapshot;
    if (json === lastSavedJson) return;
    saveInFlight = true;
    let timedOut = false;
    let timeoutTimer: ReturnType<typeof setTimeout> | undefined;
    const invoke = ipc.saveSettings(next);
    // A rejection landing after the timeout was already counted as a failure;
    // a success landing after it still reached disk and must not be lost.
    void invoke.then(
      () => {
        if (timedOut) noteLateSaveSuccess(json);
      },
      () => {},
    );
    let failed = false;
    try {
      await Promise.race([
        invoke,
        new Promise<never>((_resolve, reject) => {
          timeoutTimer = setTimeout(() => {
            timedOut = true;
            reject(
              new Error(
                t("settings.json write did not settle within {seconds}s", {
                  seconds: SAVE_TIMEOUT_MS / 1000,
                }),
              ),
            );
          }, SAVE_TIMEOUT_MS);
        }),
      ]);
      saveErrorNotified = false;
      saveRetryDelay = SAVE_RETRY_MS;
    } catch (e) {
      // Outside Tauri (plain-browser dev, Vitest) there is no settings.json —
      // treat the write as done instead of retry-looping.
      if (hasTauriIpc()) {
        failed = true;
        if (!saveErrorNotified) {
          saveErrorNotified = true;
          recordError("settings-save", "writing settings.json failed", e);
          notifyError(t("Couldn't save settings"), describeIpcError(e));
        }
      }
    } finally {
      clearTimeout(timeoutTimer);
    }
    saveInFlight = false;
    if (failed) {
      // Baseline untouched, so the store stays genuinely dirty — the re-armed
      // timer retries even if no further setting changes.
      armSave(saveRetryDelay);
      saveRetryDelay = Math.min(saveRetryDelay * 2, SAVE_RETRY_MAX_MS);
    } else {
      lastSavedJson = json;
      if (latestSnapshot.json !== json) armSave(SAVE_DEBOUNCE_MS);
    }
  }

  createEffect(() => {
    const next = buildSettings();
    if (!persistArmed()) return;
    // The detached preview window (E11) shares this bundle but holds a read-only
    // snapshot; letting it persist would clobber the main window's newer fields
    // (it only receives theme/accent over the bridge). Main window is the single
    // writer of settings.json.
    if (isPreviewWindow) return;
    const json = JSON.stringify(next);
    latestSnapshot = { next, json };
    if (json === lastSavedJson) return;
    // A fresh user change interrupts a failure backoff and retries promptly.
    saveRetryDelay = SAVE_RETRY_MS;
    armSave(SAVE_DEBOUNCE_MS);
  });
});

export {
  flushSettings,
  compileEngine,
  typstEngine,
  compileOffline,
  editorSettings,
  historyMaxVersions,
  integrationsSettings,
  onboarded,
  profile,
  profileAvatarPath,
  profileLocalId,
  projectsRoot,
  settingsLoadFailed,
  settingsLoaded,
  uiScale,
  updatesCheckAutomatically,
  setCompileEngine,
  setTypstEngine,
  setCompileOffline,
  setEditorSettings,
  updateEditorSetting,
  setHistoryMaxVersions,
  setIntegrationsSettings,
  setOnboarded,
  setProfile,
  setProjectsRoot,
  setUiScale,
  setUpdatesCheckAutomatically,
};
