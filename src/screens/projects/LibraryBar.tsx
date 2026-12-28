import {
  Bell,
  Command,
  Ellipsis,
  Import,
  LayoutGrid,
  LayoutTemplate,
  PanelLeft,
  Plus,
  Search,
  Settings,
  X,
} from "lucide-solid";
import type { Component } from "solid-js";
import { Show, onCleanup } from "solid-js";
import { togglePalette } from "~/commands/palette-store";
import type { LibrarySelection } from "~/components/projects/library-selection";
import { t, tn } from "~/i18n";
import { PAGE_SIZES, nearestPageSize, scalesPage, stepInterfaceSize } from "~/lib/interface-size";
import { layoutIsOffered, setLayoutChoice } from "~/stores/layout-mode";
import { openNotifications, unreadCount } from "~/stores/notifications-store";
import { setUiScale, uiScale } from "~/stores/settings-store";
import { softKeyboardOpen, viewportWidth } from "~/stores/viewport-store";
import { spaces } from "~/stores/workspace-store";
import { BarButton } from "../editor/tablet/BarButton";
import { BarFrame } from "../editor/tablet/BarFrame";
import { Sheet } from "../editor/tablet/Sheet";
import { SheetRow } from "../editor/tablet/SheetRow";
import { Stepper } from "../editor/tablet/Stepper";
import { showPanel } from "../editor/tablet/state";

/** Below this, what is used least moves into the More sheet. */
const ROOMY = 800;

function nameOf(selection: LibrarySelection): string {
  switch (selection.kind) {
    case "all":
      return t("All projects");
    case "archive":
      return t("Archive##where the archived projects are");
    case "trash":
      return t("Trash");
    case "tag":
      return `#${selection.tag}`;
    case "space":
      return spaces().find((space) => space.id === selection.id)?.name ?? t("Space##a group of projects");
  }
}

/** The library's part of the tablet layout: what the top bar and the sidebar
 *  have in the desktop layout, within reach of the thumbs. */
export const LibraryBar: Component<{
  selection: LibrarySelection;
  filtersOpen: boolean;
  onFilters: () => void;
  search: string;
  onSearch: (text: string) => void;
  onImport: () => void;
  onSettings: () => void;
  onNew: () => void;
}> = (props) => {
  const roomy = () => viewportWidth() >= ROOMY;
  onCleanup(() => showPanel(null));
  return (
    <BarFrame label={t("Library")}>
      <button
        type="button"
        data-library-toggle
        aria-label={t("{view}. Library filters", { view: nameOf(props.selection) })}
        aria-haspopup="dialog"
        aria-expanded={props.filtersOpen}
        onClick={() => props.onFilters()}
        class="flex h-12 min-w-12 max-w-56 flex-shrink-0 items-center justify-center gap-2 rounded-xl px-3 text-base text-fg-1 active:bg-[var(--color-control-fill-hover)]"
        classList={{ "bg-[var(--color-control-fill-hover)]": props.filtersOpen }}
      >
        <PanelLeft size={22} class="flex-shrink-0" />
        <Show when={roomy() || props.selection.kind !== "all"}>
          <span class="truncate">{nameOf(props.selection)}</span>
        </Show>
      </button>
      <label class="flex h-12 min-w-0 max-w-[460px] flex-1 items-center gap-2 rounded-xl border border-glass-stroke px-3">
        <Search size={18} class="flex-shrink-0 text-fg-3" />
        <input
          type="text"
          value={props.search}
          placeholder={t("Search projects")}
          aria-label={t("Search projects")}
          spellcheck={false}
          autocomplete="off"
          enterkeyhint="search"
          onInput={(e) => props.onSearch(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.isComposing) return;
            if (e.key === "Enter") e.currentTarget.blur();
            else if (e.key === "Escape") {
              e.preventDefault();
              if (props.search) props.onSearch("");
              else e.currentTarget.blur();
            }
          }}
          class="h-full min-w-0 flex-1 bg-transparent text-base text-fg-1 outline-none placeholder:text-fg-3"
        />
        <Show when={props.search}>
          <button
            type="button"
            aria-label={t("Clear search")}
            onClick={() => props.onSearch("")}
            class="-mr-2 flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-lg text-fg-3"
          >
            <X size={18} />
          </button>
        </Show>
      </label>
      <div class="flex-1" />
      <Show when={!softKeyboardOpen()}>
        <Show when={roomy()}>
          <BarButton label={t("Import a project")} onClick={() => props.onImport()}>
            <Import size={22} />
          </BarButton>
        </Show>
        <BarButton label={t("Settings")} onClick={() => props.onSettings()}>
          <Settings size={22} />
        </BarButton>
        <BarButton
          label={
            unreadCount() > 0
              ? tn(unreadCount(), "More, {n} notification", "More, {n} notifications")
              : t("More")
          }
          opens="more"
        >
          <span class="relative">
            <Ellipsis size={22} />
            <Show when={unreadCount() > 0}>
              <span class="absolute -right-1.5 -top-1.5 h-2 w-2 rounded-full bg-[var(--color-err)]" />
            </Show>
          </span>
        </BarButton>
      </Show>
      <button
        type="button"
        aria-label={t("New project")}
        onClick={() => props.onNew()}
        class={`lift accent-grad flex flex-shrink-0 items-center justify-center gap-2 rounded-xl font-semibold ${
          softKeyboardOpen() ? "h-11" : "h-12"
        } ${roomy() ? "px-4" : "w-14"}`}
      >
        <Plus size={20} stroke-width={2.2} />
        <Show when={roomy()}>
          <span class="text-base">{t("New project")}</span>
        </Show>
      </button>
    </BarFrame>
  );
};

export const LibraryMoreSheet: Component<{ onImport: () => void; onTemplates: () => void }> = (
  props,
) => {
  const leave = (what: () => void) => () => {
    showPanel(null);
    what();
  };
  const size = () => nearestPageSize(uiScale());
  return (
    <Sheet panel="more" label={t("More")} dim class="bottom-2 right-2 w-[372px] p-2">
      <SheetRow
        icon={Import}
        label={t("Import a project")}
        onSelect={leave(() => props.onImport())}
      />
      <SheetRow
        icon={LayoutGrid}
        label={t("New from a template")}
        onSelect={leave(() => props.onTemplates())}
      />
      <SheetRow
        icon={Bell}
        label={t("Notifications")}
        value={
          <Show when={unreadCount() > 0}>
            <span class="mono text-sm text-[var(--color-err)]">{unreadCount()}</span>
          </Show>
        }
        onSelect={leave(openNotifications)}
      />
      <SheetRow icon={Command} label={t("All commands")} onSelect={leave(togglePalette)} />
      <Show when={scalesPage()}>
        <SheetRow
          label={t("Interface size")}
          value={
            <Stepper
              label={t("Interface size")}
              value={`${size()}\u00a0%`}
              atMin={size() === PAGE_SIZES[0]}
              atMax={size() === PAGE_SIZES.at(-1)}
              onStep={(d) => setUiScale(stepInterfaceSize(uiScale(), d))}
            />
          }
        />
      </Show>
      <Show when={layoutIsOffered()}>
        <SheetRow
          icon={LayoutTemplate}
          label={t("Use the desktop layout")}
          onSelect={leave(() => setLayoutChoice("desktop"))}
        />
      </Show>
    </Sheet>
  );
};
