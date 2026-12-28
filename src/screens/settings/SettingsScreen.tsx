import { useNavigate } from "@solidjs/router";
import {
  ArrowLeft,
  BookMarked,
  ChevronLeft,
  ChevronRight,
  Cloud,
  Folder,
  Info,
  Keyboard,
  Palette,
  Shield,
  Sparkles,
  SpellCheck,
  TextCursorInput,
  Type,
  User,
} from "lucide-solid";
import type { Component } from "solid-js";
import { For, Show, createComputed, createSignal, onCleanup } from "solid-js";
import { TextField } from "~/components/forms/TextField";
import { AmbientBackdrop } from "~/components/layout/AmbientBackdrop";
import { TopBar } from "~/components/layout/TopBar";
import { isTauriMobile } from "~/lib/platform";
import {
  previousRoute,
  setPreviousRoute,
  setSettingsSectionIntent,
  settingsSectionIntent,
} from "~/stores/nav-store";
import { toggleNotifications, unreadCount } from "~/stores/notifications-store";
import { isTabletViewport, touchAffordances } from "~/stores/viewport-store";
import { AboutPanel } from "./AboutPanel";
import { AppearancePanel } from "./AppearancePanel";
import { EditorPanel } from "./EditorPanel";
import { IntegrationsPanel } from "./IntegrationsPanel";
import { NotificationsPanel } from "./NotificationsPanel";
import { ProfileSection } from "./ProfileSection";
import { ProjectsFilesPanel } from "./ProjectsFilesPanel";
import { SecurityPanel } from "./SecurityPanel";
import { ShortcutsPanel } from "./ShortcutsPanel";
import { SnippetsPanel } from "./SnippetsPanel";

type SectionId =
  | "profile"
  | "notifications"
  | "security"
  | "about"
  | "editor"
  | "appearance"
  | "shortcuts"
  | "snippets"
  | "projects-files"
  | "int-references"
  | "int-cloud"
  | "int-ai"
  | "int-grammar";

interface NavItem {
  id: SectionId;
  label: string;
  icon: Component<{ size?: number; class?: string }>;
  badge?: string;
}

interface NavGroup {
  label: string;
  items: NavItem[];
}

// Placeholder sections (Team, Language, Usage) were removed from the nav
// entirely — they come back when their features do.
const NAV: NavGroup[] = [
  {
    label: "Application",
    items: [
      { id: "profile", label: "Profile", icon: User },
      // The "Notifications" row is unlisted while delivery doesn't exist —
      // the panel was a fully inert preview. NotificationsPanel stays in this
      // file so the row can return with the real feature.
      { id: "security", label: "Security", icon: Shield },
      { id: "about", label: "About", icon: Info },
    ],
  },
  {
    label: "General",
    items: [
      { id: "editor", label: "Editor", icon: Type },
      { id: "appearance", label: "Appearance", icon: Palette },
      { id: "shortcuts", label: "Keyboard", icon: Keyboard },
      { id: "snippets", label: "Snippets", icon: TextCursorInput },
      { id: "projects-files", label: "Projects & files", icon: Folder },
    ],
  },
  {
    label: "Integrations",
    items: [
      { id: "int-references", label: "References", icon: BookMarked },
      { id: "int-cloud", label: "Cloud storage", icon: Cloud },
      // The one provider on offer is a program on the same machine.
      ...(isTauriMobile()
        ? []
        : [{ id: "int-ai" as const, label: "AI providers", icon: Sparkles }]),
      { id: "int-grammar", label: "Spelling and grammar", icon: SpellCheck },
    ],
  },
];

const SECTION_IDS: ReadonlySet<string> = new Set(
  NAV.flatMap((g) => g.items.map((i) => i.id)),
);

