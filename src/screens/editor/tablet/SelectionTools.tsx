import { Bold, ClipboardPaste, Copy, Ellipsis, Italic, ListTodo, MessageSquarePlus, ScanSearch, Scissors } from "lucide-solid";
import type { Component } from "solid-js";
import { Show, createSignal } from "solid-js";
import { activeFormattingLanguage, applyFormat } from "~/commands/format-actions";
import { EditorContextMenu } from "~/components/editor/context-menu/EditorContextMenu";
import {
  type EditorMenuContext,
  buildEditorMenuContext,
  editorMenuAction,
} from "~/components/editor/context-menu/registry";
import { t, tr } from "~/i18n";
import { inBackground } from "~/lib/in-background";
import { activeFile } from "~/stores/editor-store";
import { getActiveEditorView } from "~/stores/editor-view-store";
import { BarButton, BarDivider } from "./BarButton";

const context = (): EditorMenuContext | null => {
  const view = getActiveEditorView();
  const file = activeFile();
  return view && file ? buildEditorMenuContext(view, file.path, file.relPath) : null;
};

/** What the context menu does, for the actions that every selection needs. */
const act = (id: string) => () => {
  const ctx = context();
  const action = editorMenuAction(id);
  if (!ctx || !action) return;
  inBackground(
    Promise.resolve(action.run(ctx)),
    t('Couldn\'t run "{command}"', { command: tr(action.label) }),
  );
};
const offered = (id: string): boolean => {
  const ctx = context();
  const action = editorMenuAction(id);
  return !!ctx && !!action && (action.when?.(ctx) ?? true);
};

export const SelectionTools: Component = () => {
  const [menu, setMenu] = createSignal<{ x: number; y: number; ctx: EditorMenuContext } | null>(null);
  const openMenu = (e: MouseEvent & { currentTarget: HTMLElement }) => {
    const ctx = context();
    const { left, top } = e.currentTarget.getBoundingClientRect();
    if (ctx) setMenu({ x: left, y: top, ctx });
  };
  return (
    <div class="tablet-scroll flex min-w-24 flex-1 items-center gap-0.5 overflow-x-auto">
      <BarButton label={t("Cut")} word={t("Cut")} onClick={act("editor.cut")}>
        <Scissors size={20} />
      </BarButton>
      <BarButton label={t("Copy")} word={t("Copy")} onClick={act("editor.copy")}>
        <Copy size={20} />
      </BarButton>
      <BarButton label={t("Paste")} word={t("Paste")} onClick={act("editor.paste")}>
        <ClipboardPaste size={20} />
      </BarButton>
      <Show when={activeFormattingLanguage()}>
        <BarDivider />
        <BarButton label={t("Bold")} word={t("Bold")} onClick={() => applyFormat("bold")}>
          <Bold size={20} />
        </BarButton>
        <BarButton label={t("Italic")} word={t("Italic")} onClick={() => applyFormat("italic")}>
          <Italic size={20} />
        </BarButton>
      </Show>
      <BarDivider />
      <BarButton label={t("Add comment")} word={t("Comment")} onClick={act("editor.addComment")}>
        <MessageSquarePlus size={20} />
      </BarButton>
      <BarButton label={t("Add TODO")} word="TODO" onClick={act("editor.addTodo")}>
        <ListTodo size={20} />
      </BarButton>
      <Show when={offered("editor.revealInPdf")}>
        <BarButton
          label={t("Show in the PDF")}
          word={t("In PDF##show it there")}
          onClick={act("editor.revealInPdf")}
        >
          <ScanSearch size={20} />
        </BarButton>
      </Show>
      <BarButton
        label={t("More for the selection")}
        word={t("More")}
        aria-haspopup="menu"
        onClick={openMenu}
      >
        <Ellipsis size={20} />
      </BarButton>
      <Show when={menu()} keyed>
        {(m) => <EditorContextMenu x={m.x} y={m.y} ctx={m.ctx} onClose={() => setMenu(null)} />}
      </Show>
    </div>
  );
};
