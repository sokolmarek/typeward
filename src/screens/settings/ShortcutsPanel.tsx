import { RotateCcw } from "lucide-solid";
import type { Component } from "solid-js";
import { For, Show, createEffect, createMemo, createSignal, on, onCleanup } from "solid-js";
import { type CatalogEntry, chosenShortcut, commandCatalog } from "~/commands/catalog";
import { type ShortcutConflicts, shortcutConflicts } from "~/commands/shortcut-conflicts";
import { TextField } from "~/components/forms/TextField";
import { Button } from "~/components/primitives/Button";
import { Dialog } from "~/components/primitives/Dialog";
import { IconButton } from "~/components/primitives/IconButton";
import { KbdHint } from "~/components/primitives/KbdHint";
import { inBackground } from "~/lib/in-background";
import {
  formatShortcutForDisplay,
  isCommandKey,
  isMac,
  shortcutFromEvent,
} from "~/lib/shortcuts";
import { editorSettings } from "~/stores/settings-store";
import {
  assignShortcut,
  resetAllShortcuts,
  setRecordingShortcut,
  shortcutOverrides,
} from "~/stores/shortcut-store";
import { Card, ListRow } from "./panel-parts";

const list = (titles: string[]): string => new Intl.ListFormat("en").format(titles);

/** Long groups whose commands come without a shortcut. */
const LAST = ["AI", "Snippets"];

const matchesFilter = (entry: CatalogEntry, query: string): boolean => {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const shortcut = chosenShortcut(entry);
  return [
    entry.title,
    entry.group,
    entry.subtitle,
    ...(entry.aliases ?? []),
    shortcut && formatShortcutForDisplay(shortcut),
  ].some((text) => text?.toLowerCase().includes(q));
};

export const ShortcutsPanel: Component = () => {
  const [filter, setFilter] = createSignal("");
  const [editing, setEditing] = createSignal<{ entry: CatalogEntry; proposed?: string } | null>(
    null,
  );

  const groups = createMemo(() => {
    const byGroup = new Map<string, CatalogEntry[]>();
    for (const entry of commandCatalog()) {
      if (!matchesFilter(entry, filter())) continue;
      byGroup.set(entry.group, [...(byGroup.get(entry.group) ?? []), entry]);
    }
    return [...byGroup]
      .sort(([a], [b]) => LAST.indexOf(a) - LAST.indexOf(b) || a.localeCompare(b))
      .map(([name, entries]) => ({
        name,
        entries: entries.sort((a, b) => a.title.localeCompare(b.title)),
      }));
  });

  const reset = async (entry: CatalogEntry) => {
    const original = entry.shortcut ?? "";
    // The keys it came with may be another command's by now.
    if (original && (await shortcutConflicts(entry, original)).commands.length > 0) {
      setEditing({ entry, proposed: original });
      return;
    }
    assignShortcut(entry, original);
  };

  const resetAll = async () => {
    const { ask } = await import("@tauri-apps/plugin-dialog");
    const yes = await ask("Give every command the shortcut it came with?", {
      title: "Reset all shortcuts",
      kind: "warning",
      okLabel: "Reset all",
      cancelLabel: "Cancel",
    });
    if (yes) resetAllShortcuts();
  };

  return (
    <div class="space-y-3">
      <Card
        setting="shortcuts"
        subtitle="Choose the keys of any command. Commands for a project or a PDF only work while one is open."
        action={
          <Button
            variant="secondary"
            size="sm"
            class="h-8 flex-shrink-0"
            disabled={Object.keys(shortcutOverrides()).length === 0}
            onClick={() => inBackground(resetAll())}
          >
            Reset all
          </Button>
        }
      >
        <div class="space-y-2 border-b border-glass-stroke px-5 py-3.5">
          <TextField
            label="Filter commands"
            hideLabel
            size="sm"
            type="search"
            placeholder="Filter by name or by keys"
            value={filter()}
            onInput={(e) => setFilter(e.currentTarget.value)}
          />
          <Show when={editorSettings().keybindings === "vim"}>
            <p class="text-xs leading-relaxed text-fg-2">
              Vim keybindings are on. In the source, Vim takes the keys it knows before any
              shortcut here does.
            </p>
          </Show>
          <Show when={editorSettings().keybindings === "emacs"}>
            <p class="text-xs leading-relaxed text-fg-2">
              Emacs keybindings are on. In the source, they win over the shortcuts here, except
              over Compile and the command palette. C-x C-s saves.
            </p>
          </Show>
        </div>
        <For
          each={groups()}
          fallback={
            <p class="px-5 py-6 text-center text-sm text-fg-3">No command matches the filter.</p>
          }
        >
          {(group) => (
            <section aria-label={group.name}>
              <div class="label-xs border-t border-glass-stroke px-5 pb-1 pt-3.5 text-fg-3">
                {group.name}
              </div>
              <For each={group.entries}>
                {(entry) => (
                  <ShortcutRow
                    entry={entry}
                    onChange={() => setEditing({ entry })}
                    onReset={() => inBackground(reset(entry))}
                  />
                )}
              </For>
            </section>
          )}
        </For>
      </Card>
      <MouseCard />
      <Show when={editing()} keyed>
        {(target) => (
          <ShortcutDialog
            entry={target.entry}
            proposed={target.proposed}
            onClose={() => setEditing(null)}
          />
        )}
      </Show>
    </div>
  );
};

