import { TIER_SUBSTRING, TIER_WORD_PREFIX, folded, matchTier } from "~/lib/fuzzy";
import { type Msg, language, msg, tr } from "~/i18n";
import { updatesItself } from "~/lib/install-kind";
import { isTauriMobile } from "~/lib/platform";

/**
 * Every setting by its name. The rows take their labels from here, the search
 * in Settings and the command palette look here, and `openSettings` takes any
 * of these ids. So what can be seen in Settings can be found, and a setting
 * has one name everywhere.
 */

/** "self-updating" is a copy on a computer that no store keeps up to date. */
type Copy = "desktop" | "mobile" | "self-updating";

interface Section {
  label: Msg;
  /** What else people call it. A translation has the words of its own language. */
  words: Msg;
  only?: Copy;
}

type Named<T> = Omit<T, "label"> & {
  /** In the language of the user. */
  readonly label: string;
  /** The names in English, which the search knows in every language. */
  english: { label: Msg; words?: Msg };
};

/** Lets `label` answer in the language of the user, wherever it is read. */
function named<Id extends string, T extends { label: Msg; words?: Msg }>(
  table: Record<Id, T>,
): Record<Id, Named<T>> {
  for (const entry of Object.values<T>(table)) {
    const english = { label: entry.label, words: entry.words };
    Object.defineProperties(entry, {
      label: { get: () => tr(english.label), enumerable: true },
      english: { value: english },
    });
  }
  return table as unknown as Record<Id, Named<T>>;
}

const defineSections = <Id extends string>(sections: Record<Id, Section>) => named(sections);

export const SECTIONS = defineSections({
  appearance: { label: msg("Appearance"), words: msg("look colors display") },
  editor: { label: msg("Editor"), words: msg("source text typing") },
  compile: { label: msg("Compile & preview"), words: msg("build engine compilation pdf") },
  "int-grammar": { label: msg("Spelling and grammar"), words: msg("spell check proofreading language") },
  shortcuts: { label: msg("Keyboard"), words: msg("keybinding hotkeys keys remap") },
  snippets: { label: msg("Snippets"), words: msg("text expansion macros") },
  "projects-files": { label: msg("Projects & files"), words: msg("library workspace storage") },
  "int-references": { label: msg("References"), words: msg("citations bibliography bibtex doi arxiv") },
  "int-cloud": { label: msg("Cloud storage"), words: msg("sync backup nextcloud owncloud") },
  // The one provider on offer is a program on the same machine.
  "int-ai": { label: msg("AI providers"), words: msg("artificial intelligence chat models"), only: "desktop" },
  profile: { label: msg("Profile"), words: msg("identity author account me") },
  reset: { label: msg("Reset app data"), words: msg("defaults clear danger zone") },
  about: { label: msg("About"), words: msg("release") },
});
export type SectionId = keyof typeof SECTIONS;

/** The list of sections. What people change most comes first. */
export const SECTION_GROUPS: { label: Msg; sections: SectionId[] }[] = [
  {
    label: msg("General"),
    sections: [
      "appearance",
      "editor",
      "compile",
      "int-grammar",
      "shortcuts",
      "snippets",
      "projects-files",
    ],
  },
  { label: msg("Integrations"), sections: ["int-references", "int-cloud", "int-ai"] },
  { label: msg("Application"), sections: ["profile", "reset", "about"] },
];

interface Setting {
  section: SectionId;
  label: Msg;
  /** What else people call it. */
  words?: Msg;
  only?: Copy;
  /** The row that brings this one up, for while it is not on screen. */
  under?: string;
}

const defineSettings = <Id extends string>(settings: Record<Id, Setting>) => named(settings);

