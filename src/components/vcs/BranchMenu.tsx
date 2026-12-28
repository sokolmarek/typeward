import { DropdownMenu } from "@kobalte/core/dropdown-menu";
import { Check, ChevronDown, GitBranch, Plus } from "lucide-solid";
import type { Component } from "solid-js";
import { For, Show, createEffect, createResource, createSignal, on } from "solid-js";

import { Button } from "~/components/primitives/Button";
import { Dialog } from "~/components/primitives/Dialog";
import * as ipc from "~/ipc";
import { describeIpcError } from "~/lib/errors";
import { inBackground } from "~/lib/in-background";
import { absoluteStamp, relativeTime } from "~/lib/time";

const ROW =
  "flex min-h-[var(--ui-row-sm)] w-full cursor-default items-center gap-2 rounded-md px-2 py-1 text-left text-sm text-fg-2 outline-none data-[highlighted]:bg-[var(--color-control-fill)] data-[highlighted]:text-fg-1 data-[disabled]:opacity-50";

/** The current branch, and the way to another one. */
export const BranchMenu: Component<{
  root: string;
  /** Null when a single commit is checked out instead of a branch. */
  branch: string | null;
  /** False before the first commit, when there is nothing to branch from. */
  hasCommits: boolean;
  busy: boolean;
  onSwitch: (branch: ipc.GitBranch) => void;
  /** Rejects with what is wrong with the name. */
  onCreate: (name: string) => Promise<void>;
}> = (props) => {
  const [open, setOpen] = createSignal(false);
  const [creating, setCreating] = createSignal(false);
  // Read when the menu opens: a branch made in another program shows up then.
  const [branches] = createResource(
    () => open() && props.hasCommits && props.root,
    (root) => ipc.gitBranchList(root),
  );
  const list = () =>
    branches.state === "ready" || branches.state === "refreshing"
      ? (branches.latest ?? [])
      : [];
  let createChosen = false;
  // Another project can open meanwhile, and the branch would be created there.
  createEffect(on(() => props.root, () => setCreating(false), { defer: true }));

  return (
    <>
      <DropdownMenu open={open()} onOpenChange={setOpen} placement="bottom-start" gutter={4}>
        <DropdownMenu.Trigger
          disabled={props.busy}
          aria-label={`Branch: ${props.branch ?? "none"}. Switch or create a branch`}
          class="lift flex min-w-0 items-center gap-1.5 rounded-md px-1.5 py-1 text-sm text-fg-1 enabled:hover:bg-[var(--color-control-fill)] disabled:opacity-[var(--ui-disabled-opacity)]"
        >
          <GitBranch class="ui-icon-sm flex-shrink-0 text-fg-3" />
          <span class="mono truncate" title={props.branch ?? undefined}>
            {props.branch ?? "No branch"}
          </span>
          <ChevronDown size={12} class="flex-shrink-0 text-fg-3" />
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content
            class="glass z-50 flex max-h-[min(60vh,var(--kb-popper-content-available-height))] w-[280px] flex-col rounded-lg p-[5px] outline-none"
            style={{ background: "var(--color-popover-bg)" }}
            onCloseAutoFocus={() => {
              if (!createChosen) return;
              createChosen = false;
              // The window takes the focus as it opens, so it waits until the
              // menu has handed the focus back to its button.
              queueMicrotask(() => setCreating(true));
            }}
          >
            <Show
              when={props.hasCommits}
              fallback={
                <div class="px-2 py-1.5 text-sm text-fg-2">
                  Make a first commit. After that you can create branches.
                </div>
              }
            >
              <DropdownMenu.Item
                class={ROW}
                onSelect={() => {
                  createChosen = true;
                }}
              >
                <Plus size={13} class="flex-shrink-0" />
                New branch…
              </DropdownMenu.Item>
              <DropdownMenu.Separator class="my-1 h-px border-0 bg-glass-stroke" />
              <div class="min-h-0 overflow-auto scroll">
                <Show when={branches.error}>
                  <div role="alert" class="select-text px-2 py-1.5 text-xs text-[var(--color-err)]">
                    {describeIpcError(branches.error)}
                  </div>
                </Show>
                <Show when={branches.loading && list().length === 0}>
                  <div class="px-2 py-1.5 text-sm text-fg-3">Loading branches…</div>
                </Show>
                <DropdownMenu.RadioGroup value={props.branch ?? ""}>
                  <For each={list()}>
                    {(branch) => (
                      <DropdownMenu.RadioItem
                        class={ROW}
                        value={branch.remote ?? branch.name}
                        textValue={branch.name}
                        closeOnSelect
                        onSelect={() => {
                          if (!branch.isHead) props.onSwitch(branch);
                        }}
                      >
                        <span class="flex w-[13px] flex-shrink-0 justify-center">
                          <DropdownMenu.ItemIndicator>
                            <Check size={13} />
                          </DropdownMenu.ItemIndicator>
                        </span>
                        <span class="min-w-0 flex-1">
                          <span class="mono block truncate" title={branch.name}>
                            {branch.name}
                          </span>
                          <Show when={branch.remote}>
                            <span class="block truncate text-xs text-fg-3">
                              Only on the remote, as {branch.remote}
                            </span>
                          </Show>
                        </span>
                        <Show when={branch.lastCommit}>
                          {(at) => (
                            <span
                              class="flex-shrink-0 text-xs text-fg-3"
                              title={`Last commit ${absoluteStamp(at() * 1000)}`}
                            >
                              {relativeTime(at() * 1000)}
                            </span>
                          )}
                        </Show>
                      </DropdownMenu.RadioItem>
                    )}
                  </For>
                </DropdownMenu.RadioGroup>
              </div>
            </Show>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu>
      <NewBranchDialog
        open={creating()}
        from={props.branch}
        onClose={() => setCreating(false)}
        onCreate={props.onCreate}
      />
    </>
  );
};

