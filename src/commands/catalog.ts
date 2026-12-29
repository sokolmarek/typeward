import { LatexAdapter } from "~/adapters/latex/LatexAdapter";
import { TypstAdapter } from "~/adapters/typst/TypstAdapter";
import type { EditorCommand } from "~/adapters/types";
import { type Msg, msg } from "~/i18n";
import { shortcutKey, shortcutOverrides } from "~/stores/shortcut-store";
import { PDF_COMMANDS } from "./pdf-commands";
import { declaredCommands } from "./registry";
import { WORKSPACE_COMMANDS } from "./workspace-commands";

/** A command as the keyboard settings show it. */
export interface CatalogEntry {
  id: string;
  title: Msg;
  subtitle?: Msg;
  aliases?: string[];
  group: Msg;
  /** The shortcut it comes with. */
  shortcut?: string;
}


/** Escape closes every dialog, so the one for the palette stays with it. */
const FIXED_COMMANDS = new Set(["core.closePalette"]);

/**
 * Every command a shortcut can be chosen for. The registry only has the ones
 * that make sense on the current screen, and the settings are a screen without
 * a project.
 */
export function commandCatalog(): CatalogEntry[] {
  const found = new Map<string, CatalogEntry>();
  const add = ({ id, group, ...rest }: Omit<EditorCommand, "run">) => {
    // One entry for a command that both formats have.
    const key = shortcutKey(id);
    if (FIXED_COMMANDS.has(id) || found.has(key)) return;
    const { title, subtitle, aliases, shortcut } = rest;
    found.set(key, {
      id: key,
      title,
      subtitle,
      aliases,
      group: group ?? msg("Other##a group of commands"),
      shortcut,
    });
  };
  for (const cmd of declaredCommands()) add(cmd);
  for (const adapter of [LatexAdapter, TypstAdapter]) adapter.commands.forEach(add);
  WORKSPACE_COMMANDS.forEach(add);
  for (const [id, title] of Object.entries(PDF_COMMANDS)) add({ id, title, group: msg("PDF") });
  return [...found.values()];
}

/** The shortcut of a catalog entry with the user's choice applied. */
export const chosenShortcut = (entry: CatalogEntry): string | undefined =>
  (shortcutOverrides()[entry.id] ?? entry.shortcut) || undefined;