// Static search index for the sidebar filter: each section's nav label plus a
// hand-maintained keyword list covering the settings that live inside it.
// Substring match only — no content-level highlighting.
const SECTION_KEYWORDS: Record<SectionId, string[]> = {
  profile: ["name", "profile", "avatar", "author", "identity"],
  notifications: ["email", "push", "quiet hours"],
  security: ["reset", "danger"],
  about: ["version", "updates", "release", "check for updates"],
  editor: [
    "engine", "compile", "latexmk", "tectonic", "typst", "offline", "autosave", "history", "versions",
    "font", "wrap", "line height", "tab size", "line numbers", "autocomplete",
    "brackets", "keybindings", "vim", "emacs", "grammar", "spell", "pdf", "zoom", "invert",
  ],
  appearance: [
    "theme", "dark", "light", "system", "accent", "color", "gradient", "glow",
    "density", "scale", "zoom", "animations", "ambient", "custom theme",
  ],
  shortcuts: ["keyboard", "keybinding", "hotkey", "binding", "shortcut", "remap", "keys"],
  snippets: ["snippet", "trigger", "expand", "completion", "autocomplete", "template", "text"],
  "projects-files": [
    "storage", "projects folder", "path", "location", "spaces", "tags",
    "word count", "notifications panel", "workspace", "hidden files", "file tree",
  ],
  "int-references": ["zotero", "mendeley", "bibtex", "citations", "bibliography", "doi", "arxiv"],
  "int-cloud": ["webdav", "nextcloud", "owncloud", "sync", "cloud storage"],
  "int-ai": ["ai", "claude", "anthropic", "openai", "chatgpt", "gemini", "ollama", "chat", "models"],
  "int-grammar": ["harper", "hunspell", "spell check", "dictionary", "dictionaries", "language"],
};

/** The active section's content — the same panel chain feeds the desktop
 *  two-pane layout and level 2 of the tablet drill-down. */
const SectionPanel: Component<{ id: SectionId }> = (props) => (
  <>
    <Show when={props.id === "profile"}>
      <ProfileSection />
    </Show>
    <Show when={props.id === "appearance"}>
      <AppearancePanel />
    </Show>
    <Show when={props.id === "editor"}>
      <EditorPanel />
    </Show>
    <Show when={props.id === "projects-files"}>
      <ProjectsFilesPanel />
    </Show>
    {/* Unreachable while the Notifications nav row is unlisted; the
        panel stays wired for the feature's return. */}
    <Show when={props.id === "notifications"}>
      <NotificationsPanel />
    </Show>
    <Show when={props.id === "security"}>
      <SecurityPanel />
    </Show>
    <Show when={props.id === "about"}>
      <AboutPanel />
    </Show>
    <Show when={props.id === "int-references"}>
      <IntegrationsPanel section="references" />
    </Show>
    <Show when={props.id === "int-cloud"}>
      <IntegrationsPanel section="cloud" />
    </Show>
    <Show when={props.id === "int-ai"}>
      <IntegrationsPanel section="ai" />
    </Show>
    <Show when={props.id === "int-grammar"}>
      <IntegrationsPanel section="grammar" />
    </Show>
    <Show when={props.id === "shortcuts"}>
      <ShortcutsPanel />
    </Show>
    <Show when={props.id === "snippets"}>
      <SnippetsPanel />
    </Show>
  </>
);

