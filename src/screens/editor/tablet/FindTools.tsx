import { findNext, findPrevious, replaceAll, replaceNext } from "@codemirror/search";
import {
  CaseSensitive,
  ChevronDown,
  ChevronUp,
  Ellipsis,
  Regex,
  Replace,
  WholeWord,
} from "lucide-solid";
import type { Component, JSX } from "solid-js";
import { For, Show, createEffect, createMemo, on, onCleanup, onMount } from "solid-js";
import { t } from "~/i18n";
import { type Find, countMatches, currentFind, setFind } from "~/lib/editing/find";
import { matches as matchesShortcut } from "~/lib/shortcuts";
import { findChanged, getActiveEditorView } from "~/stores/editor-view-store";
import { pdfControls } from "~/stores/pdf-controls-store";
import { BarButton } from "./BarButton";
import { BAR_BACKGROUND, keepFocus } from "./BarFrame";
import { LEAVE_OUT } from "./bar-fit";
import {
  type Scope,
  canFind,
  canReplace,
  findInProject,
  findIsNarrow,
  finding,
  replacing,
  setReplacing,
  startFind,
} from "./find-state";

const NOTHING: Find = {
  search: "",
  replace: "",
  caseSensitive: false,
  wholeWord: false,
  regexp: false,
};

const inFile = (): Find => {
  findChanged();
  const view = getActiveEditorView();
  return view ? currentFind(view.state) : NOTHING;
};
const change = (part: Partial<Find>) => {
  const view = getActiveEditorView();
  if (view) setFind(view, { ...currentFind(view.state), ...part });
};

const FIELD =
  "h-11 min-w-0 flex-1 bg-transparent text-base text-fg-1 outline-none placeholder:text-fg-3";

/** The search of the PDF, while that is what is looked through. */
const pdf = () => (finding() === "pdf" ? pdfControls()?.search : undefined);
const matchCase = () => pdf()?.matchCase() ?? inFile().caseSensitive;

const allMatches = () => {
  const search = pdf();
  if (search) {
    return { count: search.count(), position: search.position(), more: search.scanning() };
  }
  findChanged();
  const view = getActiveEditorView();
  return view ? countMatches(view.state) : { count: 0, position: 0, more: false };
};
const step = (direction: 1 | -1) => {
  const search = pdf();
  if (search) {
    search.step(direction);
    return;
  }
  const view = getActiveEditorView();
  if (view) (direction > 0 ? findNext : findPrevious)(view);
};

const MatchCase: Component = () => (
  <BarButton
    label={t("Match case")}
    aria-pressed={matchCase()}
    on={matchCase()}
    onClick={() => {
      const search = pdf();
      if (search) search.setMatchCase(!search.matchCase());
      else change({ caseSensitive: !matchCase() });
    }}
  >
    <CaseSensitive size={22} />
  </BarButton>
);
const PreviousMatch: Component = () => (
  <BarButton
    label={t("Previous match")}
    disabled={allMatches().count === 0}
    onClick={() => step(-1)}
  >
    <ChevronUp size={22} />
  </BarButton>
);

/** The middle of the bar while something is looked for: where, what, and the way
 *  through the matches. One field for the file and the PDF. */
