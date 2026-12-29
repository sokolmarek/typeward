import {
  CaseSensitive,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  Regex,
  Replace,
  ReplaceAll,
  Search,
  Square,
  WholeWord,
} from "lucide-solid";
import {
  batch,
  createEffect,
  createMemo,
  createSelector,
  createSignal,
  For,
  on,
  onCleanup,
  onMount,
  Show,
  type Component,
  type JSX,
} from "solid-js";

import { replaceMatch, replaceMatches, type Picked } from "~/commands/replace";
import { Button } from "~/components/primitives/Button";
import { Dialog } from "~/components/primitives/Dialog";
import { IconButton } from "~/components/primitives/IconButton";
import { rich, t, tn } from "~/i18n";
import { inBackground } from "~/lib/in-background";
import { openFiles, project, requestGotoSource } from "~/stores/editor-store";
import { getActiveEditorView } from "~/stores/editor-view-store";
import {
  found,
  listIsCurrent,
  replacement,
  replacing,
  runSearch,
  searchError,
  searchFocusWanted,
  searchOptions,
  searchState,
  searchSummary,
  setReplacement,
  setReplacing,
  setSearchFocusWanted,
  setSearchOptions,
  stopSearch,
  type FoundFile,
  type FoundMatch,
} from "~/stores/search-store";
import { touchAffordances } from "~/stores/viewport-store";
import { fsVersion } from "~/stores/watcher-store";

const TYPING_MS = 200;
/** Longer than a pause between two words, so that writing is not interrupted. */
const FILES_CHANGED_MS = 700;