const SettingsScreen: Component = () => {
  const navigate = useNavigate();
  const [active, setActive] = createSignal<SectionId>("appearance");
  const [navQuery, setNavQuery] = createSignal("");

  const matchesQuery = (item: NavItem): boolean => {
    const q = navQuery().trim().toLowerCase();
    if (!q) return true;
    return (
      item.label.toLowerCase().includes(q) ||
      SECTION_KEYWORDS[item.id].some((k) => k.includes(q))
    );
  };

  // Tablet drill-down (§15-C): below the tablet breakpoint the screen shows
  // one level at a time — the grouped nav list (level 1) or a single section
  // behind a back header (level 2). Desktop keeps the two-pane layout, where
  // `drilled` is simply never read.
  const [drilled, setDrilled] = createSignal(false);
  let navListEl: HTMLDivElement | undefined;
  let savedNavScroll = 0;
  const drillIn = (id: SectionId) => {
    savedNavScroll = navListEl?.scrollTop ?? 0;
    setActive(id);
    setDrilled(true);
  };
  const backToNav = () => {
    setDrilled(false);
    // Solid renders synchronously, so the remounted list can take its
    // scroll offset back right away.
    if (navListEl) navListEl.scrollTop = savedNavScroll;
  };
  const activeLabel = () =>
    NAV.flatMap((g) => g.items).find((i) => i.id === active())?.label ?? "Settings";

  // Escape backs out of level 2 — deliberately deferential to overlays:
  // Kobalte layers and the listbox popups preventDefault the key when they
  // consume it, and installDismiss popovers stop it before window entirely.
  const onEscapeKeydown = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || e.defaultPrevented) return;
    if (!isTabletViewport() || !drilled()) return;
    e.preventDefault();
    backToNav();
  };
  window.addEventListener("keydown", onEscapeKeydown);
  onCleanup(() => window.removeEventListener("keydown", onEscapeKeydown));

  // One-shot deep link into a named section, also while this screen is already
  // open (the sync badge sits in the top bar here too). On tablet it lands
  // directly on the section (level 2), not on the nav list.
  createComputed(() => {
    const intent = settingsSectionIntent();
    if (!intent) return;
    setSettingsSectionIntent(null);
    if (SECTION_IDS.has(intent)) {
      setActive(intent as SectionId);
      setDrilled(true);
    }
  });

  // The sidebar filter narrows each group's rows; a group with no matches
  // hides through the same length gate.
  const visibleItems = (g: NavGroup) => g.items.filter(matchesQuery);

  // Back-button label + target derived from `nav-store.previousRoute`. Falls
  // back to /projects when the user opened Settings via a fresh boot or deep
  // link.
  const backLabel = () => {
    const prev = previousRoute();
    if (prev?.startsWith("/editor")) return "Editor";
    if (prev === "/onboarding") return "Setup";
    return "Projects";
  };
  const goBack = () => {
    const prev = previousRoute();
    setPreviousRoute(null);
    navigate(prev ?? "/projects");
  };
  return (
    <div class="no-emoji relative h-full w-full overflow-hidden bg-bg-base">
      <AmbientBackdrop />

      <div class="relative z-10 flex h-full flex-col">
        <TopBar
          notifications={unreadCount()}
          onToggleNotifications={toggleNotifications}
          onOpenSettings={() => {
            /* already here */
          }}
        />

        {/* Breadcrumb bar */}
        <div class="flex h-11 flex-shrink-0 items-center gap-2 border-b border-glass-stroke px-3">
          <button
            type="button"
            onClick={goBack}
            class="lift flex h-7 items-center gap-1.5 rounded-md px-2 text-sm text-fg-2 hover:bg-[var(--color-control-fill)]"
          >
            <ArrowLeft size={12} style={{ opacity: 0.6 }} />
            <span>{backLabel()}</span>
          </button>
          <span class="text-fg-4">/</span>
          <span class="text-sm font-medium text-fg-1">Settings</span>
          <div class="flex-1" />
        </div>

        {/* Desktop: the two-pane layout, unchanged. */}
        <Show when={!isTabletViewport()}>
          <div class="safe-page flex min-h-0 flex-1 gap-2 p-2">
            {/* Sidebar */}
            <div
              class="glass flex flex-col overflow-hidden rounded-xl"
              style={{ width: "240px", height: "100%" }}
            >
              <div class="p-2 pb-0">
                <TextField
                  label="Filter settings"
                  hideLabel
                  size="sm"
                  type="text"
                  placeholder="Search settings"
                  value={navQuery()}
                  onInput={(e) => setNavQuery(e.currentTarget.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Escape" && navQuery()) {
                      e.stopPropagation();
                      setNavQuery("");
                    }
                  }}
                />
              </div>
              <div class="flex-1 space-y-3.5 overflow-auto scroll p-2 pt-3">
                <For each={NAV}>
                  {(g) => (
                    <Show when={visibleItems(g).length > 0}>
                      <div>
                        <div class="label-xs mb-1.5 px-2 text-fg-3">{g.label}</div>
                        <For each={visibleItems(g)}>
                          {(item) => {
                            const isActive = () => active() === item.id;
                            return (
                              <button
                                type="button"
                                onClick={() => setActive(item.id)}
                                class={`lift relative flex w-full items-center gap-2 rounded-md px-2 text-base ${
                                  isActive()
                                    ? "side-active bg-[var(--color-selection-bg)] text-fg-1"
                                    : "text-fg-2 hover:bg-[var(--color-control-fill)]"
                                }`}
                                style={{ height: "var(--ui-row)" }}
                              >
                                <item.icon class="ui-icon-menu" />
                                <span class={isActive() ? "font-medium" : ""}>
                                  {item.label}
                                </span>
                                <Show when={item.badge}>
                                  <span class="mono ml-auto rounded-full accent-grad px-1.5 py-0.5 text-xs font-semibold">
                                    {item.badge}
                                  </span>
                                </Show>
                              </button>
                            );
                          }}
                        </For>
                      </div>
                    </Show>
                  )}
                </For>
              </div>
            </div>

            {/* Main panel */}
            <div class="flex min-w-0 flex-1 flex-col">
              <div class="scroll mx-auto flex w-full max-w-[820px] flex-1 flex-col gap-3 overflow-auto px-2 pb-4">
                <SectionPanel id={active()} />
              </div>
            </div>
          </div>
        </Show>

        {/* Tablet drill-down (§15-C): one level at a time. Level 1 is the
            search field + the grouped nav as a full-width list; tapping a
            section drills to level 2 — the same panel components behind a
            back header. */}
        <Show when={isTabletViewport()}>
          <div class="safe-page flex min-h-0 flex-1 flex-col p-2">
            <Show
              when={drilled()}
              fallback={
                <div class="glass mx-auto flex h-full w-full max-w-[820px] flex-col overflow-hidden rounded-xl">
                  <div class="p-2 pb-0">
                    <TextField
                      label="Filter settings"
                      hideLabel
                      size="sm"
                      type="text"
                      placeholder="Search settings"
                      value={navQuery()}
                      onInput={(e) => setNavQuery(e.currentTarget.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Escape" && navQuery()) {
                          e.stopPropagation();
                          setNavQuery("");
                        }
                      }}
                    />
                  </div>
                  <div
                    ref={navListEl}
                    class="flex-1 space-y-3.5 overflow-auto scroll p-2 pt-3"
                  >
                    <For each={NAV}>
                      {(g) => (
                        <Show when={visibleItems(g).length > 0}>
                          <div>
                            <div class="label-xs mb-1.5 px-2 text-fg-3">{g.label}</div>
                            <For each={visibleItems(g)}>
                              {(item) => (
                                <button
                                  type="button"
                                  onClick={() => drillIn(item.id)}
                                  class="lift relative flex w-full items-center gap-2 rounded-md px-2 text-base text-fg-2 hover:bg-[var(--color-control-fill)]"
                                  style={{
                                    "min-height": touchAffordances()
                                      ? "44px"
                                      : "var(--ui-row)",
                                  }}
                                >
                                  <item.icon class="ui-icon-menu" />
                                  <span>{item.label}</span>
                                  <span class="ml-auto flex items-center gap-2">
                                    <Show when={item.badge}>
                                      <span class="mono rounded-full accent-grad px-1.5 py-0.5 text-xs font-semibold">
                                        {item.badge}
                                      </span>
                                    </Show>
                                    <ChevronRight size={14} style={{ opacity: 0.5 }} />
                                  </span>
                                </button>
                              )}
                            </For>
                          </div>
                        </Show>
                      )}
                    </For>
                  </div>
                </div>
              }
            >
              <div class="flex min-h-0 flex-1 flex-col">
                <div class="mx-auto flex w-full max-w-[820px] flex-shrink-0 items-center gap-2 px-2 pb-2">
                  <button
                    type="button"
                    onClick={backToNav}
                    class="lift flex items-center gap-1 rounded-md px-2 text-sm text-fg-2 hover:bg-[var(--color-control-fill)]"
                    style={{
                      "min-height": touchAffordances() ? "44px" : "var(--ui-row)",
                    }}
                  >
                    <ChevronLeft size={14} style={{ opacity: 0.6 }} />
                    <span>Settings</span>
                  </button>
                  <span class="text-base font-semibold tracking-tight text-fg-1">
                    {activeLabel()}
                  </span>
                </div>
                <div class="scroll mx-auto flex w-full max-w-[820px] flex-1 flex-col gap-3 overflow-auto px-2 pb-4">
                  <SectionPanel id={active()} />
                </div>
              </div>
            </Show>
          </div>
        </Show>
      </div>
    </div>
  );
};

export default SettingsScreen;
