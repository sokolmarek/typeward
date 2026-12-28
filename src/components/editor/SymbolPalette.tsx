import { Popover } from "@kobalte/core/popover";
import { X } from "lucide-solid";
import type { Component } from "solid-js";
import {
  For,
  Show,
  createEffect,
  createMemo,
  createSelector,
  createSignal,
  createUniqueId,
  on,
  onCleanup,
  untrack,
} from "solid-js";
import { activeFormattingLanguage } from "~/commands/format-actions";
import { setSymbolsOpen, symbolsAsked, symbolsOpen } from "~/commands/palette-store";
import { Switch } from "~/components/forms/Switch";
import { IconButton } from "~/components/primitives/IconButton";
import { t } from "~/i18n";
import { renderMath } from "~/lib/editing/math-render";
import { offerPackages } from "~/lib/editing/packages";
import { inBackground } from "~/lib/in-background";
import { insertSymbol } from "~/lib/symbols/insert";
import {
  findSymbols,
  SYMBOL_GROUPS,
  symbolName,
  symbolSource,
  type MathSymbol,
} from "~/lib/symbols/symbols";
import { getActiveEditorView } from "~/stores/editor-view-store";
import { touchAffordances } from "~/stores/viewport-store";

const COLUMNS = 10;
const RECENT_KEY = "typeward.recent-symbols";
const KEEP_OPEN_KEY = "typeward.symbols-keep-open";
/** Two rows. */
const RECENT_MAX = 2 * COLUMNS;

const ALL = SYMBOL_GROUPS.flatMap((group) => group.symbols);

function storedRecent(): MathSymbol[] {
  try {
    const names: unknown = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
    if (!Array.isArray(names)) return [];
    return names.flatMap((name) => ALL.find((s) => s.latex === name) ?? []).slice(0, RECENT_MAX);
  } catch {
    return [];
  }
}

function store(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Without storage, it is forgotten with the session.
  }
}

const drawings = new Map<MathSymbol, Node>();

/** The symbol as it is typeset. Text stays in the font of the interface. */
function drawing(symbol: MathSymbol): Node {
  let drawn = drawings.get(symbol);
  if (!drawn) {
    const letter = /^\\math(?!ring)/.test(symbol.latex) ? "X" : "x";
    const tex = symbol.latex.replace("{}", `{${letter}}`);
    drawn =
      (symbol.text ? null : renderMath(tex, false, {})) ?? document.createTextNode(symbol.char);
    drawings.set(symbol, drawn);
  }
  return drawn.cloneNode(true);
}

/** Where the cursor is on the screen, or the editor's corner when it is not. */
function cursorRect(): DOMRect | undefined {
  const view = getActiveEditorView();
  if (!view) return undefined;
  const at = view.coordsAtPos(view.state.selection.main.head);
  const { left, top } = view.scrollDOM.getBoundingClientRect();
  return at
    ? new DOMRect(at.left, at.top, 0, at.bottom - at.top)
    : new DOMRect(left + 24, top + 24, 0, 0);
}

interface Section {
  label: string;
  symbols: MathSymbol[];
  /** Index of its first symbol among all that are shown. */
  start: number;
}

/**
 * Finds a symbol and writes it into the source. It hangs at the cursor and
 * leaves the text around it usable, so that it can stay open while somebody
 * builds a formula.
 */
