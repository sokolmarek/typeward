import { useNavigate } from "@solidjs/router";
import { ArrowLeft, ChevronLeft } from "lucide-solid";
import type { Component } from "solid-js";
import { Show, createComputed, createEffect, createSignal, onCleanup } from "solid-js";
import { Dynamic } from "solid-js/web";
import { AmbientBackdrop } from "~/components/layout/AmbientBackdrop";
import { TopBar } from "~/components/layout/TopBar";
import { t } from "~/i18n";
import {
  previousRoute,
  setPreviousRoute,
  setSettingsSectionIntent,
  settingsSectionIntent,
} from "~/stores/nav-store";
import { isTabletLayout } from "~/stores/layout-mode";
import { toggleNotifications, unreadCount } from "~/stores/notifications-store";
import { isTabletViewport, touchAffordances, viewportWidth } from "~/stores/viewport-store";
import { AboutPanel } from "./AboutPanel";
import { AppearancePanel } from "./AppearancePanel";
import { CompilePanel } from "./CompilePanel";
import { EditorPanel } from "./EditorPanel";
import { GrammarPanel } from "./GrammarPanel";
import { AiCard, CloudStorageCard, ReferencesCard } from "./IntegrationsPanel";
import { ProfileSection } from "./ProfileSection";
import { ProjectsFilesPanel } from "./ProjectsFilesPanel";
import { ResetPanel } from "./ResetPanel";
import { SettingsNav } from "./SettingsNav";
import { ShortcutsPanel } from "./ShortcutsPanel";
import { SnippetsPanel } from "./SnippetsPanel";
import { type SettingsTarget, clearSearchField, revealRow } from "./reveal";
import {
  SECTIONS,
  SETTINGS,
  type SectionId,
  type SettingId,
  isSection,
  sectionsHere,
} from "./settings-index";

const PANELS: Record<SectionId, Component> = {
  appearance: AppearancePanel,
  editor: EditorPanel,
  compile: CompilePanel,
  "int-grammar": GrammarPanel,
  shortcuts: ShortcutsPanel,
  snippets: SnippetsPanel,
  "projects-files": ProjectsFilesPanel,
  "int-references": ReferencesCard,
  "int-cloud": CloudStorageCard,
  "int-ai": AiCard,
  profile: ProfileSection,
  reset: ResetPanel,
  about: AboutPanel,
};

/** An upright tablet has room for the list beside a section. */
const TWO_LEVELS_TOUCH = 840;

const LAST_SECTION_KEY = "typeward.settings-section";

const isHere = (id: string | null): id is SectionId =>
  isSection(id) && sectionsHere().includes(id);

function lastSection(): SectionId {
  try {
    const saved = localStorage.getItem(LAST_SECTION_KEY);
    if (isHere(saved)) return saved;
  } catch {
    /* storage unavailable */
  }
  return "appearance";
}

/** Reads what `openSettings` was asked for: a section, or one setting. */
function parseTarget(id: string): SettingsTarget | null {
  if (isHere(id)) return { section: id };
  if (!(id in SETTINGS)) return null;
  const setting = id as SettingId;
  const { section } = SETTINGS[setting];
  return isHere(section) ? { section, setting } : null;
}

const isTextField = (el: EventTarget | null): el is HTMLInputElement | HTMLTextAreaElement =>
  el instanceof HTMLTextAreaElement ||
  (el instanceof HTMLInputElement && !["checkbox", "radio", "range"].includes(el.type));

