import { TIER_SUBSTRING, TIER_WORD_PREFIX, matchTier } from "~/lib/fuzzy";
import { isTauriMobile } from "~/lib/platform";

/**
 * Every setting by its name. The rows take their labels from here, the search
 * in Settings and the command palette look here, and `openSettings` takes any
 * of these ids. So what can be seen in Settings can be found, and a setting
 * has one name everywhere.
 */

type Device = "desktop" | "mobile";

interface Section {
  label: string;
  /** What else people call it. */
  words: string;
  only?: Device;
}

const defineSections = <Id extends string>(sections: Record<Id, Section>) => sections;

export const SECTIONS = defineSections({
  appearance: { label: "Appearance", words: "look colors display" },
  editor: { label: "Editor", words: "source text typing" },
  compile: { label: "Compile & preview", words: "build engine compilation pdf" },
  "int-grammar": { label: "Spelling and grammar", words: "spell check proofreading language" },
  shortcuts: { label: "Keyboard", words: "keybinding hotkeys keys remap" },
  snippets: { label: "Snippets", words: "text expansion macros" },
  "projects-files": { label: "Projects & files", words: "library workspace storage" },
  "int-references": { label: "References", words: "citations bibliography bibtex doi arxiv" },
  "int-cloud": { label: "Cloud storage", words: "sync backup nextcloud owncloud" },
  // The one provider on offer is a program on the same machine.
  "int-ai": { label: "AI providers", words: "artificial intelligence chat models", only: "desktop" },
  profile: { label: "Profile", words: "identity author account me" },
  reset: { label: "Reset app data", words: "defaults clear danger zone" },
  about: { label: "About", words: "release" },
});
export type SectionId = keyof typeof SECTIONS;

