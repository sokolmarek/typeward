import { LatexAdapter } from "~/adapters/latex/LatexAdapter";
import { TypstAdapter } from "~/adapters/typst/TypstAdapter";
import type { EditorCommand } from "~/adapters/types";
import { shortcutKey, shortcutOverrides } from "~/stores/shortcut-store";
import { PDF_COMMANDS } from "./pdf-commands";
import { declaredCommands } from "./registry";
import { TAB_COMMANDS } from "./tab-commands";

/** A command as the keyboard settings show it. */
export interface CatalogEntry {
  id: string;
  title: string;
  subtitle?: string;
  group: string;
  /** The shortcut it comes with. */
  shortcut?: string;
}

/** Commands of the two formats that are one entry, by their shared name. */
const SHARED: Record<string, Pick<CatalogEntry, "title" | "subtitle">> = {
  "latex.compile": { title: "Compile", subtitle: "Typeset the project" },
  "latex.syncForward": {
    title: "Jump to PDF",
    subtitle: "Scroll the preview to the place of the cursor",
  },
};

/** Escape closes every dialog, so the one for the palette stays with it. */
const FIXED_COMMANDS = new Set(["core.closePalette"]);

/**
 * Every command a shortcut can be chosen for. The registry only has the ones
 * that make sense on the current screen, and the settings are a screen without
 * a project.
 */
export function commandCatalog(): CatalogEntry[] {
  const found = new Map<string, CatalogEntry>();
  const add = ({ id, title, subtitle, group, shortcut }: Omit<EditorCommand, "run">) => {
    const key = shortcutKey(id);
    if (FIXED_COMMANDS.has(id) || found.has(key)) return;
    const names = SHARED[key] ?? { title, subtitle };
    found.set(key, { id: key, ...names, group: group ?? "Other", shortcut });
  };
  for (const cmd of declaredCommands()) add(cmd);
  for (const adapter of [LatexAdapter, TypstAdapter]) adapter.commands.forEach(add);
  TAB_COMMANDS.forEach(add);
  for (const [id, title] of Object.entries(PDF_COMMANDS)) add({ id, title, group: "View" });
  return [...found.values()];
}

/** The shortcut of a catalog entry with the user's choice applied. */
export const chosenShortcut = (entry: CatalogEntry): string | undefined =>
  (shortcutOverrides()[entry.id] ?? entry.shortcut) || undefined;