const ShortcutRow: Component<{
  entry: CatalogEntry;
  onChange: () => void;
  onReset: () => void;
}> = (props) => {
  const shortcut = () => chosenShortcut(props.entry);
  const isChanged = () => props.entry.id in shortcutOverrides();
  // Words, where the hint draws signs a screen reader has no good name for.
  const spoken = () => shortcut()?.replace("Mod", isMac ? "Command" : "Ctrl") ?? "none";
  return (
    <ListRow command={props.entry.id} label={props.entry.title} hint={props.entry.subtitle}>
      <div class="flex items-center gap-2">
        <Show when={shortcut()} fallback={<span class="text-xs text-fg-3">None</span>}>
          {(keys) => <KbdHint shortcut={keys()} size="md" always />}
        </Show>
        <Show when={isChanged()}>
          <IconButton
            label={
              props.entry.shortcut
                ? `Reset ${props.entry.title} to ${formatShortcutForDisplay(props.entry.shortcut)}`
                : `Reset ${props.entry.title} to no shortcut`
            }
            touchTarget
            onClick={() => props.onReset()}
          >
            <RotateCcw size={13} />
          </IconButton>
        </Show>
        <Button
          variant="secondary"
          size="sm"
          aria-label={`Change the shortcut of ${props.entry.title}, now ${spoken()}`}
          onClick={() => props.onChange()}
        >
          Change
        </Button>
      </div>
    </ListRow>
  );
};