/** The list of sections. What people change most comes first. */
export const SECTION_GROUPS: { label: string; sections: SectionId[] }[] = [
  {
    label: "General",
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
  { label: "Integrations", sections: ["int-references", "int-cloud", "int-ai"] },
  { label: "Application", sections: ["profile", "reset", "about"] },
];

interface Setting {
  section: SectionId;
  label: string;
  /** What else people call it. */
  words?: string;
  only?: Device;
  /** The row that brings this one up, for while it is not on screen. */
  under?: string;
}

const defineSettings = <Id extends string>(settings: Record<Id, Setting>) => settings;

export const SETTINGS = defineSettings({
  theme: {
    section: "appearance",
    label: "Theme",
    words: "dark mode light mode night system daylight lamplight aurora paper color scheme",
  },
  accent: { section: "appearance", label: "Accent", words: "color ember tide orchid" },
  "accent-gradient": { section: "appearance", label: "Gradient", words: "accent solid color" },
  glow: { section: "appearance", label: "Glow", words: "accent shadow", under: "accent-gradient" },
  "custom-themes": {
    section: "appearance",
    label: "Enable custom themes",
    words: "own theme json",
    only: "desktop",
  },
  "custom-theme": {
    section: "appearance",
    label: "Custom theme",
    words: "own colors",
    only: "desktop",
    under: "custom-themes",
  },
  "theme-files": {
    section: "appearance",
    label: "Theme files",
    words: "custom theme folder sample reload json",
    only: "desktop",
    under: "custom-themes",
  },
  density: {
    section: "appearance",
    label: "UI density",
    words: "compact cozy comfortable spacing row height",
  },
  layout: {
    section: "appearance",
    label: "Layout",
    words: "tablet desktop touch bottom bar interface",
    only: "mobile",
  },
  "ui-scale": {
    section: "appearance",
    label: "Interface scale",
    words: "zoom size larger smaller text",
  },
  animations: { section: "appearance", label: "Animations", words: "reduce motion transitions" },
  "ambient-lights": {
    section: "appearance",
    label: "Ambient lights",
    words: "background blobs backdrop",
    under: "animations",
  },

  "font-size": { section: "editor", label: "Font size", words: "text larger smaller" },
  "line-wrap": { section: "editor", label: "Soft wrap long lines", words: "word wrap line break" },
  "line-height": { section: "editor", label: "Line height", words: "spacing leading" },
  "tab-size": { section: "editor", label: "Tab size", words: "indent spaces indentation" },
  "line-numbers": { section: "editor", label: "Line numbers", words: "gutter" },
  "active-line": {
    section: "editor",
    label: "Highlight active line",
    words: "current line cursor",
  },
  autocomplete: {
    section: "editor",
    label: "Autocomplete",
    words: "completion suggestions snippets intellisense",
  },
  "bracket-matching": { section: "editor", label: "Bracket matching", words: "parentheses begin end" },
  "auto-close": {
    section: "editor",
    label: "Auto-close brackets",
    words: "quotes parentheses environment",
  },
  "math-preview": { section: "editor", label: "Math preview", words: "formula equation hover" },
  keybindings: { section: "editor", label: "Keybindings", words: "vim emacs modal editing" },
  "visual-latex": {
    section: "editor",
    label: "Visual editing for LaTeX",
    words: "wysiwyg rich text formatted",
  },
  autosave: { section: "editor", label: "Autosave", words: "save automatically" },
  "autosave-delay": {
    section: "editor",
    label: "Autosave delay",
    words: "save time milliseconds idle",
  },
  "history-versions": {
    section: "editor",
    label: "Versions kept per file",
    words: "file history restore backup",
  },

  "latex-engine": {
    section: "compile",
    label: "Default engine",
    words: "latex tectonic system tex latexmk pdflatex texlive miktex compiler",
    only: "desktop",
  },
  "typst-compiler": {
    section: "compile",
    label: "Typst compiler",
    words: "engine built in cli",
    only: "desktop",
  },
  "compile-offline": {
    section: "compile",
    label: "Compile offline",
    words: "network packages download internet",
  },
  "builtin-latex": {
    section: "compile",
    label: "LaTeX engine",
    words: "pdflatex bibtex biber compiler",
    only: "mobile",
  },
  "latex-packages": {
    section: "compile",
    label: "All LaTeX packages",
    words: "tex live download beamer biblatex tikz fonts texlive",
    only: "mobile",
  },
  "auto-compile": {
    section: "compile",
    label: "Compile after autosave",
    words: "auto-compile on save automatic recompile",
  },
  "stop-on-error": {
    section: "compile",
    label: "Stop on first error",
    words: "halt problems",
  },
  "pdf-zoom": { section: "compile", label: "Default zoom", words: "pdf preview fit width page" },
  "pdf-invert": {
    section: "compile",
    label: "Invert on dark themes",
    words: "pdf preview dark night reading",
  },

  "check-spelling": {
    section: "int-grammar",
    label: "Check spelling and grammar",
    words: "spell checker harper hunspell typos",
  },
  "english-variety": {
    section: "int-grammar",
    label: "English variety",
    words: "dialect american british canadian australian indian language",
    under: "check-spelling",
  },
  dictionaries: {
    section: "int-grammar",
    label: "Dictionaries",
    words: "language download import hunspell",
    under: "check-spelling",
  },
  "personal-dictionary": {
    section: "int-grammar",
    label: "Personal dictionary",
    words: "custom words added",
    under: "check-spelling",
  },
  "ignored-problems": {
    section: "int-grammar",
    label: "Ignored problems",
    words: "dismissed restore",
    under: "check-spelling",
  },

  shortcuts: {
    section: "shortcuts",
    label: "Keyboard shortcuts",
    words: "hotkeys keybindings commands reset",
  },
  "mouse-keys": {
    section: "shortcuts",
    label: "With the mouse",
    words: "click modifier multiple cursors column jump to source",
  },

  "own-snippets": {
    section: "snippets",
    label: "Your snippets",
    words: "trigger expand import export new",
  },
  "builtin-snippets": { section: "snippets", label: "Built-in snippets", words: "trigger copy" },

  "projects-folder": {
    section: "projects-files",
    label: "Projects folder",
    words: "location path directory storage root",
    only: "desktop",
  },
  "hidden-files": {
    section: "projects-files",
    label: "Show hidden files",
    words: "dotfiles auxiliary file tree",
  },
  spaces: { section: "projects-files", label: "Enable Spaces", words: "library groups folders" },
  tags: { section: "projects-files", label: "Enable Tags", words: "library labels" },
  "notifications-default": {
    section: "projects-files",
    label: "Notifications panel default",
    words: "drawer library open",
  },
  "card-words": {
    section: "projects-files",
    label: "Word count on project cards",
    words: "library statistics",
  },

  "zotero-local": {
    section: "int-references",
    label: "Zotero (local)",
    words: "better bibtex library",
    only: "desktop",
  },
  "zotero-web": {
    section: "int-references",
    label: "Zotero Web API",
    words: "key user id online library",
  },
  mendeley: { section: "int-references", label: "Mendeley", words: "sign in client id secret" },
  webdav: {
    section: "int-cloud",
    label: "WebDAV",
    words: "nextcloud owncloud fastmail nas server sync account",
  },
  "ai-assistant": {
    section: "int-ai",
    label: "AI assistant",
    words: "chat panel",
    only: "desktop",
  },
  ollama: {
    section: "int-ai",
    label: "Ollama (local)",
    words: "model address port",
    only: "desktop",
    under: "ai-assistant",
  },

  picture: { section: "profile", label: "Picture", words: "avatar photo image" },
  "display-name": { section: "profile", label: "Display name", words: "author" },
  email: { section: "profile", label: "Email", words: "address author" },
  affiliation: { section: "profile", label: "Affiliation", words: "university department" },
  "reset-app-data": {
    section: "reset",
    label: "Reset local app data",
    words: "defaults clear settings delete",
  },
  version: { section: "about", label: "Version", words: "build number" },
  "check-updates": {
    section: "about",
    label: "Check for updates",
    words: "new release upgrade",
    only: "desktop",
  },
  "auto-updates": {
    section: "about",
    label: "Check automatically",
    words: "updates new release upgrade",
    only: "desktop",
  },
});
export type SettingId = keyof typeof SETTINGS;

const isHere = ({ only }: { only?: Device }): boolean =>
  !only || (only === "mobile") === isTauriMobile();

export const isSection = (id: string | null): id is SectionId => id !== null && id in SECTIONS;

export const sectionsHere = (): SectionId[] =>
  SECTION_GROUPS.flatMap((g) => g.sections).filter((id) => isHere(SECTIONS[id]));

export const settingsHere = (): SettingId[] =>
  (Object.keys(SETTINGS) as SettingId[]).filter(
    (id) => isHere(SETTINGS[id]) && isHere(SECTIONS[SETTINGS[id].section]),
  );

/** The row to show instead of one that is not on screen. */
export const rowAbove = (id: SettingId): SettingId | undefined =>
  (SETTINGS[id] as Setting).under as SettingId | undefined;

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
  text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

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
  const add = (id: SettingsHit["id"], section: SectionId, label: string, words = "") => {
    const found = score(query, label, words, SECTIONS[section].label);
    if (found !== null) hits.push({ id, label, section, score: found });
  };
  for (const id of sectionsHere()) add(id, id, SECTIONS[id].label, SECTIONS[id].words);
  for (const id of settingsHere()) {
    const { section, label, words } = SETTINGS[id] as Setting;
    add(id, section, label, words);
  }
  return hits.sort((a, b) => b.score - a.score);
}