const SettingsScreen: Component = () => {
  const navigate = useNavigate();
  const [target, setTarget] = createSignal<SettingsTarget>({ section: lastSection() });
  const active = () => target().section;
  const [query, setQuery] = createSignal("");
  let screenEl: HTMLDivElement | undefined;
  let panelEl: HTMLDivElement | undefined;

  // Below the tablet breakpoint the screen shows one level at a time: the list
  // (level 1), or one section behind a back header (level 2). On a desktop
  // both are there and `drilled` is never read.
  const [drilled, setDrilled] = createSignal(false);
  const oneLevel = () =>
    isTabletLayout() ? viewportWidth() < TWO_LEVELS_TOUCH : isTabletViewport();
  let listEl: HTMLElement | undefined;
  let savedListScroll = 0;
  const open = (next: SettingsTarget) => {
    savedListScroll = listEl?.scrollTop ?? 0;
    setTarget(next);
    setDrilled(true);
    try {
      localStorage.setItem(LAST_SECTION_KEY, next.section);
    } catch {
      /* storage unavailable */
    }
  };
  const backToList = () => {
    setDrilled(false);
    // Solid renders synchronously, so the remounted list can take its
    // scroll offset back right away.
    if (listEl) listEl.scrollTop = savedListScroll;
  };

  // One-shot deep link into a section or to a setting, also while this screen
  // is already open. On a tablet it lands on the section, not on the list.
  createComputed(() => {
    const intent = settingsSectionIntent();
    if (!intent) return;
    setSettingsSectionIntent(null);
    const next = parseTarget(intent);
    if (next) open(next);
  });

  createEffect(() => {
    const wanted = target();
    if (!wanted.setting && !wanted.command) {
      if (panelEl) panelEl.scrollTop = 0;
      return;
    }
    const frame = requestAnimationFrame(() => {
      if (panelEl) revealRow(panelEl, wanted);
    });
    onCleanup(() => cancelAnimationFrame(frame));
  });

  // Where the user came from. A deep link or a fresh start has no such place.
  const backLabel = () => {
    const prev = previousRoute();
    if (prev?.startsWith("/editor")) return t("Editor");
    if (prev === "/onboarding") return t("Setup");
    return t("Projects");
  };
  const goBack = () => {
    const prev = previousRoute();
    setPreviousRoute(null);
    navigate(prev ?? "/projects");
  };

  // Escape goes one level up. Dialogs, menus and lists prevent the default when
  // they use the key, and popovers with installDismiss stop it before it gets
  // here. The Android shell sends one for the back gesture.
  const onEscapeKeydown = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || e.defaultPrevented || e.isComposing) return;
    const from = e.target;
    if (from !== document.body && !(from instanceof Node && screenEl?.contains(from))) return;
    if (isTextField(from)) {
      if (from.type === "search" && from.value) {
        e.preventDefault();
        clearSearchField(from as HTMLInputElement);
        return;
      }
      // Some fields save what was typed when they lose the focus.
      from.blur();
      if (from.value) {
        e.preventDefault();
        return;
      }
    }
    e.preventDefault();
    if (oneLevel() && drilled()) backToList();
    else goBack();
  };
  window.addEventListener("keydown", onEscapeKeydown);
  onCleanup(() => window.removeEventListener("keydown", onEscapeKeydown));

  const Panel = () => (
    // As wide as the window, so the wheel also works beside the column.
    <div ref={panelEl} data-settings-panel class="scroll min-h-0 flex-1 overflow-auto pb-4 [scrollbar-gutter:stable_both-edges]">
      <div class="mx-auto flex w-full max-w-[820px] flex-col gap-3 px-2">
        <Dynamic component={PANELS[active()]} />
      </div>
    </div>
  );

  return (
    <div ref={screenEl} class="no-emoji relative h-full w-full overflow-hidden bg-bg-base">
      <AmbientBackdrop />

      <div class="relative z-10 flex h-full flex-col">
        <Show when={!isTabletLayout()}>
          <TopBar
            notifications={unreadCount()}
            onToggleNotifications={toggleNotifications}
            onOpenSettings={() => {
              /* already here */
            }}
          />
        </Show>

        {/* Breadcrumb bar */}
        <div
          class={`flex flex-shrink-0 items-center gap-2 border-b border-glass-stroke px-3 ${
            isTabletLayout() ? "safe-bar h-13" : "h-11"
          }`}
        >
          <button
            type="button"
            onClick={goBack}
            title={t("Back to {place} (Esc)", { place: backLabel() })}
            class="lift flex h-7 pointer-coarse:min-h-11 items-center gap-1.5 rounded-md px-2 text-sm text-fg-2 hover:bg-[var(--color-control-fill)]"
          >
            <ArrowLeft size={12} style={{ opacity: 0.6 }} />
            <span>{backLabel()}</span>
          </button>
          <span class="text-fg-4">/</span>
          <h1 class="text-sm font-medium text-fg-1">{t("Settings")}</h1>
          <div class="flex-1" />
        </div>

        <Show
          when={oneLevel()}
          fallback={
            <div class="safe-page flex min-h-0 flex-1 gap-2 p-2">
              <div
                class="glass flex flex-col overflow-hidden rounded-xl"
                style={{ width: isTabletLayout() ? "300px" : "240px", height: "100%" }}
              >
                <SettingsNav
                  query={query()}
                  onQuery={setQuery}
                  active={active()}
                  onOpen={open}
                />
              </div>
              <div class="flex min-w-0 flex-1 flex-col">
                <Panel />
              </div>
            </div>
          }
        >
          <div class="safe-page flex min-h-0 flex-1 flex-col p-2">
            <Show
              when={drilled()}
              fallback={
                <div class="glass mx-auto flex h-full w-full max-w-[820px] flex-col overflow-hidden rounded-xl">
                  <SettingsNav
                    query={query()}
                    onQuery={setQuery}
                    onOpen={open}
                    listRef={(el) => (listEl = el)}
                  />
                </div>
              }
            >
              <div class="flex min-h-0 flex-1 flex-col">
                <div class="mx-auto flex w-full max-w-[820px] flex-shrink-0 items-center gap-2 px-2 pb-2">
                  <button
                    type="button"
                    onClick={backToList}
                    class="lift flex items-center gap-1 rounded-md px-2 text-sm text-fg-2 hover:bg-[var(--color-control-fill)]"
                    style={{
                      "min-height": touchAffordances() ? "44px" : "var(--ui-row)",
                    }}
                  >
                    <ChevronLeft size={14} style={{ opacity: 0.6 }} />
                    <span>{t("Settings")}</span>
                  </button>
                  <span class="text-base font-semibold tracking-tight text-fg-1">
                    {SECTIONS[active()].label}
                  </span>
                </div>
                <Panel />
              </div>
            </Show>
          </div>
        </Show>
      </div>
    </div>
  );
};

export default SettingsScreen;
