import { batch, createEffect, createRoot, on } from "solid-js";
import { type Msg, msg, t, tr, verbatim } from "~/i18n";
import type { Snippet, SnippetFormat } from "~/ipc";
import { inBackground } from "~/lib/in-background";
import { BUILTIN_SNIPPETS, type BuiltinSnippet } from "~/lib/snippets/builtin";
import { getActiveEditorView } from "~/stores/editor-view-store";
import { loadSnippets, snippetLanguage, snippetsFor, userSnippets } from "~/stores/snippet-store";
import { registerCommand, unregisterCommand } from "./registry";

const KIND: Record<SnippetFormat, Msg> = {
  latex: msg("LaTeX snippet"),
  typst: msg("Typst snippet"),
  markdown: msg("Markdown snippet"),
  any: msg("Snippet"),
};

function subtitleOf({ format, trigger }: Snippet): string {
  const kind = tr(KIND[format]);
  return trigger ? t("{kind}, also by typing {trigger}", { kind, trigger }) : kind;
}

const commandId = (snippet: Snippet): string => `snippet.${snippet.id}`;

function register(snippet: BuiltinSnippet): void {
  registerCommand({
    id: commandId(snippet),
    title: BUILTIN_SNIPPETS.includes(snippet) ? (snippet.name as Msg) : verbatim(snippet.name),
    // It has the trigger in it, so it is put together each time it is read.
    get subtitle() {
      return verbatim(subtitleOf(snippet));
    },
    group: msg("Snippets"),
    scope: "editor",
    when: () => {
      const lang = snippetLanguage();
      return lang !== null && getActiveEditorView() !== null && snippetsFor(lang).includes(snippet);
    },
    run: async () => {
      const { insertSnippet } = await import("~/lib/snippets/insert");
      const view = getActiveEditorView();
      if (view) insertSnippet(view, snippet);
    },
  });
}

/**
 * A command for every snippet, so that the palette finds it, a shortcut can be
 * given to it, and it can go around a selection, which no trigger can do.
 */
export function installSnippetCommands(): void {
  BUILTIN_SNIPPETS.forEach(register);
  createRoot(() =>
    createEffect(
      on(userSnippets, (snippets, before: readonly Snippet[] | undefined) => {
        batch(() => {
          before?.forEach((s) => unregisterCommand(commandId(s)));
          snippets.forEach(register);
        });
        return snippets;
      }),
    ),
  );
  inBackground(loadSnippets());
}
