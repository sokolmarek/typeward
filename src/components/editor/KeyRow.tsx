import { ArrowLeft, ArrowRight, ArrowRightToLine, Redo2, Undo2 } from "lucide-solid";
import { nextSnippetField } from "@codemirror/autocomplete";
import { indentMore, redo, undo, cursorCharLeft, cursorCharRight } from "@codemirror/commands";
import type { EditorView } from "@codemirror/view";
import type { Component, JSX } from "solid-js";
import { For } from "solid-js";
import { languageForFile } from "~/adapters/languages";
import { type Msg, msg, t, tr } from "~/i18n";
import { activeFile } from "~/stores/editor-store";
import { getActiveEditorView, typeText } from "~/stores/editor-view-store";

/** What each language needs all the time and a touch keyboard hides behind two taps. */
const SYMBOLS: Record<string, string[]> = {
  latex: ["\\", "{", "}", "$", "^", "_", "&", "[", "]", "%", "~", "=", "|"],
  typst: ["#", "$", "[", "]", "(", ")", "*", "_", "^", "=", "@", "<", ">", "\\"],
  markdown: ["#", "*", "_", "`", "[", "]", "(", ")", "$", "|", ">", "~"],
};
const PLAIN = ["{", "}", "=", "\"", ",", "\\", "#", "_"];

const NAMES: Record<string, Msg> = {
  "\\": msg("Insert backslash"),
  "{": msg("Insert opening brace"),
  "}": msg("Insert closing brace"),
  $: msg("Insert dollar sign"),
  "^": msg("Insert caret"),
  _: msg("Insert underscore"),
  "&": msg("Insert ampersand"),
  "[": msg("Insert opening bracket"),
  "]": msg("Insert closing bracket"),
  "%": msg("Insert percent sign"),
  "~": msg("Insert tilde"),
  "=": msg("Insert equals sign"),
  "|": msg("Insert vertical bar"),
  "#": msg("Insert hash"),
  "(": msg("Insert opening parenthesis"),
  ")": msg("Insert closing parenthesis"),
  "*": msg("Insert asterisk"),
  "@": msg("Insert at sign"),
  "<": msg("Insert less than"),
  ">": msg("Insert greater than"),
  "`": msg("Insert backtick"),
  '"': msg("Insert quotation mark"),
  ",": msg("Insert comma"),
};

interface KeyAction {
  label: Msg;
  icon: () => JSX.Element;
  run: (v: EditorView) => void;
}
const HISTORY: KeyAction[] = [
  { label: msg("Undo"), icon: () => <Undo2 size={18} />, run: undo },
  { label: msg("Redo"), icon: () => <Redo2 size={18} />, run: redo },
];
const MOVES: KeyAction[] = [
  { label: msg("Move left"), icon: () => <ArrowLeft size={18} />, run: cursorCharLeft },
  { label: msg("Move right"), icon: () => <ArrowRight size={18} />, run: cursorCharRight },
  {
    // What the key does that an on-screen keyboard does not have.
    label: msg("Next field, or indent"),
    icon: () => <ArrowRightToLine size={18} />,
    run: (v) => nextSnippetField(v) || indentMore(v),
  },
];

const symbols = (): string[] => {
  const file = activeFile();
  return (file && SYMBOLS[languageForFile(file.relPath)]) || PLAIN;
};

/** Shown above an on-screen keyboard, in place of the status bar. */
export const KeyRow: Component = () => (
  <div
    role="toolbar"
    aria-label={t("Symbols")}
    class="scroll flex h-12 flex-shrink-0 items-center gap-1 overflow-x-auto border-t border-glass-stroke px-1.5"
    // Focus has to stay in the editor, or the keyboard closes on every tap.
    onMouseDown={(e) => e.preventDefault()}
  >
    <SymbolKeys history />
  </div>
);

/** The keys alone. `history` adds Undo and Redo, for a row that has no others. */
export const SymbolKeys: Component<{ history?: boolean }> = (props) => (
  <>
    <For each={symbols()}>
      {(symbol) => (
        <Key label={tr(NAMES[symbol])} onPress={() => typeText(symbol)}>
          <span class="mono text-lg">{symbol}</span>
        </Key>
      )}
    </For>
    <span class="mx-1 h-6 w-px flex-shrink-0 bg-glass-stroke" aria-hidden />
    <For each={props.history ? [...HISTORY, ...MOVES] : MOVES}>
      {(action) => (
        <Key
          label={tr(action.label)}
          onPress={() => {
            const view = getActiveEditorView();
            if (view) action.run(view);
          }}
        >
          {action.icon()}
        </Key>
      )}
    </For>
  </>
);

const Key: Component<{ label: string; onPress: () => void; children: JSX.Element }> = (
  props,
) => (
  <button
    type="button"
    tabIndex={-1}
    aria-label={props.label}
    onClick={() => props.onPress()}
    class="flex h-10 min-w-11 flex-1 items-center justify-center rounded-lg text-fg-1 active:bg-[var(--color-control-fill-hover)]"
    style={{ background: "var(--color-control-fill)" }}
  >
    {props.children}
  </button>
);