/** Find and replace in all files of the project. */
export const SearchPanel: Component<{
  /** Resolves to whether the file is in front in the editor now. */
  onSelectFile: (relPath: string) => Promise<boolean>;
}> = (props) => {
  let field!: HTMLInputElement;
  let list: HTMLUListElement | undefined;

  const [collapsed, setCollapsed] = createSignal<ReadonlySet<string>>(new Set<string>());
  const [asking, setAsking] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  // The one row that Tab stops at.
  const [current, setCurrent] = createSignal<string | null>(null);

  // ---- Searching -----------------------------------------------------------

  let timer: ReturnType<typeof setTimeout> | undefined;
  // A search for what was just typed reads the files anyway, so a change in
  // them must not put it off.
  let typed = false;
  const searchIn = (ms: number, quietly = false) => {
    if (quietly && typed) return;
    clearTimeout(timer);
    typed = !quietly;
    timer = setTimeout(() => {
      typed = false;
      inBackground(runSearch({ quietly }));
    }, ms);
  };
  onCleanup(() => clearTimeout(timer));
  const refresh = (ms = FILES_CHANGED_MS) => {
    if (searchOptions.text && searchState() !== "stopped") searchIn(ms, true);
  };

  createEffect(
    on(
      () => [
        searchOptions.text,
        searchOptions.files,
        searchOptions.matchCase,
        searchOptions.wholeWord,
        searchOptions.regex,
      ],
      () => {
        setCurrent(null);
        searchIn(TYPING_MS);
      },
      { defer: true },
    ),
  );
  // A plain replacement is the same for every match. Groups are filled in by
  // the search.
  createEffect(
    on(
      () => (searchOptions.regex && replacing() ? replacement() : null),
      () => {
        // Also after a search that was stopped: without the groups, nothing in
        // its list can be replaced.
        if (searchOptions.text) searchIn(TYPING_MS, searchState() !== "stopped");
      },
      { defer: true },
    ),
  );
  const texts = createMemo(() => openFiles().map((f) => f.content), [], {
    equals: (a, b) => a.length === b.length && a.every((text, i) => text === b[i]),
  });
  createEffect(on([fsVersion, texts], () => refresh(), { defer: true }));
  // The search text can have changed while another tab was shown.
  onMount(() => (listIsCurrent() ? refresh(0) : searchIn(0)));

  createEffect(() => {
    if (!searchFocusWanted()) return;
    setSearchFocusWanted(false);
    field.focus();
    field.select();
  });

  // ---- Results -------------------------------------------------------------

  const total = createMemo(() => found.files.reduce((n, f) => n + f.matches.length, 0));
  const isOpen = (file: FoundFile) => !collapsed().has(file.id);
  const matchKey = (file: FoundFile, m: FoundMatch) => `${file.id}\n${m.id}`;
  const stop = createMemo(() => {
    const wanted = current();
    const [first] = found.files;
    if (wanted === null || !first) return first?.id ?? null;
    const [path, id] = wanted.split("\n");
    const file = found.files.find((f) => f.id === path);
    if (!file) return first.id;
    if (id === undefined || !isOpen(file)) return file.id;
    // The match that was here may be gone; the one before it is the closest.
    const last = file.matches[Math.min(Number(id), file.matches.length - 1)];
    return matchKey(file, last);
  });
  const isStop = createSelector(stop);
  const becomes = (m: FoundMatch) => m.replacement ?? replacement();
  const tabIndex = (key: string) => (isStop(key) ? 0 : -1);

  /** "12 matches in 3 files" */
  const matches = () =>
    t("{places} {files}", {
      places: tn(total(), "{n} match", "{n} matches"),
      files: tn(found.files.length, "in {n} file", "in {n} files"),
    });
  const status = () => {
    const n = total();
    switch (searchState()) {
      case "searching":
        return n > 0 ? t("{matches}, still searching…", { matches: matches() }) : t("Searching…");
      case "stopped":
        return n > 0 ? t("Stopped after {matches}", { matches: matches() }) : t("Stopped");
      case "done":
        return n > 0 ? matches() : t("No matches");
      default:
        return "";
    }
  };

  const toggle = (file: FoundFile) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (!next.delete(file.id)) next.add(file.id);
      return next;
    });

  const open = async (file: FoundFile, m: FoundMatch) => {
    const { from, to, line } = m;
    if (!(await props.onSelectFile(file.relPath))) return;
    requestGotoSource(file.relPath, line, { from, to });
  };

  const rows = () => [...(list?.querySelectorAll<HTMLElement>("[data-row]") ?? [])];
  const focusStop = () =>
    queueMicrotask(() => (rows().find((r) => r.tabIndex === 0) ?? field).focus());

  const onListKeyDown = (e: KeyboardEvent) => {
    const row = (e.target as HTMLElement).closest("li")?.querySelector<HTMLElement>("[data-row]");
    if (!row || e.ctrlKey || e.metaKey || e.altKey) return;
    const all = rows();
    const at = all.indexOf(row);
    const file = found.files.find((f) => f.id === row.dataset.file);
    const isFile = row.dataset.row === "file";
    let next: HTMLElement | undefined;
    switch (e.key) {
      case "ArrowDown":
        next = all[at + 1];
        break;
      case "ArrowUp":
        next = all[at - 1] ?? field;
        break;
      case "Home":
        next = all[0];
        break;
      case "End":
        next = all[all.length - 1];
        break;
      case "ArrowRight":
        if (file && isFile && !isOpen(file)) toggle(file);
        else next = all[at + 1];
        break;
      case "ArrowLeft":
        if (!isFile) next = all.find((r) => r.dataset.file === row.dataset.file);
        else if (file && isOpen(file)) toggle(file);
        break;
      default:
        return;
    }
    e.preventDefault();
    next?.focus();
  };

  // ---- Replacing -----------------------------------------------------------

  const replace = async (work: (text: string) => Promise<unknown>) => {
    if (busy()) return;
    setBusy(true);
    try {
      await work(replacement());
    } finally {
      setBusy(false);
      refresh(0);
    }
  };
  const replaceOne = (file: FoundFile, m: FoundMatch) => {
    const p = project();
    if (!p) return;
    setCurrent(matchKey(file, m));
    inBackground(replace((text) =>
      replaceMatch(p, { relPath: file.relPath, hash: file.hash, matches: [{ ...m }] }, text),
    ).then(focusStop));
  };
  const replaceIn = (files: FoundFile[]) => {
    const p = project();
    if (!p) return;
    const picked: Picked[] = files.map((f) => ({
      relPath: f.relPath,
      hash: f.hash,
      matches: f.matches.map((m) => ({ ...m })),
    }));
    return replace((text) => replaceMatches(p, picked, text));
  };
  const canReplace = () =>
    !busy() && searchState() !== "searching" && listIsCurrent() && total() > 0;

  return (
    <div class="flex h-full flex-col text-sm">
      <div
        role="search"
        aria-label={t("Search the project")}
        class="flex flex-shrink-0 flex-col gap-1.5 p-2"
        onKeyDown={(e) => {
          if (e.key === "Enter" && e.target instanceof HTMLInputElement && !e.isComposing) {
            e.preventDefault();
            searchIn(0);
          } else if (e.key === "Escape") {
            e.preventDefault();
            getActiveEditorView()?.focus();
          } else if (e.key === "ArrowDown" && e.target === field && total() > 0) {
            e.preventDefault();
            focusStop();
          }
        }}
      >
        <div class="flex items-center gap-1">
          <IconButton
            label={replacing() ? t("Hide replace") : t("Show replace")}
            size="sm"
            touchTarget
            aria-expanded={replacing()}
            class="-ml-1"
            onClick={() => setReplacing((on) => !on)}
          >
            <Show when={replacing()} fallback={<ChevronRight class="ui-icon-sm" />}>
              <ChevronDown class="ui-icon-sm" />
            </Show>
          </IconButton>
          <Field icon={Search}>
            <input
              ref={field}
              type="text"
              aria-label={t("Search the project")}
              aria-invalid={searchError() !== null}
              aria-describedby="project-search-error"
              placeholder={t("Search in all files")}
              spellcheck={false}
              autocomplete="off"
              value={searchOptions.text}
              onInput={(e) => setSearchOptions("text", e.currentTarget.value)}
              class={INPUT}
            />
            <Option
              label={t("Match case")}
              icon={CaseSensitive}
              on={searchOptions.matchCase}
              onChange={(on) => setSearchOptions("matchCase", on)}
            />
            <Option
              label={t("Whole words")}
              icon={WholeWord}
              on={searchOptions.wholeWord}
              onChange={(on) => setSearchOptions("wholeWord", on)}
            />
            <Option
              label={t("Regular expression")}
              icon={Regex}
              on={searchOptions.regex}
              onChange={(on) => setSearchOptions("regex", on)}
            />
          </Field>
        </div>
        <div id="project-search-error" aria-live="polite" class="contents">
          <Show when={searchError()}>
            <p class="pl-6 text-xs text-[var(--color-err)]">{searchError()}</p>
          </Show>
        </div>
        <Show when={replacing()}>
          <div class="flex items-center gap-1 pl-6">
            <Field icon={Replace}>
              <input
                type="text"
                aria-label={t("Replace with")}
                placeholder={t("Replace with")}
                spellcheck={false}
                autocomplete="off"
                value={replacement()}
                onInput={(e) => setReplacement(e.currentTarget.value)}
                class={INPUT}
              />
            </Field>
            <IconButton
              label={t("Replace all…")}
              size="md"
              touchTarget
              disabled={!canReplace()}
              onClick={() => setAsking(true)}
            >
              <ReplaceAll class="ui-icon-sm" />
            </IconButton>
          </div>
        </Show>
        <div class="flex pl-6">
          <Field>
            <input
              type="text"
              aria-label={t("Files to search")}
              placeholder={t("All files, or for example *.tex, !old")}
              spellcheck={false}
              autocomplete="off"
              value={searchOptions.files}
              onInput={(e) => setSearchOptions("files", e.currentTarget.value)}
              class={INPUT}
            />
          </Field>
        </div>
      </div>

      <div class="flex h-7 flex-shrink-0 items-center gap-1 pl-3 pr-2 text-xs text-fg-3">
        <span role="status" class="min-w-0 flex-1 truncate">
          {status()}
        </span>
        <Show when={searchState() === "searching"}>
          <IconButton label={t("Stop searching")} size="sm" touchTarget onClick={stopSearch}>
            <Square class="ui-icon-sm" />
          </IconButton>
        </Show>
        <Show when={found.files.length > 1}>
          <IconButton
            label={t("Collapse all")}
            size="sm"
            touchTarget
            onClick={() => setCollapsed(new Set(found.files.map((f) => f.id)))}
          >
            <ChevronsDownUp class="ui-icon-sm" />
          </IconButton>
        </Show>
      </div>

      <div class="min-h-0 flex-1 overflow-auto scroll px-1 pb-2">
        <Show when={searchSummary()}>
          {(summary) => (
            <div class="flex flex-col gap-1 px-2 text-xs leading-relaxed text-fg-2 empty:hidden">
              <Show when={summary().moreMatches}>
                <p class="pb-1">
                  {tn(
                    total(),
                    "Only the first {n} match is listed.",
                    "Only the first {n} matches are listed.",
                  )}{" "}
                  {replacing() ? `${t("Replace all changes these and no others.")} ` : ""}
                  {t("Make the search narrower to see the rest.")}
                </p>
              </Show>
              <Show when={summary().moreFiles}>
                <p class="pb-1">
                  {t(
                    "This project has too many files to search at once. Name a folder or a file type above to search the rest.",
                  )}
                </p>
              </Show>
              <Show when={summary().unread.length > 0}>
                <details class="pb-1">
                  <summary>
                    {tn(summary().unread.length, "{n} file not searched", "{n} files not searched")}
                  </summary>
                  <p>{t("Larger than 8 MB, or not saved as UTF-8 text:")}</p>
                  <ul>
                    <For each={summary().unread}>
                      {(path) => <li class="mono truncate" title={path}>{path}</li>}
                    </For>
                  </ul>
                </details>
              </Show>
            </div>
          )}
        </Show>

        <ul ref={list} aria-label={t("Matches")} onKeyDown={onListKeyDown}>
          <For each={found.files}>
            {(file) => (
              <li>
                <div class="group flex items-center rounded-md hover:bg-[var(--color-control-fill)]">
                  <button
                    type="button"
                    data-row="file"
                    data-file={file.id}
                    aria-expanded={isOpen(file)}
                    title={file.relPath}
                    tabIndex={tabIndex(file.id)}
                    onFocus={() => setCurrent(file.id)}
                    onClick={() => toggle(file)}
                    class="flex min-w-0 flex-1 items-center gap-1 rounded-md px-1 py-1 text-left"
                    classList={{ "min-h-11": touchAffordances() }}
                  >
                    <Show when={isOpen(file)} fallback={<ChevronRight class={CHEVRON} />}>
                      <ChevronDown class={CHEVRON} />
                    </Show>
                    <span class="flex-shrink-0 truncate font-medium text-fg-1">
                      {file.relPath.split("/").pop()}
                    </span>
                    <span class="min-w-0 flex-1 truncate text-xs text-fg-3">
                      {file.relPath.split("/").slice(0, -1).join("/")}
                    </span>
                    <span class="mono flex-shrink-0 px-1 text-xs text-fg-3">
                      <span class="sr-only">, {t("matches:")} </span>
                      {file.matches.length}
                    </span>
                  </button>
                  <Show when={replacing()}>
                    <RowAction
                      label={t("Replace all in {file}", { file: file.relPath.split("/").pop()! })}
                      icon={ReplaceAll}
                      tabIndex={tabIndex(file.id)}
                      disabled={!canReplace()}
                      onClick={() => {
                        setCurrent(file.id);
                        inBackground(replaceIn([file])?.then(focusStop));
                      }}
                    />
                  </Show>
                </div>
                <Show when={isOpen(file)}>
                  <ul>
                    <For each={file.matches}>
                      {(m) => (
                        <li class="group flex items-center rounded-md hover:bg-[var(--color-control-fill)]">
                          <button
                            type="button"
                            data-row="match"
                            data-file={file.id}
                            tabIndex={tabIndex(matchKey(file, m))}
                            onFocus={() => setCurrent(matchKey(file, m))}
                            onClick={() => inBackground(open(file, m))}
                            class="mono flex min-w-0 flex-1 items-center gap-2 rounded-md py-1 pl-1 pr-1 text-left text-xs"
                            classList={{ "min-h-11": touchAffordances() }}
                          >
                            <span class="w-7 flex-shrink-0 text-right text-fg-3">
                              <span class="sr-only">{t("Line")} </span>
                              {m.line}
                            </span>
                            <span
                              class="min-w-0 flex-1 truncate whitespace-pre text-fg-2"
                              title={[m.found, ...(replacing() ? [becomes(m)] : [])]
                                .map((text) => `${m.before}${text}${m.after}`)
                                .join("\n")}
                            >
                              {shorter(m.before)}
                              <Show
                                when={replacing()}
                                fallback={<mark class={FOUND}>{oneLine(m.found)}</mark>}
                              >
                                <del class={REMOVED}>{oneLine(m.found)}</del>
                                <span class="sr-only"> {t("becomes##between a match and its replacement")} </span>
                                <ins class={ADDED}>{oneLine(becomes(m))}</ins>
                              </Show>
                              {m.after}
                            </span>
                          </button>
                          <Show when={replacing()}>
                            <RowAction
                              label={t("Replace this match")}
                              icon={Replace}
                              tabIndex={tabIndex(matchKey(file, m))}
                              disabled={!canReplace()}
                              onClick={() => replaceOne(file, m)}
                            />
                          </Show>
                        </li>
                      )}
                    </For>
                  </ul>
                </Show>
              </li>
            )}
          </For>
        </ul>
      </div>

      <Dialog
        open={asking()}
        onOpenChange={setAsking}
        onCloseAutoFocus={(e) => {
          if (!busy()) return;
          // The button that opened this has nothing left to do.
          e.preventDefault();
          field.focus();
        }}
        title={t("Replace {matches}?", { matches: matches() })}
        widthClass="w-[460px]"
        footer={
          <>
            <Button variant="ghost" size="sm" onClick={() => setAsking(false)}>
              {t("Cancel")}
            </Button>
            <Button
              variant="primary"
              size="sm"
              disabled={!canReplace()}
              onClick={() => {
                batch(() => {
                  setAsking(false);
                  inBackground(replaceIn([...found.files]));
                });
              }}
            >
              {t("Replace all")}
            </Button>
          </>
        }
      >
        <div class="flex flex-col gap-2 text-sm leading-relaxed text-fg-2">
          <p class="break-words">
            <Show
              when={!searchOptions.regex}
              fallback={t("Every match changes as the list shows.")}
            >
              <Show
                when={replacement()}
                fallback={rich("<a>{found}</a> is removed.", { a: removed }, {
                  found: searchOptions.text,
                })}
              >
                {rich(
                  "<a>{found}</a> becomes <b>{replacement}</b>",
                  { a: removed, b: (text) => <ins class={ADDED}>{text}</ins> },
                  { found: searchOptions.text, replacement: replacement() },
                )}
              </Show>
            </Show>
          </p>
          <p>
            {t(
              "Open files change in the editor, where undo takes it back. The project history keeps the present text of all others, so you can restore them.",
            )}
          </p>
        </div>
      </Dialog>
    </div>
  );
};