export const FindTools: Component<{ leftOut: (step: number) => boolean }> = (props) => {
  let input!: HTMLInputElement;
  const text = () => pdf()?.query() ?? inFile().search;
  const matches = createMemo(allMatches);
  const status = () => {
    const { count, position, more } = matches();
    if (!text().trim()) return "";
    if (count === 0) return more ? t("Searching") : t("No results");
    const all = `${count}${more ? "+" : ""}`;
    return position > 0 ? t("{position} of {count}", { position, count: all }) : all;
  };
  const none = () => text().trim() !== "" && matches().count === 0 && !matches().more;

  const look = (what: string) => {
    const search = pdf();
    if (search) search.setQuery(what);
    else change({ search: what });
  };

  const focus = () => {
    input.focus();
    input.select();
  };
  onMount(() => {
    focus();
    // Asking again goes back to the field, as it does in the desktop layout.
    const onKey = (e: KeyboardEvent) => {
      if (!matchesShortcut(e, "Mod+F")) return;
      e.preventDefault();
      e.stopPropagation();
      focus();
    };
    document.addEventListener("keydown", onKey, true);
    onCleanup(() => document.removeEventListener("keydown", onKey, true));
  });
  createEffect(on(finding, focus, { defer: true }));

  const scopes: Scope[] = ["file", "pdf"];

  return (
    <div role="search" aria-label={t("Find")} class="flex min-w-0 flex-1 items-center gap-1">
      <Show when={!props.leftOut(LEAVE_OUT.findScope)}>
        <div
          role="group"
          aria-label={t("Find in##where to look")}
          class="flex h-11 flex-shrink-0 items-center rounded-xl bg-[var(--color-control-fill)] p-0.5"
        >
          <For each={scopes}>
            {(scope) => (
              <ScopeButton
                label={scope === "file" ? t("File") : "PDF"}
                on={finding() === scope}
                disabled={!canFind(scope)}
                onClick={() => startFind(scope, text())}
              />
            )}
          </For>
          <Show when={!props.leftOut(LEAVE_OUT.findProject)}>
            <ScopeButton label={t("Project")} on={false} onClick={() => findInProject(text())} />
          </Show>
        </div>
      </Show>
      <div class="flex h-11 min-w-32 flex-1 items-center gap-2 rounded-xl border border-glass-stroke px-3">
        <input
          ref={input}
          type="text"
          value={text()}
          placeholder={finding() === "pdf" ? t("Find in the PDF") : t("Find in the file")}
          aria-label={finding() === "pdf" ? t("Find in the PDF") : t("Find in the file")}
          spellcheck={false}
          autocomplete="off"
          autocapitalize="off"
          enterkeyhint="search"
          onInput={(e) => look(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || e.isComposing) return;
            e.preventDefault();
            step(e.shiftKey ? -1 : 1);
          }}
          class={FIELD}
        />
        <span
          role="status"
          class={`mono flex-shrink-0 whitespace-nowrap text-sm tabular-nums ${
            none() ? "text-[var(--color-err)]" : "text-fg-3"
          }`}
        >
          {status()}
        </span>
      </div>
      <Show when={!findIsNarrow()}>
        <MatchCase />
        <PreviousMatch />
      </Show>
      <BarButton label={t("Next match")} disabled={matches().count === 0} onClick={() => step(1)}>
        <ChevronDown size={22} />
      </BarButton>
      <Show when={canReplace() || findIsNarrow()}>
        <BarButton
          label={canReplace() ? t("Replace") : t("Search options")}
          aria-expanded={replacing()}
          on={replacing()}
          onClick={() => setReplacing(!replacing())}
        >
          <Show when={canReplace()} fallback={<Ellipsis size={20} />}>
            <Replace size={20} />
          </Show>
        </BarButton>
      </Show>
    </div>
  );
};

const ScopeButton: Component<{
  label: string;
  on: boolean;
  disabled?: boolean;
  onClick: () => void;
}> = (props) => (
  <button
    type="button"
    aria-pressed={props.on}
    disabled={props.disabled}
    onClick={() => props.onClick()}
    class={`h-10 rounded-[10px] px-3 text-sm font-medium disabled:pointer-events-none disabled:opacity-[var(--ui-disabled-opacity)] ${
      props.on ? "bg-[var(--color-control-fill-hover)] text-fg-1" : "text-fg-2"
    }`}
  >
    {props.label}
  </button>
);

/** A second row above the bar: replacing, and what a narrow bar has no room for. */
export const ReplaceRow: Component = () => {
  const run = (what: typeof replaceNext) => () => {
    const view = getActiveEditorView();
    if (view) what(view);
  };
  const none = () => {
    findChanged();
    const view = getActiveEditorView();
    return !view || countMatches(view.state).count === 0;
  };
  const wide = (label: string, onClick: () => void): JSX.Element => (
    <button
      type="button"
      disabled={none()}
      onClick={onClick}
      class="h-11 flex-shrink-0 rounded-xl bg-[var(--color-control-fill)] px-4 text-base text-fg-1 active:bg-[var(--color-control-fill-hover)] disabled:pointer-events-none disabled:opacity-[var(--ui-disabled-opacity)]"
    >
      {label}
    </button>
  );
  return (
    <div
      role="group"
      aria-label={canReplace() ? t("Replace") : t("Search options")}
      class="flex min-h-13 flex-shrink-0 flex-wrap items-center gap-1 border-t border-glass-stroke px-2 py-1"
      style={{ background: BAR_BACKGROUND }}
      onMouseDown={keepFocus}
    >
      <Show when={findIsNarrow()}>
        <PreviousMatch />
        <MatchCase />
      </Show>
      <Show when={canReplace()}>
        <BarButton
          label={t("Whole word")}
          aria-pressed={inFile().wholeWord}
          on={inFile().wholeWord}
          onClick={() => change({ wholeWord: !inFile().wholeWord })}
        >
          <WholeWord size={22} />
        </BarButton>
        <BarButton
          label={t("Regular expression")}
          aria-pressed={inFile().regexp}
          on={inFile().regexp}
          onClick={() => change({ regexp: !inFile().regexp })}
        >
          <Regex size={20} />
        </BarButton>
        <div class="flex h-11 min-w-32 flex-1 items-center rounded-xl border border-glass-stroke px-3">
          <input
            type="text"
            value={inFile().replace}
            placeholder={t("Replace with")}
            aria-label={t("Replace with")}
            spellcheck={false}
            autocomplete="off"
            autocapitalize="off"
            onInput={(e) => change({ replace: e.currentTarget.value })}
            onKeyDown={(e) => {
              if (e.key !== "Enter" || e.isComposing) return;
              e.preventDefault();
              run(replaceNext)();
            }}
            class={FIELD}
          />
        </div>
        {wide(t("Replace"), run(replaceNext))}
        {wide(t("Replace all"), run(replaceAll))}
      </Show>
    </div>
  );
};