/** Git allows no spaces, and people type them. */
const branchName = (typed: string): string => typed.trim().replace(/\s+/g, "-");

const NewBranchDialog: Component<{
  open: boolean;
  from: string | null;
  onClose: () => void;
  onCreate: (name: string) => Promise<void>;
}> = (props) => {
  const [typed, setTyped] = createSignal("");
  const [error, setError] = createSignal<string | null>(null);
  const [saving, setSaving] = createSignal(false);
  const name = () => branchName(typed());

  const close = () => {
    setTyped("");
    setError(null);
    props.onClose();
  };
  const submit = async () => {
    if (name() === "" || saving()) return;
    setSaving(true);
    setError(null);
    try {
      await props.onCreate(name());
      close();
    } catch (e) {
      setError(describeIpcError(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open={props.open}
      onOpenChange={(open) => {
        if (!open) close();
      }}
      title="New branch"
      description={
        props.from
          ? `Starts from "${props.from}" as it is now and switches to the new branch. Your files do not change.`
          : "Starts from the commit you are on and switches to the new branch. Your files do not change."
      }
      widthClass="w-[440px]"
      footer={
        <>
          <Button variant="ghost" size="sm" onClick={close}>
            Cancel
          </Button>
          <Button
            variant="primary"
            size="sm"
            loading={saving()}
            disabled={name() === ""}
            onClick={() => inBackground(submit())}
          >
            Create branch
          </Button>
        </>
      }
    >
      <label class="block text-sm text-fg-2">
        Branch name
        <input
          type="text"
          value={typed()}
          onInput={(e) => {
            setTyped(e.currentTarget.value);
            setError(null);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.isComposing) {
              e.preventDefault();
              inBackground(submit());
            }
          }}
          placeholder="review-chapter-2"
          spellcheck={false}
          aria-invalid={error() !== null}
          aria-describedby="new-branch-note"
          class="glass-inset mt-1 w-full rounded-md px-2.5 py-2 text-sm text-fg-1 placeholder:text-fg-2 focus:outline-none focus:ring-1 focus:ring-[var(--color-accent-1)]"
        />
      </label>
      <div id="new-branch-note" class="mt-2 min-h-[1.25rem] text-xs text-fg-3">
        <Show
          when={error()}
          fallback={
            <Show when={name() !== typed().trim()}>
              The branch will be called <span class="mono text-fg-2">{name()}</span>.
            </Show>
          }
        >
          <span role="alert" class="text-[var(--color-err)]">
            {error()}
          </span>
        </Show>
      </div>
    </Dialog>
  );
};