const ShortcutDialog: Component<{
  entry: CatalogEntry;
  /** Keys to start with, for a reset that needs a decision. */
  proposed?: string;
  onClose: () => void;
}> = (props) => {
  const [keys, setKeys] = createSignal<string | null>(props.proposed ?? null);
  const [conflicts, setConflicts] = createSignal<ShortcutConflicts | null>(null);
  setRecordingShortcut(true);
  onCleanup(() => setRecordingShortcut(false));

  createEffect(
    on(keys, (pressed) => {
      setConflicts(null);
      if (!pressed || !isCommandKey(pressed)) return;
      inBackground(shortcutConflicts(props.entry, pressed).then((found) => {
        if (keys() === pressed) setConflicts(found);
      }));
    }),
  );

  const problem = (): string | null => {
    const pressed = keys();
    if (!pressed) return null;
    return isCommandKey(pressed)
      ? (conflicts()?.blocked ?? null)
      : "These keys type text or move the cursor. Hold another key with them, such as Ctrl or Alt, or use a function key.";
  };
  const canSave = () => keys() !== null && conflicts() !== null && problem() === null;

  const save = () => {
    const pressed = keys();
    const found = conflicts();
    if (!pressed || !found || !canSave()) return;
    assignShortcut(
      props.entry,
      pressed,
      found.commands.map((c) => c.id),
    );
    props.onClose();
  };
  const remove = () => {
    assignShortcut(props.entry, "");
    props.onClose();
  };

  // A native listener: the keyboard router on the window must not get the keys.
  const onKeyDown = (event: KeyboardEvent) => {
    const plain = !(event.ctrlKey || event.altKey || event.metaKey);
    if (plain && (event.key === "Escape" || event.key === "Tab")) return;
    event.preventDefault();
    event.stopPropagation();
    if (plain && event.key === "Enter" && !event.shiftKey && keys() !== null) {
      save();
      return;
    }
    const pressed = shortcutFromEvent(event);
    if (pressed) setKeys(pressed);
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
      title={`Shortcut for ${props.entry.title}`}
      description="Press the new keys together."
      footer={
        <>
          <Show when={chosenShortcut(props.entry)}>
            <Button variant="ghost" size="compact" class="mr-auto" onClick={remove}>
              Remove shortcut
            </Button>
          </Show>
          <Button variant="secondary" size="compact" onClick={() => props.onClose()}>
            Cancel
          </Button>
          <Button variant="primary" size="compact" disabled={!canSave()} onClick={save}>
            Save
          </Button>
        </>
      }
    >
      <button
        type="button"
        autofocus
        aria-label="New shortcut"
        aria-describedby="shortcut-report"
        on:keydown={onKeyDown}
        class="flex h-16 w-full items-center justify-center rounded-lg border border-dashed border-[var(--color-control-stroke)] bg-[var(--color-control-fill)] text-sm text-fg-2 focus-visible:outline-2 focus-visible:outline-[var(--color-focus-ring)]"
      >
        <Show when={keys()} fallback="Waiting for keys">
          {(pressed) => (
            <span class="mono text-lg font-semibold text-fg-1">
              {formatShortcutForDisplay(pressed())}
            </span>
          )}
        </Show>
      </button>
      <div id="shortcut-report" role="status" class="mt-3 min-h-10 space-y-1 text-sm text-fg-2">
        <Show when={problem()}>
          {(text) => <p style={{ color: "var(--color-err)" }}>{text()}</p>}
        </Show>
        <Show when={conflicts()?.commands.length}>
          <p class="text-fg-1">
            {list(conflicts()!.commands.map((c) => c.title))} has these keys now. If you save, it
            has no shortcut.
          </p>
        </Show>
        <For each={conflicts()?.notes}>{(note) => <p>{note}</p>}</For>
        <Show when={canSave() && !conflicts()?.commands.length && !conflicts()?.notes.length}>
          <p>No other command has these keys.</p>
        </Show>
      </div>
    </Dialog>
  );
};

const MouseCard: Component = () => (
  <Card setting="mouse-keys" subtitle="Keys to hold while you click. These cannot be changed.">
    <ListRow
      label="Add a cursor"
      hint="Click in the source while you hold the key, once for every cursor. Off in visual editing."
    >
      <KbdHint shortcut="Alt" size="md" always />
    </ListRow>
    <ListRow
      label="Select a column"
      hint="Drag across the lines of the source while you hold the keys. Off in visual editing."
    >
      <KbdHint shortcut="Shift+Alt" size="md" always />
    </ListRow>
    <ListRow
      label="Follow a definition"
      hint="Click a label, a citation, or another name in the source while you hold the key."
    >
      <KbdHint shortcut="Mod" size="md" always />
    </ListRow>
    <ListRow
      label="Jump to source"
      hint="Double-click (or Shift+click) anywhere on the PDF preview to jump the editor to that line."
    >
      <KbdHint shortcut="Shift" size="md" always />
    </ListRow>
  </Card>
);
