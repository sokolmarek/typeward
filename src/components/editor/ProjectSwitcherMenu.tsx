import { useNavigate } from "@solidjs/router";
import { ArrowLeft, ChevronDown, FolderOpen } from "lucide-solid";
import type { Component } from "solid-js";
import { For, Show, createMemo, createSignal } from "solid-js";
import { t } from "~/i18n";
import { installDismiss } from "~/lib/dismiss";
import { handleMenuKeydown, useMenuOpenFocus } from "~/lib/menu-nav";
import { project } from "~/stores/editor-store";
import { recentProjects } from "~/stores/projects-store";
import { touchAffordances } from "~/stores/viewport-store";

/**
 * Editor top-bar pill — shows the current project name, opens a dropdown of
 * recent projects on click. Bottom item routes back to /projects.
 */
export const ProjectSwitcherMenu: Component<{
  onBack: () => void;
}> = (props) => {
  const navigate = useNavigate();
  const [open, setOpen] = createSignal(false);
  let rootRef: HTMLDivElement | undefined;
  installDismiss(() => rootRef, open, () => setOpen(false));
  useMenuOpenFocus(open, () => rootRef);
  const onTrigger = () => setOpen((v) => !v);

  const others = createMemo(() => recentProjects(6, project()?.rootPath));

  const choose = (rootPath: string) => {
    setOpen(false);
    navigate(`/editor?path=${encodeURIComponent(rootPath)}`);
  };

  return (
    <div ref={rootRef} class="relative">
      <button
        type="button"
        onClick={onTrigger}
        aria-haspopup="menu"
        aria-expanded={open()}
        class={`lift flex items-center gap-1.5 rounded-md px-2.5 hover:bg-[var(--color-control-fill)] ${
          touchAffordances() ? "h-11" : "h-7"
        }`}
      >
        <span class="max-w-[220px] truncate text-sm font-semibold tracking-tight text-fg-1">
          {project()?.name ?? "–"}
        </span>
        <ChevronDown size={11} class="opacity-50" />
      </button>
      <Show when={open()}>
        <div
          role="menu"
          aria-label={t("Switch project")}
          tabindex={-1}
          onKeyDown={(e) => handleMenuKeydown(e, rootRef, () => setOpen(false))}
          class="glass absolute left-0 top-full z-50 mt-1 w-[260px] rounded-xl"
          style={{
            padding: "var(--ui-pad-section)",
            background: "var(--color-popover-bg)",
          }}
        >
          <div class="mb-1.5 flex items-center justify-between px-1">
            <span class="label-xs text-fg-3">{t("Recent")}</span>
            <span class="mono text-[10px] text-fg-3">{others().length}</span>
          </div>
          <Show
            when={others().length > 0}
            fallback={
              <div class="px-2 py-3 text-sm text-fg-3">
                {t("No other projects yet.")}
              </div>
            }
          >
            <For each={others()}>
              {(p) => (
                <button
                  type="button"
                  role="menuitem"
                  tabindex={-1}
                  onClick={() => choose(p.rootPath)}
                  class="lift flex w-full items-center gap-2 rounded-md p-2 text-left hover:bg-[var(--color-control-fill)]"
                >
                  <FolderOpen size={12} class="text-fg-3" />
                  <div class="min-w-0 flex-1">
                    <div class="truncate text-sm font-medium text-fg-1">
                      {p.name}
                    </div>
                    <div class="mono mt-0.5 truncate text-[10px] text-fg-3">
                      {p.rootFile}
                    </div>
                  </div>
                </button>
              )}
            </For>
          </Show>
          <div class="my-1.5 h-px" style={{ background: "var(--color-control-stroke)" }} />
          <button
            type="button"
            role="menuitem"
            tabindex={-1}
            onClick={() => {
              setOpen(false);
              props.onBack();
            }}
            class="lift flex w-full items-center gap-2 rounded-md p-2 text-left text-sm text-fg-2 hover:bg-[var(--color-control-fill)]"
          >
            <ArrowLeft size={12} class="text-fg-3" />
            <span>{t("Back to all projects")}</span>
          </button>
        </div>
      </Show>
    </div>
  );
};