const INPUT =
  "h-full min-w-0 flex-1 bg-transparent text-sm text-fg-1 placeholder:text-fg-3 outline-none";
const CHEVRON = "ui-icon-sm flex-shrink-0 text-fg-3";
const FOUND =
  "rounded-sm bg-[color-mix(in_srgb,var(--color-accent-1)_30%,transparent)] text-fg-1";
const REMOVED =
  "rounded-sm bg-[color-mix(in_srgb,var(--color-err)_22%,transparent)] text-fg-1 line-through";
const ADDED =
  "rounded-sm bg-[color-mix(in_srgb,var(--color-ok)_26%,transparent)] text-fg-1 no-underline";

const removed = (text: string) => <del class={REMOVED}>{text}</del>;

/** The match itself has to be in view in a narrow sidebar, and its replacement next to it. */
const shorter = (before: string) => (before.length > 14 ? `…${before.slice(-12)}` : before);
/** A match that spans lines is shown in one. */
const oneLine = (text: string) => text.replaceAll("\n", "↵");

const Field: Component<{
  icon?: Component<{ class?: string }>;
  children: JSX.Element;
}> = (props) => (
  <div
    class="glass-inset flex min-w-0 flex-1 items-center gap-1 rounded-md pl-2 pr-1 focus-within:ring-1 focus-within:ring-[var(--color-accent-1)]"
    style={{ height: touchAffordances() ? "44px" : "var(--ui-row-sm)" }}
  >
    <Show when={props.icon}>
      {(icon) => {
        const Icon = icon();
        return <Icon class="ui-icon-sm mr-0.5 flex-shrink-0 text-fg-3" />;
      }}
    </Show>
    {props.children}
  </div>
);