export const SymbolPalette: Component = () => {
  const [query, setQuery] = createSignal("");
  const [recent, setRecent] = createSignal(storedRecent());
  const [keepOpen, setKeepOpen] = createSignal(localStorage.getItem(KEEP_OPEN_KEY) === "true");
  const [active, setActive] = createSignal(0);
  const [anchor, setAnchor] = createSignal(cursorRect());
  const isActive = createSelector(active);
  const id = createUniqueId();
  const optionId = (index: number) => `${id}-option-${index}`;
  /** Packages that were asked about since the palette opened. */
  const offered = new Set<string>();
  let content: HTMLDivElement | undefined;
  let input: HTMLInputElement | undefined;
  let list: HTMLDivElement | undefined;

  const sections = createMemo<Section[]>(() => {
    // What was just used moves to the front the next time. Now it would shift
    // everything under the pointer.
    const lately = untrack(recent);
    const groups = query().trim()
      ? [{ label: t("Results"), symbols: findSymbols(query(), lately) }]
      : [{ label: t("Recently used"), symbols: lately }, ...SYMBOL_GROUPS];
    let start = 0;
    return groups
      .filter(({ symbols }) => symbols.length > 0)
      .map((group) => {
        const section = { ...group, start };
        start += group.symbols.length;
        return section;
      });
  });
  const shown = createMemo(() => sections().flatMap((s) => s.symbols));
  const current = () => shown()[active()];

  const activate = (index: number, block: ScrollLogicalPosition = "nearest") => {
    setActive(index);
    const option = document.getElementById(optionId(index));
    // The heading above the first row of a group is part of it.
    const first = sections().find((s) => index >= s.start && index < s.start + COLUMNS);
    const target = first ? option?.closest("[role=group]")?.firstElementChild : option;
    if (block === "nearest") option?.scrollIntoView?.({ block });
    target?.scrollIntoView?.({ block });
  };

  /** The symbol above or below, in the same column or the last one there is. */
  const vertical = (step: 1 | -1): number => {
    const all = sections();
    if (all.length === 0) return 0;
    const at = all.filter((s) => s.start <= active()).length - 1;
    const { start, symbols } = all[at];
    const column = (active() - start) % COLUMNS;
    const row = Math.floor((active() - start) / COLUMNS) + step;
    const rows = Math.ceil(symbols.length / COLUMNS);
    if (row >= 0 && row < rows) {
      return start + Math.min(row * COLUMNS + column, symbols.length - 1);
    }
    const next = all[at + step];
    if (!next) return active();
    const last = step > 0 ? 0 : Math.ceil(next.symbols.length / COLUMNS) - 1;
    return next.start + Math.min(last * COLUMNS + column, next.symbols.length - 1);
  };

  const close = () => {
    const focused = content?.contains(document.activeElement);
    setSymbolsOpen(false);
    if (focused) getActiveEditorView()?.focus();
  };

  // A bibliography or a picture takes no symbols.
  createEffect(() => {
    if (!activeFormattingLanguage()) close();
  });
  onCleanup(() => setSymbolsOpen(false));

  createEffect(
    on(
      symbolsAsked,
      () => {
        input?.focus();
        input?.select();
      },
      { defer: true },
    ),
  );

  const insert = (symbol: MathSymbol) => {
    const view = getActiveEditorView();
    const lang = activeFormattingLanguage();
    if (!view || !lang || view.state.readOnly) return;
    view.dispatch(insertSymbol(view.state, symbol, lang));
    setRecent([symbol, ...recent().filter((s) => s !== symbol)].slice(0, RECENT_MAX));
    store(RECENT_KEY, recent().map((s) => s.latex));
    if (lang === "latex" && symbol.package && !offered.has(symbol.package)) {
      offered.add(symbol.package);
      inBackground(offerPackages([symbol.package], t("Inserted {symbol}", { symbol: symbolName(symbol).toLowerCase() })));
    }
    if (!keepOpen()) {
      close();
      return;
    }
    // The next search replaces this one. Selecting would also take the focus,
    // which stays in the text when that is where somebody works.
    if (document.activeElement === input) input?.select();
    requestAnimationFrame(() => {
      const cursor = cursorRect();
      const box = content?.getBoundingClientRect();
      if (!cursor || !box) return;
      const covered =
        cursor.right >= box.left &&
        cursor.left <= box.right &&
        cursor.bottom >= box.top &&
        cursor.top <= box.bottom;
      if (covered) setAnchor(cursor);
    });
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.isComposing || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
    const last = shown().length - 1;
    if (e.key === "ArrowRight") activate(Math.min(active() + 1, last));
    else if (e.key === "ArrowLeft") activate(Math.max(active() - 1, 0));
    else if (e.key === "ArrowDown") activate(vertical(1));
    else if (e.key === "ArrowUp") activate(vertical(-1));
    else if (e.key === "Enter") {
      const symbol = current();
      if (symbol) insert(symbol);
    } else return;
    e.preventDefault();
  };

  // Nothing in here takes the focus from the pointer: it stays in the search or
  // in the text, wherever somebody types.
  const cell = () => (touchAffordances() ? "h-11 w-11 text-lg" : "h-9 w-9 text-base");

  return (
    <Popover
      open={symbolsOpen()}
      onOpenChange={(open) => {
        if (!open) close();
      }}
      // A new function each time, which is what makes the popover move.
      getAnchorRect={((rect) => () => rect)(anchor())}
      placement="bottom-start"
      gutter={8}
      overflowPadding={12}
      slide
      // Next to the line it writes in, except where neither side has room for its
      // least height: there it is better on top of the line than cut off.
      overlap={window.innerHeight < 540}
    >
      <Popover.Portal>
        <Popover.Content
          ref={content}
          // Save and Compile go on working from the search field.
          data-editor-shell
          class="glass z-50 flex max-h-[var(--kb-popper-content-available-height)] min-h-[240px] max-w-[calc(100vw-24px)] flex-col rounded-lg text-fg-1 outline-none"
          classList={{ "w-[468px]": touchAffordances(), "w-[388px]": !touchAffordances() }}
          // Opaque, unlike a menu: it often lies over the page of the preview,
          // and dark letters showing through are easy to take for a symbol.
          style={{
            background:
              "linear-gradient(var(--color-popover-bg), var(--color-popover-bg)), var(--color-bg-base)",
          }}
          onOpenAutoFocus={(e) => {
            // On a touch screen the keyboard would cover the symbols.
            if (touchAffordances()) return;
            e.preventDefault();
            input?.focus();
          }}
          onCloseAutoFocus={(e) => e.preventDefault()}
          // The command palette hands its focus back while this one opens.
          onFocusOutside={(e) => e.preventDefault()}
          onPointerDownOutside={(e) => {
            const target = e.target as Element | null;
            if (keepOpen() || target?.closest?.("[data-symbol-button]")) e.preventDefault();
          }}
          onEscapeKeyDown={(e) => {
            // In the text, Escape belongs to the editor.
            if (!content?.contains(e.target as Node)) e.preventDefault();
          }}
        >
          <Popover.Title class="sr-only">{t("Insert symbol")}</Popover.Title>
          <div class="flex items-center gap-1.5 border-b border-glass-stroke p-2">
            <input
              ref={input}
              type="text"
              role="combobox"
              aria-label={t("Find a symbol")}
              aria-expanded="true"
              aria-autocomplete="list"
              aria-controls={`${id}-list`}
              aria-activedescendant={current() ? optionId(active()) : undefined}
              placeholder={t("Name, command, or character")}
              autocomplete="off"
              autocapitalize="off"
              spellcheck={false}
              value={query()}
              onInput={(e) => {
                setQuery(e.currentTarget.value);
                setActive(0);
                if (list) list.scrollTop = 0;
              }}
              onKeyDown={onKeyDown}
              class="glass-inset h-8 min-w-0 flex-1 rounded-md px-2.5 text-sm text-fg-1 outline-none placeholder:text-fg-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--color-focus-ring)]"
            />
            <IconButton label={t("Close")} touchTarget onClick={close}>
              <X size={14} />
            </IconButton>
          </div>
          <div
            role="group"
            aria-label={t("Go to a group")}
            class="flex justify-between border-b border-glass-stroke px-2 py-1"
          >
            <For each={SYMBOL_GROUPS}>
              {(group) => (
                <IconButton
                  label={group.label}
                  touchTarget
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={(e) => {
                    setQuery("");
                    const section = sections().find((s) => s.symbols === group.symbols);
                    if (section) activate(section.start, "start");
                    // From the keyboard: on to the arrow keys.
                    if (document.activeElement === e.currentTarget) input?.focus();
                  }}
                >
                  <span aria-hidden="true" class="text-sm">
                    {group.symbols[0].char}
                  </span>
                </IconButton>
              )}
            </For>
          </div>
          <div
            ref={list}
            id={`${id}-list`}
            role="listbox"
            aria-label={t("Symbols")}
            class="scroll min-h-0 flex-[0_1_260px] overflow-y-auto overflow-x-hidden px-2 pb-2"
          >
            <For
              each={sections()}
              fallback={
                <p class="px-1 py-6 text-center text-sm text-fg-3">
                  {t("No symbol has this name. Try another word for it.")}
                </p>
              }
            >
              {(section, s) => (
                <div role="group" aria-labelledby={`${id}-group-${s()}`}>
                  <div
                    id={`${id}-group-${s()}`}
                    class="px-1 pb-1 pt-2.5 text-xs font-medium text-fg-3"
                  >
                    {section.label}
                  </div>
                  <div
                    class="grid justify-start"
                    style={{ "grid-template-columns": `repeat(${COLUMNS}, auto)` }}
                  >
                    <For each={section.symbols}>
                      {(symbol, i) => {
                        const index = () => section.start + i();
                        return (
                          <div
                            id={optionId(index())}
                            role="option"
                            aria-selected={isActive(index())}
                            aria-label={symbolName(symbol)}
                            onMouseMove={() => setActive(index())}
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => insert(symbol)}
                            class={`flex cursor-pointer items-center justify-center overflow-hidden rounded-md border ${cell()} ${
                              isActive(index())
                                ? "border-[var(--color-control-stroke)] bg-[var(--color-control-fill-hover)]"
                                : "border-transparent"
                            }`}
                          >
                            <span aria-hidden="true">{drawing(symbol)}</span>
                          </div>
                        );
                      }}
                    </For>
                  </div>
                </div>
              )}
            </For>
          </div>
          <div class="flex items-center gap-3 border-t border-glass-stroke px-3 py-2">
            <div class="min-w-0 flex-1 text-xs">
              <Show when={current()} fallback={<div class="h-8" />}>
                {(symbol) => (
                  <>
                    <div class="flex items-baseline gap-2">
                      <span class="truncate text-fg-1">{symbolName(symbol())}</span>
                      <span class="mono flex-shrink-0 text-fg-2">
                        {symbolSource(symbol(), activeFormattingLanguage() ?? "latex")}
                      </span>
                    </div>
                    <div class="h-4 truncate text-fg-3">
                      <Show when={activeFormattingLanguage() === "latex" && symbol().package}>
                        {t("Needs the package {name}", { name: symbol().package! })}
                      </Show>
                    </div>
                  </>
                )}
              </Show>
            </div>
            <Switch
              label={t("Keep open")}
              checked={keepOpen()}
              onChange={(on) => {
                setKeepOpen(on);
                store(KEEP_OPEN_KEY, on);
              }}
            />
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover>
  );
};