export const SETTINGS = defineSettings({
  language: {
    section: "appearance",
    label: msg("Language"),
    words: msg("translation locale english czech cestina interface"),
  },
  theme: {
    section: "appearance",
    label: msg("Theme"),
    words: msg("dark mode light mode night system daylight lamplight aurora paper color scheme"),
  },
  accent: { section: "appearance", label: msg("Accent"), words: msg("color ember tide orchid") },
  "accent-gradient": { section: "appearance", label: msg("Gradient"), words: msg("accent solid color") },
  glow: { section: "appearance", label: msg("Glow"), words: msg("accent shadow"), under: "accent-gradient" },
  "custom-themes": {
    section: "appearance",
    label: msg("Enable custom themes"),
    words: msg("own theme json"),
    only: "desktop",
  },
  "custom-theme": {
    section: "appearance",
    label: msg("Custom theme"),
    words: msg("own colors"),
    only: "desktop",
    under: "custom-themes",
  },
  "theme-files": {
    section: "appearance",
    label: msg("Theme files"),
    words: msg("custom theme folder sample reload json"),
    only: "desktop",
    under: "custom-themes",
  },
  density: {
    section: "appearance",
    label: msg("UI density"),
    words: msg("compact cozy comfortable spacing row height"),
  },
  layout: {
    section: "appearance",
    label: msg("Layout"),
    words: msg("tablet desktop touch bottom bar interface"),
    only: "mobile",
  },
  "ui-scale": {
    section: "appearance",
    label: msg("Interface scale"),
    words: msg("zoom size larger smaller text"),
  },
  animations: { section: "appearance", label: msg("Animations"), words: msg("reduce motion transitions") },
  "ambient-lights": {
    section: "appearance",
    label: msg("Ambient lights"),
    words: msg("background blobs backdrop"),
    under: "animations",
  },

  "font-size": { section: "editor", label: msg("Font size"), words: msg("text larger smaller") },
  "line-wrap": { section: "editor", label: msg("Soft wrap long lines"), words: msg("word wrap line break") },
  "line-height": { section: "editor", label: msg("Line height"), words: msg("spacing leading") },
  "tab-size": { section: "editor", label: msg("Tab size"), words: msg("indent spaces indentation") },
  "line-numbers": { section: "editor", label: msg("Line numbers"), words: msg("gutter") },
  "active-line": {
    section: "editor",
    label: msg("Highlight active line"),
    words: msg("current line cursor"),
  },
  autocomplete: {
    section: "editor",
    label: msg("Autocomplete"),
    words: msg("completion suggestions snippets intellisense"),
  },
  "bracket-matching": { section: "editor", label: msg("Bracket matching"), words: msg("parentheses begin end") },
  "auto-close": {
    section: "editor",
    label: msg("Auto-close brackets"),
    words: msg("quotes parentheses environment"),
  },
  "math-preview": { section: "editor", label: msg("Math preview"), words: msg("formula equation hover") },
  keybindings: { section: "editor", label: msg("Keybindings"), words: msg("vim emacs modal editing") },
  "visual-latex": {
    section: "editor",
    label: msg("Visual editing for LaTeX"),
    words: msg("wysiwyg rich text formatted"),
  },
  autosave: { section: "editor", label: msg("Autosave"), words: msg("save automatically") },
  "autosave-delay": {
    section: "editor",
    label: msg("Autosave delay"),
    words: msg("save time milliseconds idle"),
  },
  "history-versions": {
    section: "editor",
    label: msg("Versions kept per file"),
    words: msg("file history restore backup"),
  },

  "latex-engine": {
    section: "compile",
    label: msg("Default engine"),
    words: msg("latex tectonic system tex latexmk pdflatex texlive miktex compiler"),
    only: "desktop",
  },
  "typst-compiler": {
    section: "compile",
    label: msg("Typst compiler"),
    words: msg("engine built in cli"),
    only: "desktop",
  },
  "compile-offline": {
    section: "compile",
    label: msg("Compile offline"),
    words: msg("network packages download internet"),
  },
  "builtin-latex": {
    section: "compile",
    label: msg("LaTeX engine"),
    words: msg("pdflatex bibtex biber compiler"),
    only: "mobile",
  },
  "latex-packages": {
    section: "compile",
    label: msg("All LaTeX packages"),
    words: msg("tex live download beamer biblatex tikz fonts texlive"),
    only: "mobile",
  },
  "auto-compile": {
    section: "compile",
    label: msg("Compile after autosave"),
    words: msg("auto-compile on save automatic recompile"),
  },
  "stop-on-error": {
    section: "compile",
    label: msg("Stop on first error"),
    words: msg("halt problems"),
  },
  "pdf-zoom": { section: "compile", label: msg("Default zoom"), words: msg("pdf preview fit width page") },
  "pdf-invert": {
    section: "compile",
    label: msg("Invert on dark themes"),
    words: msg("pdf preview dark night reading"),
  },

  "check-spelling": {
    section: "int-grammar",
    label: msg("Check spelling and grammar"),
    words: msg("spell checker harper hunspell typos"),
  },
  "english-variety": {
    section: "int-grammar",
    label: msg("English variety"),
    words: msg("dialect american british canadian australian indian language"),
    under: "check-spelling",
  },
  dictionaries: {
    section: "int-grammar",
    label: msg("Dictionaries"),
    words: msg("language download import hunspell"),
    under: "check-spelling",
  },
  "personal-dictionary": {
    section: "int-grammar",
    label: msg("Personal dictionary"),
    words: msg("custom words added"),
    under: "check-spelling",
  },
  "ignored-problems": {
    section: "int-grammar",
    label: msg("Ignored problems"),
    words: msg("dismissed restore"),
    under: "check-spelling",
  },

  shortcuts: {
    section: "shortcuts",
    label: msg("Keyboard shortcuts"),
    words: msg("hotkeys keybindings commands reset"),
  },
  "mouse-keys": {
    section: "shortcuts",
    label: msg("With the mouse"),
    words: msg("click modifier multiple cursors column jump to source"),
  },

  "own-snippets": {
    section: "snippets",
    label: msg("Your snippets"),
    words: msg("trigger expand import export new"),
  },
  "builtin-snippets": { section: "snippets", label: msg("Built-in snippets"), words: msg("trigger copy") },

  "projects-folder": {
    section: "projects-files",
    label: msg("Projects folder"),
    words: msg("location path directory storage root"),
    only: "desktop",
  },
  "hidden-files": {
    section: "projects-files",
    label: msg("Show hidden files"),
    words: msg("dotfiles auxiliary file tree"),
  },
  spaces: { section: "projects-files", label: msg("Enable Spaces"), words: msg("library groups folders") },
  tags: { section: "projects-files", label: msg("Enable Tags"), words: msg("library labels") },
  "notifications-default": {
    section: "projects-files",
    label: msg("Notifications panel default"),
    words: msg("drawer library open"),
  },
  "card-words": {
    section: "projects-files",
    label: msg("Word count on project cards"),
    words: msg("library statistics"),
  },

  "zotero-local": {
    section: "int-references",
    label: msg("Zotero (local)"),
    words: msg("better bibtex library"),
    only: "desktop",
  },
  "zotero-web": {
    section: "int-references",
    label: msg("Zotero Web API"),
    words: msg("key user id online library"),
  },
  mendeley: { section: "int-references", label: msg("Mendeley"), words: msg("sign in client id secret") },
  webdav: {
    section: "int-cloud",
    label: msg("WebDAV"),
    words: msg("nextcloud owncloud fastmail nas server sync account"),
  },
  "ai-assistant": {
    section: "int-ai",
    label: msg("AI assistant"),
    words: msg("chat panel"),
    only: "desktop",
  },
  ollama: {
    section: "int-ai",
    label: msg("Ollama (local)"),
    words: msg("model address port"),
    only: "desktop",
    under: "ai-assistant",
  },

  picture: { section: "profile", label: msg("Picture"), words: msg("avatar photo image") },
  "display-name": { section: "profile", label: msg("Display name"), words: msg("author") },
  email: { section: "profile", label: msg("Email"), words: msg("address author") },
  affiliation: { section: "profile", label: msg("Affiliation"), words: msg("university department") },
  "reset-app-data": {
    section: "reset",
    label: msg("Reset local app data"),
    words: msg("defaults clear settings delete"),
  },
  version: { section: "about", label: msg("Version"), words: msg("build number") },
  "check-updates": {
    section: "about",
    label: msg("Check for updates"),
    words: msg("new release upgrade"),
    only: "self-updating",
  },
  "auto-updates": {
    section: "about",
    label: msg("Check automatically"),
    words: msg("updates new release upgrade"),
    only: "self-updating",
  },
  documentation: {
    section: "about",
    label: msg("Documentation"),
    words: msg("help manual guide docs tutorial website"),
  },
  "whats-new": {
    section: "about",
    label: msg("What is new"),
    words: msg("changelog release notes changes history news"),
  },
  "privacy-policy": {
    section: "about",
    label: msg("Privacy policy"),
    words: msg("data protection telemetry tracking"),
  },
  licenses: {
    section: "about",
    label: msg("Licenses"),
    words: msg("license copyright third party notices"),
  },
});
export type SettingId = keyof typeof SETTINGS;