const Option: Component<{
  label: string;
  icon: Component<{ class?: string }>;
  on: boolean;
  onChange: (on: boolean) => void;
}> = (props) => (
  <IconButton
    label={props.label}
    size="sm"
    aria-pressed={props.on}
    onClick={() => props.onChange(!props.on)}
    class={`${touchAffordances() ? "min-h-11 min-w-8" : ""} ${
      props.on
        ? "bg-[color-mix(in_srgb,var(--color-accent-1)_24%,transparent)] text-fg-1"
        : ""
    }`}
  >
    <props.icon class="ui-icon-sm" />
  </IconButton>
);

/** Without a tooltip component: there can be two thousand of these. */
const RowAction: Component<{
  label: string;
  icon: Component<{ class?: string }>;
  tabIndex: number;
  disabled: boolean;
  onClick: () => void;
}> = (props) => (
  <button
    type="button"
    aria-label={props.label}
    title={props.label}
    tabIndex={props.tabIndex}
    disabled={props.disabled}
    onClick={() => props.onClick()}
    class="mr-1 flex flex-shrink-0 items-center justify-center rounded text-fg-3 hover:bg-[var(--color-control-fill-hover)] hover:text-fg-1"
    classList={{
      "h-6 w-6 opacity-0 focus-visible:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100":
        !touchAffordances(),
      "h-11 w-11": touchAffordances(),
    }}
  >
    <props.icon class="ui-icon-sm" />
  </button>
);
