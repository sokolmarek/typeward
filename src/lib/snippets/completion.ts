import {
  acceptCompletion,
  hasNextSnippetField,
  type Completion,
  type CompletionContext,
  type CompletionResult,
} from "@codemirror/autocomplete";
import { EditorState, Prec, type Extension } from "@codemirror/state";
import { type EditorView, keymap } from "@codemirror/view";
import type { FormattingLanguage } from "~/commands/format-actions";
import { editorSettings } from "~/stores/settings-store";
import { snippetLanguage, snippetsFor } from "~/stores/snippet-store";
import { type BuiltinSnippet, snippetName } from "./builtin";
import { insertSnippet } from "./insert";
import { previewSnippet } from "./template";

const WORD_START_RE = /^[\p{L}\p{N}]/u;
/** What a word trigger cannot stand behind: a word, or the start of a name. */
const JOINED_RE = /(?:[\p{L}\p{M}\p{N}\\@#.:'’<_]|[\p{L}\p{M}\p{N}]-)$/u;
/** Commands whose argument is a name and no text. */
const NAME_ARGUMENT_RE =
  /\\(?:begin|end|label|[a-zA-Z]*ref(?:range)?|[a-zA-Z]*cite[a-zA-Z]*|usepackage|RequirePackage|documentclass|input|include|includeonly|subfile|includegraphics|graphicspath|bibliography|bibliographystyle|addbibresource|pagestyle|thispagestyle|(?:re)?newcommand|newtheorem|newenvironment|url|hypersetup)\*?\s*(?:\[[^\]]*\]\s*)*\{[^{}]*$/;

const inName = (before: string, lang: FormattingLanguage): boolean =>
  lang === "latex" && NAME_ARGUMENT_RE.test(before);

interface Typed {
  snippet: BuiltinSnippet;
  /** How much of the trigger stands in front of the cursor. */
  length: number;
}

/** The snippets whose trigger, or at least the start of it, was just typed. */
function typedTriggers(state: EditorState, pos: number, lang: FormattingLanguage): Typed[] {
  const line = state.doc.lineAt(pos);
  const before = line.text.slice(0, pos - line.from);
  if (WORD_START_RE.test(line.text.slice(pos - line.from)) || inName(before, lang)) return [];
  return snippetsFor(lang)
    .flatMap((snippet) => {
      const { trigger } = snippet;
      let length = Math.min(trigger.length, before.length);
      while (length > 0 && !before.endsWith(trigger.slice(0, length))) length--;
      if (length === 0) return [];
      if (WORD_START_RE.test(trigger) && JOINED_RE.test(before.slice(0, -length))) return [];
      return [{ snippet, length }];
    })
    .sort((a, b) => b.length - a.length);
}

const wholeTrigger = ({ snippet, length }: Typed): boolean => length === snippet.trigger.length;

function asCompletion(snippet: BuiltinSnippet): Completion {
  const name = snippetName(snippet);
  return {
    // Found by its name as well when somebody asks for the list, also in English.
    label: [...new Set([snippet.trigger, name, snippet.name])].filter(Boolean).join(" "),
    displayLabel: snippet.trigger || name,
    detail: snippet.trigger ? name : undefined,
    type: "text",
    boost: 10,
    info: () => {
      const preview = document.createElement("pre");
      preview.className = "mono m-0 whitespace-pre-wrap text-xs";
      preview.textContent = previewSnippet(snippet.body);
      return preview;
    },
    apply: (view, completion, from, to) => insertSnippet(view, snippet, { from, to, completion }),
  };
}

/**
 * Offers snippets. Without being asked only once a trigger is complete, or two
 * characters into one that does not start like a word: a list that opens over
 * prose takes the Enter key away from it.
 */
export function snippetSource(ctx: CompletionContext): CompletionResult | null {
  const lang = snippetLanguage();
  if (!lang || !editorSettings().autocomplete) return null;
  const { state, pos } = ctx;
  const found = typedTriggers(state, pos, lang).filter(
    (t) => wholeTrigger(t) || (t.length > 1 && !WORD_START_RE.test(t.snippet.trigger)),
  );
  if (found.length > 0) {
    const { length } = found[0];
    return {
      from: pos - length,
      options: found.filter((t) => t.length === length).map((t) => asCompletion(t.snippet)),
    };
  }
  if (!ctx.explicit) return null;
  const line = state.doc.lineAt(pos);
  const before = line.text.slice(0, pos - line.from);
  const word = /[\p{L}\p{N}]*$/u.exec(before)![0];
  const inside = WORD_START_RE.test(line.text.slice(pos - line.from));
  const joined = JOINED_RE.test(before.slice(0, before.length - word.length));
  if (inside || joined || inName(before, lang)) return null;
  return {
    from: pos - word.length,
    options: snippetsFor(lang).map(asCompletion),
    validFor: /^[\p{L}\p{N}]*$/u,
  };
}

/** Tab behind a trigger expands it, also before the list had time to open. */
function expandTrigger(view: EditorView): boolean {
  const { state } = view;
  const { main, ranges } = state.selection;
  const lang = snippetLanguage();
  if (!lang || !editorSettings().autocomplete || state.readOnly) return false;
  if (!main.empty || ranges.length > 1) return false;
  // Between the places of a snippet, Tab goes on to the next one.
  if (hasNextSnippetField(state)) return false;
  // Vim takes no text in its normal mode.
  if (view.scrollDOM.classList.contains("cm-vimMode")) return false;
  const found = typedTriggers(state, main.head, lang).find(wholeTrigger);
  if (!found) return false;
  insertSnippet(view, found.snippet, { from: main.head - found.length, to: main.head });
  return true;
}

/**
 * Snippets in an editor. The source is for a completion list without sources of
 * its own; one that names them, as with a language server, has to name
 * `snippetSource` too.
 */
export function snippetSupport(): Extension {
  return [
    EditorState.languageData.of(() => [{ autocomplete: snippetSource }]),
    Prec.highest(
      keymap.of([{ key: "Tab", run: (view) => acceptCompletion(view) || expandTrigger(view) }]),
    ),
  ];
}
