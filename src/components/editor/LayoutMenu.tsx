import {
  Columns3,
  FileText,
  FileType2,
  Layout as LayoutIcon,
  PanelBottom,
  SquareArrowOutUpRight,
  Terminal,
} from "lucide-solid";
import type { Component, JSX } from "solid-js";
import { Show, createSignal } from "solid-js";
import { IconButton } from "~/components/primitives/IconButton";
import { t } from "~/i18n";
import { isDesktop } from "~/ipc";
import { installDismiss } from "~/lib/dismiss";
import { inBackground } from "~/lib/in-background";
import { handleListboxKeydown, useListboxOpenFocus } from "~/lib/listbox-nav";
import { detachPreview } from "~/lib/preview-window/bridge";
import { layoutIsOffered, setLayoutChoice } from "~/stores/layout-mode";
import { panesAreChosen } from "~/stores/viewport-store";
import {
  type ConsolePosition,
  consolePosition,
  editorLayout,
  previewDetached,
  setConsolePosition,
  setPreviewDetached,
  showLayout,
} from "~/stores/ui-store";

/**
 * Two-section popover: pane layout + console position. Both persist through the
 * settings. A window too narrow for three panes has its own arrangement, so the
 * pane layout is not offered there, only the way back from a detached preview.
 */
export const LayoutMenu: Component = () => {
  const [open, setOpen] = createSignal(false);
  let rootRef: HTMLDivElement | undefined;
  installDismiss(() => rootRef, open, () => setOpen(false));
  useListboxOpenFocus(open, () => rootRef);
  const onTrigger = () => setOpen((v) => !v);


  return (
    <div ref={rootRef} class="relative">
      <IconButton
        label={t("Layout")}
        size="lg"
        touchTarget
        onClick={onTrigger}
        aria-expanded={open()}
        style={{ color: "var(--color-fg-2)" }}
      >
        <LayoutIcon class="ui-icon-chrome" style={{ opacity: 0.85 }} />
      </IconButton>
      <Show when={open()}>
        <div
          tabindex={-1}
          role="group"
          aria-label={t("Layout")}
          onKeyDown={(e) => handleListboxKeydown(e, rootRef, () => setOpen(false))}
          class="glass absolute right-0 top-full z-50 mt-1 w-[260px] rounded-xl"
          style={{
            padding: "var(--ui-pad-section)",
            background: "var(--color-popover-bg)",
          }}
        >
          {/* Each single-select group is its own listbox — one listbox with
              two always-selected options would announce as multi-select. */}
          <Show
            when={panesAreChosen()}
            fallback={
              <Show when={previewDetached()}>
                <Section label={t("Preview")}>
                  <LayoutOption
                    active={false}
                    onChoose={() => setPreviewDetached(false)}
                    icon={<Columns3 size={13} />}
                    label={t("Reattach preview")}
                    hint={t("PDF back in this window")}
                  />
                </Section>
                <Divider />
              </Show>
            }
          >
            <Section label={t("Pane layout")}>
              <LayoutOption
                active={editorLayout() === "split" && !previewDetached()}
                onChoose={() => showLayout("split")}
                icon={<Columns3 size={13} />}
                label={t("Split view")}
                hint={t("Files + Editor + Preview")}
              />
              <LayoutOption
                active={editorLayout() === "editor" && !previewDetached()}
                onChoose={() => showLayout("editor")}
                icon={<FileType2 size={13} />}
                label={t("Editor only")}
                hint={t("Hide preview")}
              />
              <LayoutOption
                active={editorLayout() === "preview" && !previewDetached()}
                onChoose={() => showLayout("preview")}
                icon={<FileText size={13} />}
                label={t("PDF only")}
                hint={t("Hide editor")}
              />
              {/* Detach leaves editorLayout untouched so reattach restores the
                  prior split; it's a separate mode, not a fourth layout. */}
              <Show when={isDesktop()}>
                <LayoutOption
                  active={previewDetached()}
                  onChoose={() => inBackground(detachPreview(), t("Couldn't open the preview window"))}
                  icon={<SquareArrowOutUpRight size={13} />}
                  label={t("Detached preview")}
                  hint={t("PDF in its own window")}
                />
              </Show>
            </Section>
            <Divider />
          </Show>
          <Show when={layoutIsOffered()}>
            <Section label={t("Interface")}>
              <LayoutOption
                active={false}
                onChoose={() => setLayoutChoice("tablet")}
                icon={<PanelBottom size={13} />}
                label={t("Tablet layout")}
                hint={t("One bar at the bottom")}
              />
            </Section>
            <Divider />
          </Show>
          <Section label={t("Logs")}>
            <ConsoleOption
              value="pdf-tab"
              current={consolePosition()}
              onChoose={setConsolePosition}
              label={t("In preview panel")}
              hint={t("Logs become a tab next to the PDF")}
            />
            <ConsoleOption
              value="drawer"
              current={consolePosition()}
              onChoose={setConsolePosition}
              label={t("Bottom drawer")}
              hint={t("Logs strip below the editor")}
            />
          </Section>
        </div>
      </Show>
    </div>
  );
};

