import {
  BookMarked,
  ChevronRight,
  Cloud,
  Folder,
  Info,
  Keyboard,
  Palette,
  Play,
  RotateCcw,
  Sparkles,
  SpellCheck,
  TextCursorInput,
  Type,
  User,
} from "lucide-solid";
import type { Component } from "solid-js";
import { For, Show, createMemo } from "solid-js";
import { commandCatalog } from "~/commands/catalog";
import { TextField } from "~/components/forms/TextField";
import { t, tn, tr } from "~/i18n";
import { compare } from "~/i18n/format";
import { TIER_SUBSTRING, TIER_WORD_PREFIX, matchTier } from "~/lib/fuzzy";
import { touchAffordances } from "~/stores/viewport-store";
import type { SettingsTarget } from "./reveal";
import {
  SECTIONS,
  SECTION_GROUPS,
  type SectionId,
  isSection,
  searchSettings,
  sectionsHere,
} from "./settings-index";

const ICONS: Record<SectionId, Component<{ size?: number; class?: string }>> = {
  appearance: Palette,
  editor: Type,
  compile: Play,
  "int-grammar": SpellCheck,
  shortcuts: Keyboard,
  snippets: TextCursorInput,
  "projects-files": Folder,
  "int-references": BookMarked,
  "int-cloud": Cloud,
  "int-ai": Sparkles,
  profile: User,
  reset: RotateCcw,
  about: Info,
};

interface Item {
  label: string;
  /** Where it is, for a result that is not a section itself. */
  within?: string;
  target: SettingsTarget;
}

/** The keyboard section has a row for every command, found by its name. */
const findCommands = (text: string): Item[] => {
  const query = text.trim();
  const least = query.length > 2 ? TIER_SUBSTRING : TIER_WORD_PREFIX;
  const within = SECTIONS.shortcuts.label;
  return commandCatalog()
    .filter((c) => [c.title, tr(c.title)].some((name) => (matchTier(query, name) ?? 0) >= least))
    .map((c): Item => ({
      label: tr(c.title),
      within,
      target: { section: "shortcuts", command: c.id },
    }))
    .sort((a, b) => compare(a.label, b.label));
};

/**
 * The list of sections with the search above it. With a query, the list is
 * what was found, down to the single row.
 */
export const SettingsNav: Component<{
  query: string;
  onQuery: (text: string) => void;
  /** The section beside the list. None where the list has the screen to itself. */
  active?: SectionId;
  onOpen: (target: SettingsTarget) => void;
  listRef?: (el: HTMLElement) => void;
}> = (props) => {
  let root: HTMLDivElement | undefined;
  const searching = () => props.query.trim() !== "";

  const groups = createMemo<{ label: string; items: Item[] }[]>(() => {
    if (!searching()) {
      const here = new Set(sectionsHere());
      return SECTION_GROUPS.map((g) => ({
        label: tr(g.label),
        items: g.sections
          .filter((id) => here.has(id))
          .map((id) => ({ label: SECTIONS[id].label, target: { section: id } })),
      }));
    }
    return [
      {
        label: t("Settings"),
        items: searchSettings(props.query).map(({ id, label, section }) =>
          isSection(id)
            ? { label, target: { section } }
            : { label, within: SECTIONS[section].label, target: { section, setting: id } },
        ),
      },
      { label: t("Shortcuts"), items: findCommands(props.query) },
    ].filter((g) => g.items.length > 0);
  });
  const found = () => groups().reduce((n, g) => n + g.items.length, 0);

  const onKeyDown = (e: KeyboardEvent) => {
    const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    if (!step || !root) return;
    const stops = [...root.querySelectorAll<HTMLElement>("input, button")];
    const next = stops[stops.indexOf(document.activeElement as HTMLElement) + step];
    if (!next) return;
    e.preventDefault();
    next.focus();
  };

  return (
    <div ref={root} class="flex min-h-0 flex-1 flex-col" onKeyDown={onKeyDown}>
      <div class="p-2 pb-0">
        <TextField
          label={t("Search settings")}
          hideLabel
          size="sm"
          type="search"
          placeholder={t("Search settings")}
          value={props.query}
          onInput={(e) => props.onQuery(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || e.isComposing) return;
            const first = groups()[0]?.items[0];
            if (searching() && first) props.onOpen(first.target);
          }}
        />
        <div role="status" class="sr-only">
          {searching() ? tn(found(), "{n} found", "{n} found") : ""}
        </div>
      </div>
      <nav
        ref={props.listRef}
        aria-label={t("Settings")}
        class="scroll flex-1 space-y-3.5 overflow-auto p-2 pt-3"
      >
        <For
          each={groups()}
          fallback={
            <p class="px-2 py-3 text-sm text-fg-2">
              {t('No setting matches "{query}".', { query: props.query.trim() })}
            </p>
          }
        >
          {(group) => (
            <div>
              <div class="label-xs mb-1.5 px-2 text-fg-3">{group.label}</div>
              <For each={group.items}>
                {(item) => {
                  const Icon = ICONS[item.target.section];
                  const isActive = () => !item.within && props.active === item.target.section;
                  return (
                    <button
                      type="button"
                      onClick={() => props.onOpen(item.target)}
                      aria-current={isActive() ? "page" : undefined}
                      class={`lift relative flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-base ${
                        isActive()
                          ? "side-active bg-[var(--color-selection-bg)] font-medium text-fg-1"
                          : "text-fg-2 hover:bg-[var(--color-control-fill)]"
                      }`}
                      style={{
                        "min-height": touchAffordances() ? "44px" : "var(--ui-row)",
                      }}
                    >
                      <Icon class="ui-icon-menu flex-shrink-0" />
                      <span class="min-w-0 flex-1">
                        <span class={item.within ? "block text-sm text-fg-1" : ""}>
                          {item.label}
                        </span>
                        <Show when={item.within}>
                          <span class="block text-xs text-fg-3">{item.within}</span>
                        </Show>
                      </span>
                      <Show when={!props.active}>
                        <ChevronRight size={14} class="flex-shrink-0" style={{ opacity: 0.5 }} />
                      </Show>
                    </button>
                  );
                }}
              </For>
            </div>
          )}
        </For>
      </nav>
    </div>
  );
};
