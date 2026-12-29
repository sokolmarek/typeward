import {
  CheckCircle2,
  Columns2,
  FileText,
  Loader2,
  Play,
  Rows2,
  Square,
  Terminal,
  TextAlignStart,
  XCircle,
} from "lucide-solid";
import type { Component } from "solid-js";
import { For, Match, Show, Switch } from "solid-js";
import { cancelActiveCompile, compileActiveProject } from "~/commands/actions";
import { COMPILE_COMMAND_IDS, withShortcut } from "~/commands/registry";
import { t } from "~/i18n";
import { inBackground } from "~/lib/in-background";
import { type EditorLayout, editorLayout, showLayout } from "~/stores/ui-store";
import { hasKeyboard, softKeyboardOpen } from "~/stores/viewport-store";
import { BarButton } from "./BarButton";
import { buildState } from "./build-state";

/** How the last build went, and the way to the log. */
export const BuildButton: Component = () => (
  <BarButton label={buildState().label} opens="log" wide={buildState().errors > 0} data-logs-toggle>
    <Switch fallback={<Terminal size={22} />}>
      <Match when={buildState().kind === "running"}>
        <Loader2 size={22} class="animate-spin" />
      </Match>
      <Match when={buildState().kind === "ok"}>
        <CheckCircle2 size={22} class="text-[var(--color-ok)]" />
      </Match>
      <Match when={buildState().kind === "failed"}>
        <span class="flex items-center gap-1.5 text-[var(--color-err)]">
          <XCircle size={22} />
          <Show when={buildState().errors > 0}>
            <span class="mono text-base font-semibold">{buildState().errors}</span>
          </Show>
        </span>
      </Match>
    </Switch>
  </BarButton>
);

/** Text, both or PDF. */
export const ViewSwitch: Component<{ words: boolean; both: boolean; upright: boolean }> = (
  props,
) => {
  const views = (): { id: EditorLayout; label: string; icon: typeof FileText }[] => [
    { id: "editor", label: t("Text"), icon: TextAlignStart },
    ...(props.both
      ? [{ id: "split" as const, label: t("Both##the text and the PDF"), icon: props.upright ? Rows2 : Columns2 }]
      : []),
    { id: "preview", label: "PDF", icon: FileText },
  ];
  return (
    <div
      role="group"
      aria-label={t("On screen")}
      class="flex h-12 flex-shrink-0 items-center rounded-xl bg-[var(--color-control-fill)] p-0.5"
    >
      <For each={views()}>
        {(view) => {
          const on = () => editorLayout() === view.id;
          return (
            <button
              type="button"
              aria-pressed={on()}
              aria-label={view.label}
              onClick={() => showLayout(view.id)}
              class={`flex h-11 min-w-11 items-center justify-center rounded-[10px] px-3 text-base font-medium ${
                on() ? "bg-[var(--color-control-fill-hover)] text-fg-1" : "text-fg-2"
              }`}
              style={on() ? { border: "1px solid var(--color-control-stroke)" } : undefined}
            >
              <Show when={props.words} fallback={<view.icon size={20} />}>
                {view.label}
              </Show>
            </button>
          );
        }}
      </For>
    </div>
  );
};

/** Always the last one, in every state of the bar. */
export const CompileButton: Component<{ word: boolean; badge: boolean }> = (props) => {
  const running = () => buildState().kind === "running";
  const label = () => (running() ? t("Stop compiling") : t("Compile"));
  return (
    <button
      type="button"
      aria-label={label()}
      title={hasKeyboard() ? withShortcut(label(), ...COMPILE_COMMAND_IDS) : undefined}
      onClick={() => inBackground(running() ? cancelActiveCompile() : compileActiveProject())}
      class={`lift relative flex flex-shrink-0 items-center justify-center gap-2 rounded-xl font-semibold ${
        softKeyboardOpen() ? "h-11" : "h-12"
      } ${props.word ? "px-4" : "w-14"} ${
        running() ? "bg-[var(--color-danger-fill)] text-white" : "accent-grad"
      }`}
    >
      <Show when={running()} fallback={<Play size={18} stroke-width={2.2} />}>
        <Square size={16} stroke-width={2.2} />
      </Show>
      <Show when={props.word}>
        <span class="text-base">{running() ? t("Stop") : t("Compile")}</span>
      </Show>
      <Show when={props.badge && buildState().errors > 0}>
        <span class="mono absolute right-0.5 top-0.5 rounded-full bg-[var(--color-danger-fill)] px-1 text-xs text-white">
          {buildState().errors}
        </span>
      </Show>
    </button>
  );
};