const HERE: Record<Copy, () => boolean> = {
  desktop: () => !isTauriMobile(),
  mobile: isTauriMobile,
  "self-updating": updatesItself,
};
const isHere = ({ only }: { only?: Copy }): boolean => !only || HERE[only]();

export const isSection = (id: string | null): id is SectionId => id !== null && id in SECTIONS;

export const sectionsHere = (): SectionId[] =>
  SECTION_GROUPS.flatMap((g) => g.sections).filter((id) => isHere(SECTIONS[id]));

export const settingsHere = (): SettingId[] =>
  (Object.keys(SETTINGS) as SettingId[]).filter(
    (id) => isHere(SETTINGS[id]) && isHere(SECTIONS[SETTINGS[id].section]),
  );

/** The row to show instead of one that is not on screen. */
export const rowAbove = (id: SettingId): SettingId | undefined =>
  (SETTINGS[id] as Named<Setting>).under as SettingId | undefined;

export interface SettingsHit {
  /** What `openSettings` takes. */
  id: SectionId | SettingId;
  label: string;
  section: SectionId;
  /** On the scale of `scoreFields`, so that the palette can compare. */
  score: number;
}

/** Only the words, so that "auto-save" and "auto save" are the same. */
const plain = (text: string): string =>
  folded(text).replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** Whether `text` has a word that starts with `part`. */