const Divider: Component = () => (
  <div class="my-2 h-px" style={{ background: "var(--color-control-stroke)" }} />
);

const Section: Component<{ label: string; children: JSX.Element }> = (props) => (
  <div class="flex flex-col gap-0.5">
    <span class="label-xs mb-1 px-1 text-fg-3">{props.label}</span>
    <div role="listbox" aria-label={props.label} class="flex flex-col gap-0.5">
      {props.children}
    </div>
  </div>
);

const LayoutOption: Component<{
  active: boolean;
  onChoose: () => void;
  icon: JSX.Element;
  label: string;
  hint: string;
}> = (props) => {
  const active = () => props.active;
  return (
    <button
      type="button"
      role="option"
      aria-selected={active()}
      tabindex={-1}
      onClick={() => props.onChoose()}
      class={`lift flex items-center gap-2.5 rounded-md p-2 text-left ${
        active()
          ? "bg-[var(--color-control-fill-hover)]"
          : "hover:bg-[var(--color-control-fill)]"
      }`}
    >
      <span
        class="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-md"
        style={{
          background: active() ? "color-mix(in srgb, var(--color-accent-1) 16%, transparent)" : "var(--color-control-fill)",
          color: active() ? "var(--color-accent-1)" : "var(--color-fg-2)",
        }}
      >
        {props.icon}
      </span>
      <div class="min-w-0 flex-1">
        <div class="text-sm font-medium text-fg-1">
          {props.label}
        </div>
        <div class="mono mt-0.5 text-[10px] text-fg-3">{props.hint}</div>
      </div>
      <Show when={active()}>
        <span class="h-1.5 w-1.5 rounded-full" style={{ background: "var(--color-accent-1)" }} />
      </Show>
    </button>
  );
};

const ConsoleOption: Component<{
  value: ConsolePosition;
  current: ConsolePosition;
  onChoose: (v: ConsolePosition) => void;
  label: string;
  hint: string;
}> = (props) => {
  const active = () => props.current === props.value;
  return (
    <button
      type="button"
      role="option"
      aria-selected={active()}
      tabindex={-1}
      onClick={() => props.onChoose(props.value)}
      class={`lift flex items-center gap-2.5 rounded-md p-2 text-left ${
        active()
          ? "bg-[var(--color-control-fill-hover)]"
          : "hover:bg-[var(--color-control-fill)]"
      }`}
    >
      <span
        class="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-md"
        style={{
          background: active() ? "color-mix(in srgb, var(--color-accent-1) 16%, transparent)" : "var(--color-control-fill)",
          color: active() ? "var(--color-accent-1)" : "var(--color-fg-2)",
        }}
      >
        <Terminal size={13} />
      </span>
      <div class="min-w-0 flex-1">
        <div class="text-sm font-medium text-fg-1">
          {props.label}
        </div>
        <div class="mono mt-0.5 text-[10px] text-fg-3">{props.hint}</div>
      </div>
      <Show when={active()}>
        <span class="h-1.5 w-1.5 rounded-full" style={{ background: "var(--color-accent-1)" }} />
      </Show>
    </button>
  );
};
