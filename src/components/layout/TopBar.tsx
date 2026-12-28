import { Bell, Search, Settings as SettingsIcon, SquareChevronRight, X } from "lucide-solid";
import type { Component } from "solid-js";
import { Show } from "solid-js";
import { openPalette } from "~/commands/actions";
import { shortcutOf, withShortcut } from "~/commands/registry";
import { PaletteButton } from "~/components/layout/PaletteButton";
import { IconButton } from "~/components/primitives/IconButton";
import { KbdHint } from "~/components/primitives/KbdHint";
import { SyncStatusBadge } from "~/components/sync/SyncStatusBadge";
import { GitStatusBar } from "~/components/vcs/GitStatusBar";
import { t } from "~/i18n";
import { notifOpen } from "~/stores/notifications-store";
import { hasKeyboard, touchAffordances } from "~/stores/viewport-store";

interface TopBarProps {
  /** Triggered when the user clicks the gear. */
  onOpenSettings?: () => void;
  /** Triggered when the user clicks the bell. The Projects screen wires
   *  this to the notifications panel toggle; other screens may ignore it. */
  onToggleNotifications?: () => void;
  /** Optional unread notification count badge. */
  notifications?: number;
  /** When present, the center slot becomes a real library-search input (Projects
   *  screen) instead of the palette button, which then sits at its right end. */
  search?: { value: string; onInput: (v: string) => void };
}

/**
 * Window chrome for Projects + Settings shells. Centered global search; right
 * cluster has bell (toggles notifications panel on Projects screen) and
 * settings gear. Traffic lights + brand cluster + workspace pill were removed
 * 2026-05-15 (Tauri owns chrome; brand belongs in the product, not the bar).
 *
 * Icon sizes consume `--ui-icon-chrome` via the `.ui-icon-chrome` utility,
 * so density swaps re-flow correctly.
 */
export const TopBar: Component<TopBarProps> = (props) => {
  return (
    <div
      // The field is in the middle as long as there is room beside it for the
      // buttons, and gives way to them in a narrow window.
      class="glass safe-bar relative grid h-[52px] grid-cols-[minmax(0,1fr)_minmax(0,640px)_minmax(max-content,1fr)] items-center gap-2 border-b border-glass-stroke px-4"
      style={{ background: "var(--color-topbar-bg)" }}
    >
      {/* Centered slot. On the Projects screen (search prop present) this is the
        live library-search input; elsewhere it's the palette button. Both share
        the same shell size so window chrome stays stable across screens. */}
      <div class="col-start-2">
        <Show
          when={props.search}
          fallback={
            <PaletteButton
              label={t("Search commands and projects…")}
              class="h-9 w-full rounded-lg"
            />
          }
        >
          {(search) => (
            <div class="glass-soft flex h-9 w-full items-center gap-2.5 rounded-lg px-3 text-sm focus-within:ring-1 focus-within:ring-[var(--color-accent-1)]">
              <Search class="ui-icon-chrome flex-shrink-0 text-fg-3" style={{ opacity: 0.6 }} />
              <input
                type="text"
                value={search().value}
                placeholder={t("Search projects…")}
                aria-label={t("Search projects")}
                onInput={(e) => search().onInput(e.currentTarget.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    if (search().value) {
                      e.stopPropagation();
                      search().onInput("");
                    } else {
                      e.currentTarget.blur();
                    }
                  }
                }}
                class="min-w-0 flex-1 bg-transparent text-fg-1 placeholder:text-fg-3 outline-none"
              />
              <Show when={search().value}>
                <button
                  type="button"
                  onClick={() => search().onInput("")}
                  aria-label={t("Clear search")}
                  class="lift flex h-6 w-6 flex-shrink-0 items-center justify-center rounded text-fg-3 hover:bg-[var(--color-control-fill)] hover:text-fg-1"
                >
                  <X size={12} />
                </button>
              </Show>
              <button
                type="button"
                onClick={() => openPalette()}
                aria-label={t("Open command palette")}
                title={withShortcut(t("Command palette"), "core.togglePalette")}
                class={`lift -mr-1.5 flex flex-shrink-0 items-center justify-center gap-1.5 rounded px-1.5 text-fg-3 hover:bg-[var(--color-control-fill)] hover:text-fg-1 ${
                  touchAffordances() ? "h-9 min-w-11" : "h-6 min-w-6"
                }`}
              >
                <Show
                  when={hasKeyboard() && shortcutOf("core.togglePalette")}
                  fallback={<SquareChevronRight class="ui-icon-menu" style={{ opacity: 0.8 }} />}
                >
                  {(keys) => <KbdHint shortcut={keys()} />}
                </Show>
              </button>
            </div>
          )}
        </Show>
      </div>

      {/* Right cluster, density-sized icons. */}
      <div class={`flex items-center justify-end ${touchAffordances() ? "" : "gap-2"}`}>
        <GitStatusBar />
        <SyncStatusBadge />
        {/* Inline fg-2 keeps the chrome tint the ghost variant's text
            utilities would otherwise override. */}
        <IconButton
          label={t("Notifications")}
          size="lg"
          touchTarget
          data-notif-toggle
          aria-expanded={notifOpen()}
          onClick={() => props.onToggleNotifications?.()}
          class="relative"
          style={{ color: "var(--color-fg-2)" }}
        >
          <Bell class="ui-icon-chrome" style={{ opacity: 0.85 }} />
          <Show when={props.notifications && props.notifications > 0}>
            <span
              class="mono absolute -right-0.5 -top-0.5 rounded-full px-1 text-xs"
              style={{
                background: "color-mix(in srgb, var(--color-err) 18%, transparent)",
                color: "var(--color-err)",
              }}
            >
              {props.notifications}
            </span>
          </Show>
        </IconButton>
        <IconButton
          label={t("Settings")}
          size="lg"
          touchTarget
          onClick={() => props.onOpenSettings?.()}
          style={{ color: "var(--color-fg-2)" }}
        >
          <SettingsIcon class="ui-icon-chrome" style={{ opacity: 0.85 }} />
        </IconButton>
      </div>
    </div>
  );
};