const hasWord = (text: string, part: string): boolean => ` ${plain(text)}`.includes(` ${part}`);

/**
 * Stricter than the palette is with commands: in this many rows, letters that
 * only happen to come in the right order would find something for anything.
 */
function score(query: string, label: string, words: string, section: string): number | null {
  const tier = matchTier(query, label) ?? 0;
  // A short query inside of a word is chance, a longer one is a part of a name.
  if (tier >= (query.length > 2 ? TIER_SUBSTRING : TIER_WORD_PREFIX)) {
    return tier - label.length * 0.05;
  }
  const asked = plain(query);
  if (!asked) return null;
  if (hasWord(words, asked)) return 55 - label.length * 0.05;
  const parts = asked.split(" ");
  const own = `${label} ${words}`;
  return parts.length > 1 &&
    parts.some((p) => hasWord(own, p)) &&
    parts.every((p) => hasWord(`${own} ${section}`, p))
    ? 45 - label.length * 0.05
    : null;
}

/** Sections and settings that go by this name, the best first. */
export function searchSettings(text: string): SettingsHit[] {
  const query = text.trim().toLowerCase();
  if (!query) return [];
  const hits: SettingsHit[] = [];
  const add = (id: SettingsHit["id"], section: SectionId, entry: Named<Section | Setting>) => {
    const { label, words = msg("") } = entry.english;
    const within = SECTIONS[section];
    // Somebody may know a setting from an English guide, whatever language it has here.
    const found = [
      score(query, label, words, within.english.label),
      language() === "en" ? null : score(query, entry.label, tr(words), within.label),
    ].filter((n) => n !== null);
    if (found.length > 0) hits.push({ id, label: entry.label, section, score: Math.max(...found) });
  };
  for (const id of sectionsHere()) add(id, id, SECTIONS[id]);
  for (const id of settingsHere()) add(id, SETTINGS[id].section, SETTINGS[id]);
  return hits.sort((a, b) => b.score - a.score);
}
