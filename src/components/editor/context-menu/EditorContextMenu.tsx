import type { EditorView } from "@codemirror/view";
import { BookPlus, EyeOff, SpellCheck } from "lucide-solid";
import type { Component } from "solid-js";
import { For, Show, createEffect, createResource } from "solid-js";
import {
  ContextMenu,
  ContextMenuItem,
  ContextMenuSeparator,
} from "~/components/primitives/ContextMenu";
import { t, tr } from "~/i18n";
import { describeIpcError } from "~/lib/errors";
import {
  addToDictionary,
  applyReplacement,
  ignoreIssue,
  liveIssues,
  messageOf,
  replacementLabel,
  suggestionsFor,
  type LiveIssue,
} from "~/lib/grammar/issues";
import { inBackground } from "~/lib/in-background";
import { notifyError } from "~/lib/toast";
import { registerBaseEditorMenuActions } from "./base-actions";
import { editorMenuGroups, type EditorMenuContext } from "./registry";

registerBaseEditorMenuActions();

/**
 * The editor surface's right-click menu, rendered from the action registry:
 * one `ContextMenuItem` per visible action, separators between groups. The
 * component mounts fresh per open (CenterPane keys it on the menu state), so
 * snapshotting the groups once here is deliberate — actions registered while
 * the menu is open appear on the next open.
 */
export const EditorContextMenu: Component<{
  x: number;
  y: number;
  ctx: EditorMenuContext;
  onClose: () => void;
}> = (props) => {
  const groups = editorMenuGroups(props.ctx);
  const { view, at } = props.ctx;
  const issue = liveIssues(view).find(({ from, to }) => from <= at && at <= to);
  return (
    <ContextMenu x={props.x} y={props.y} onClose={props.onClose} widthPx={220}>
      <Show when={issue}>
        {(live) => (
          <>
            <IssueActions live={live()} view={view} onClose={props.onClose} />
            <ContextMenuSeparator />
          </>
        )}
      </Show>
      <For each={groups}>
        {(group, gi) => (
          <>
            <Show when={gi() > 0}>
              <ContextMenuSeparator />
            </Show>
            <For each={group}>
              {(action) => (
                <ContextMenuItem
                  icon={action.icon}
                  label={tr(action.label)}
                  disabled={action.enabled ? !action.enabled(props.ctx) : false}
                  onClick={() => {
                    // Read everything BEFORE closing: onClose unmounts this
                    // keyed component, and reading props.ctx afterwards
                    // throws Solid's stale-<Show>-value error in dev builds —
                    // the run then never executes and the click silently
                    // no-ops (uncaught, so not even the toast fires).
                    const ctx = props.ctx;
                    const { run, label } = action;
                    props.onClose();
                    void Promise.resolve(run(ctx)).catch((e) =>
                      notifyError(t("Couldn't run \"{command}\"", { command: tr(label) }), describeIpcError(e)),
                    );
                  }}
                />
              )}
            </For>
          </>
        )}
      </For>
    </ContextMenu>
  );
};

/** What to do about the spelling or grammar issue the menu was opened on. */
const IssueActions: Component<{
  live: LiveIssue;
  view: EditorView;
  onClose: () => void;
}> = (props) => {
  // Read now: the props are gone once the menu has closed.
  const { view, live: { issue, from, to } } = props;
  const { word } = issue;
  let group!: HTMLDivElement;
  const [suggestions] = createResource(() => suggestionsFor(issue));

  // The placeholder takes its focus along when the suggestions replace it. It has
  // the focus so that Enter does not teach the dictionary a wrong word.
  createEffect(() => {
    if (suggestions()?.length && document.activeElement === document.body) {
      group.querySelector<HTMLElement>('[role="menuitem"]')!.focus();
    }
  });

  const choose = (act: () => void) => () => {
    props.onClose();
    act();
  };

  return (
    <div ref={group} role="group" aria-label={messageOf(issue)}>
      <For
        each={suggestions()}
        fallback={
          <Show when={word}>
            <ContextMenuItem
              label={suggestions.loading ? t("Looking for suggestions…") : t("No suggestions")}
              pending
              onClick={() => {}}
            />
          </Show>
        }
      >
        {(suggestion) => (
          <ContextMenuItem
            icon={SpellCheck}
            label={replacementLabel(suggestion)}
            onClick={choose(() => {
              applyReplacement(view, from, to, suggestion);
              view.focus();
            })}
          />
        )}
      </For>
      <Show when={word}>
        <ContextMenuItem
          icon={BookPlus}
          label={t("Add to dictionary")}
          onClick={choose(() => inBackground(addToDictionary(word!)))}
        />
      </Show>
      <ContextMenuItem
        icon={EyeOff}
        label={t("Ignore")}
        onClick={choose(() => inBackground(ignoreIssue(issue)))}
      />
    </div>
  );
};
