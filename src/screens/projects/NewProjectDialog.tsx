import { open as openFileDialog } from "@tauri-apps/plugin-dialog";
import type { Component } from "solid-js";
import { For, Match, Show, Switch, createMemo, createResource, createSignal } from "solid-js";
import type { Project, ProjectFormat } from "~/adapters/types";
import { TextField } from "~/components/forms/TextField";
import { Button } from "~/components/primitives/Button";
import { Dialog } from "~/components/primitives/Dialog";
import { TemplateGallery } from "~/components/templates/TemplateGallery";
import { CloneDialog } from "~/components/vcs/CloneDialog";
import { CLOUD_PROJECTS_FOLDER, remoteProjectFolder } from "~/integrations/cloud/core";
import { createCloudBackedProject } from "~/integrations/cloud/create";
import {
  cloudProviderForAccount,
  findLocalCopy,
  type CloudAccountRef,
} from "~/integrations/cloud/registry";
import * as ipc from "~/ipc";
import { isPlausibleDeadline } from "~/lib/deadlines";
import { describeIpcError } from "~/lib/errors";
import { notifyError } from "~/lib/toast";
import { create, isTrashed, projects, setTrashed } from "~/stores/projects-store";
import { integrationsSettings, projectsRoot } from "~/stores/settings-store";
import { DateField } from "./DateField";

const FORMATS: Array<{ id: ProjectFormat; label: string; sub: string }> = [
  { id: "latex", label: "LaTeX", sub: "main.tex + bib + figures" },
  { id: "typst", label: "Typst", sub: "Modern alternative to LaTeX" },
];

export const NewProjectDialog: Component<{
  open: boolean;
  onClose: () => void;
  onCreated: (project: Project) => void;
}> = (props) => {
  const [name, setName] = createSignal("");
  const [format, setFormat] = createSignal<ProjectFormat>("latex");
  const [deadlineInput, setDeadlineInput] = createSignal("");
  let deadlineField: HTMLInputElement | undefined;
  const [submitting, setSubmitting] = createSignal(false);
  const [err, setErr] = createSignal<string | null>(null);
  const [location, setLocation] = createSignal<"local" | "cloud">("local");
  const [picked, setPicked] = createSignal<CloudAccountRef | null>(null);
  const [cloneOpen, setCloneOpen] = createSignal(false);
  const [galleryOpen, setGalleryOpen] = createSignal(false);

  const importOverleafZip = async () => {
    const picked = await openFileDialog({
      title: "Pick an Overleaf-exported .zip",
      filters: [{ name: "Zip", extensions: ["zip"] }],
      multiple: false,
    });
    if (!picked || typeof picked !== "string") return;
    const root = projectsRoot();
    if (!root) {
      setErr("Set a projects root in Settings first.");
      return;
    }
    setErr(null);
    setSubmitting(true);
    try {
      const projectName = inferNameFromPath(picked);
      const project = await ipc.overleafImportZip(picked, root, projectName);
      reset();
      props.onCreated(project);
    } catch (e) {
      setErr(describeIpcError(e));
      setSubmitting(false);
    }
  };

  const cloudAccounts = createMemo<CloudAccountRef[]>(() =>
    integrationsSettings()
      .cloud.accounts.filter((a) => a.provider === "webdav")
      .map((a) => ({
        provider: a.provider as CloudAccountRef["provider"],
        accountId: a.accountId,
        label: a.label,
        baseUrl: a.baseUrl,
        username: a.username,
        allowPrivateHost: a.allowPrivateHost,
      })),
  );

  /** With one account there is nothing to pick. */
  const account = createMemo<CloudAccountRef | null>(
    () => picked() ?? (cloudAccounts().length === 1 ? cloudAccounts()[0] : null),
  );

  // Projects already in the server's `Typeward/` folder. Listing them is what
  // makes the second machine's "create it again with the same name" adopt the
  // existing folder instead of guessing at the spelling.
  const [listErr, setListErr] = createSignal<string | null>(null);
  const [remoteProjects] = createResource(
    () => props.open && location() === "cloud" && account(),
    async (acc) => {
      setListErr(null);
      try {
        return await cloudProviderForAccount(acc).listRoots();
      } catch (e) {
        setListErr(`Could not list the ${CLOUD_PROJECTS_FOLDER} folder: ${describeIpcError(e)}`);
        return [];
      }
    },
  );

  const remoteTarget = createMemo(() => {
    const trimmed = name().trim();
    return trimmed ? remoteProjectFolder(trimmed) : null;
  });

  /** The target folder is already on the server, so creating adopts its files. */
  const adoptsExisting = () => {
    const target = remoteTarget();
    return target != null && (remoteProjects() ?? []).some((f) => f.id === target.id);
  };

  const localCopyOf = (remotePath: string) => {
    const acc = account();
    return acc ? findLocalCopy(projects(), acc, remotePath) : undefined;
  };
  /** The project here that already syncs with the target folder. */
  const localCopy = createMemo(() => {
    const target = remoteTarget();
    return location() === "cloud" && target ? localCopyOf(target.id) : undefined;
  });
  const submitLabel = () => {
    const copy = localCopy();
    if (!copy) return submitting() ? "Creating…" : "Create";
    if (submitting()) return "Opening…";
    return isTrashed(copy) ? "Restore and open" : "Open project";
  };

  const reset = () => {
    setName("");
    setFormat("latex");
    setDeadlineInput("");
    setErr(null);
    setSubmitting(false);
    setLocation("local");
    setPicked(null);
  };

  const submit = async () => {
    if (!name().trim()) {
      setErr("Name is required");
      return;
    }
    const dl = localCopy() ? "" : deadlineInput();
    // A half-typed date reads as empty.
    if (!localCopy() && deadlineField?.validity.badInput) {
      setErr("Enter the whole date of the deadline, or leave it empty.");
      return;
    }
    if (dl && !isPlausibleDeadline(dl)) {
      setErr("Enter a year from 2000 to 2099 for the deadline, or leave it empty.");
      return;
    }
    setSubmitting(true);
    setErr(null);
    try {
      let project: Project;
      let existing = false;
      if (location() === "cloud") {
        const acc = account();
        const target = remoteTarget();
        const projRoot = projectsRoot();
        if (!acc || !target || !projRoot) {
          throw new Error("Pick a cloud account first.");
        }
        const result = await createCloudBackedProject({
          account: acc,
          remoteRoot: target,
          name: name().trim(),
          format: format(),
          projectsRoot: projRoot,
        });
        ({ project, existing } = result);
        if (isTrashed(project)) await setTrashed(project.rootPath, false);
      } else {
        project = await create({ name: name().trim(), format: format() });
      }
      if (dl && !existing) {
        try {
          await ipc.setProjectDeadline(project.rootPath, dl);
          project = { ...project, deadline: dl };
        } catch (e) {
          // The project exists, so it opens all the same.
          notifyError("Couldn't save the deadline", describeIpcError(e));
        }
      }
      reset();
      props.onCreated(project);
    } catch (e) {
      setErr(describeIpcError(e));
      setSubmitting(false);
    }
  };

  const handleOpenChange = (open: boolean) => {
    if (!open) {
      reset();
      props.onClose();
    }
  };

  return (
    <Dialog
      open={props.open}
      onOpenChange={handleOpenChange}
      title="New project"
      description="Pick a format. Typeward creates a folder under your projects root with a starter file."
      widthClass="w-[560px]"
      footer={
        <>
          <Button variant="ghost" onClick={() => handleOpenChange(false)}>
            Cancel
          </Button>
          <Button
            variant="primary"
            onClick={() => void submit()}
            disabled={submitting()}
          >
            {submitLabel()}
          </Button>
        </>
      }
    >
      <div class="flex flex-col gap-4">
        <div class="flex flex-wrap items-center gap-2 rounded-md border border-dashed border-glass-stroke px-3 py-2">
          <span class="text-xs text-fg-3">Or start from:</span>
          <Button variant="ghost" size="sm" onClick={() => setGalleryOpen(true)}>
            Template
          </Button>
          <Show when={ipc.gitAvailable()}>
            <span class="text-xs text-fg-3">·</span>
            <Button variant="ghost" size="sm" onClick={() => setCloneOpen(true)}>
              Clone repository
            </Button>
          </Show>
          <Button variant="ghost" size="sm" onClick={() => void importOverleafZip()}>
            Overleaf zip
          </Button>
        </div>

        <Show when={cloudAccounts().length > 0}>
          <fieldset class="flex flex-col gap-2">
            <legend class="text-sm font-medium text-fg-2">Where</legend>
            <div class="grid grid-cols-2 gap-2">
              <For each={[{ id: "local" as const, label: "Local", sub: "Folder under your projects root" }, { id: "cloud" as const, label: "Cloud", sub: "Sync with a connected WebDAV server" }]}>
                {(opt) => (
                  <label
                    class={`lift flex items-start gap-2.5 rounded-md border p-2.5 ${
                      location() === opt.id
                        ? "border-transparent bg-[var(--color-selection-bg)] shadow-[0_0_0_1.5px_var(--color-accent-1)]"
                        : "border-glass-stroke hover:bg-[var(--color-control-fill)]"
                    }`}
                  >
                    <input
                      type="radio"
                      name="location"
                      value={opt.id}
                      checked={location() === opt.id}
                      onChange={() => setLocation(opt.id)}
                      class="mt-1 h-3 w-3 accent-[var(--color-accent-1)]"
                    />
                    <div class="flex min-w-0 flex-1 flex-col">
                      <span class="text-sm font-medium text-fg-1">{opt.label}</span>
                      <span class="text-xs text-fg-2">{opt.sub}</span>
                    </div>
                  </label>
                )}
              </For>
            </div>
          </fieldset>
        </Show>

        <Show when={location() === "cloud"}>
          <fieldset class="flex flex-col gap-2">
            <legend class="text-sm font-medium text-fg-2">WebDAV server</legend>
            <div class="flex flex-col gap-1">
              <For each={cloudAccounts()}>
                {(acc) => (
                  <label
                    class={`lift flex items-center gap-2.5 rounded-md border px-2.5 py-1.5 ${
                      account()?.accountId === acc.accountId &&
                      account()?.provider === acc.provider
                        ? "border-transparent bg-[var(--color-selection-bg)] shadow-[0_0_0_1.5px_var(--color-accent-1)]"
                        : "border-glass-stroke hover:bg-[var(--color-control-fill)]"
                    }`}
                  >
                    <input
                      type="radio"
                      name="cloud-account"
                      checked={
                        account()?.accountId === acc.accountId &&
                        account()?.provider === acc.provider
                      }
                      onChange={() => setPicked(acc)}
                      class="h-3 w-3 accent-[var(--color-accent-1)]"
                    />
                    <span class="text-sm text-fg-1">
                      {acc.label ?? acc.accountId}
                    </span>
                  </label>
                )}
              </For>
            </div>
          </fieldset>
        </Show>

        <TextField
          label="Name"
          type="text"
          value={name()}
          onInput={(e) => setName(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.isComposing && !submitting()) void submit();
          }}
          placeholder="My thesis"
        />

        <Show when={location() === "cloud" && account()}>
          <fieldset class="flex flex-col gap-2">
            <legend class="text-sm font-medium text-fg-2">Remote folder</legend>
            <div class="text-xs leading-relaxed text-fg-3">
              Every cloud project lives in one{" "}
              <span class="mono text-fg-2">{CLOUD_PROJECTS_FOLDER}</span> folder on
              the server, created on first use.
              <Show when={remoteTarget()}>
                {" "}This one goes to{" "}
                <span class="mono text-fg-2">{remoteTarget()!.id}</span>.
              </Show>
            </div>
            <Switch>
              <Match when={localCopy()}>
                {(copy) => (
                  <div class="text-xs leading-relaxed" style={{ color: "var(--color-warn)" }}>
                    {isTrashed(copy())
                      ? `"${copy().name}" already syncs with that folder. It is in the trash on this device.`
                      : `"${copy().name}" on this device already syncs with that folder.`}
                  </div>
                )}
              </Match>
              <Match when={adoptsExisting()}>
                <div class="text-xs leading-relaxed" style={{ color: "var(--color-warn)" }}>
                  That folder is already on the server. Creating the project gets its files from
                  there instead of starting empty.
                </div>
              </Match>
            </Switch>
            <Show when={listErr()}>
              <div class="select-text text-xs text-[var(--color-err)]">{listErr()}</div>
            </Show>
            <Show
              when={!remoteProjects.loading}
              fallback={<div class="text-xs text-fg-3">Reading the server…</div>}
            >
              <Show when={(remoteProjects() ?? []).length > 0}>
                <div class="text-xs text-fg-3">
                  Already there (pick one to sync it to this device):
                </div>
                <div class="max-h-40 overflow-auto scroll rounded-md border border-glass-stroke">
                  <For each={remoteProjects() ?? []}>
                    {(folder) => (
                      <button
                        type="button"
                        onClick={() => setName(folder.name)}
                        class={`flex w-full items-center gap-2 border-b border-glass-stroke px-2.5 py-1.5 text-left last:border-b-0 ${
                          remoteTarget()?.id === folder.id
                            ? "bg-[var(--color-selection-bg)]"
                            : "hover:bg-[var(--color-control-fill)]"
                        }`}
                      >
                        <span class="min-w-0 flex-1 truncate text-sm text-fg-1">
                          {folder.name}
                        </span>
                        <Show when={localCopyOf(folder.id)}>
                          {(copy) => (
                            <span class="flex-shrink-0 text-xs text-fg-2">
                              {isTrashed(copy()) ? "In the trash here" : "On this device"}
                            </span>
                          )}
                        </Show>
                      </button>
                    )}
                  </For>
                </div>
              </Show>
            </Show>
          </fieldset>
        </Show>

        <Show when={!localCopy()}>
          <DateField
            ref={(el: HTMLInputElement) => (deadlineField = el)}
            label="Deadline (optional)"
            value={deadlineInput()}
            onInput={(e) => setDeadlineInput(e.currentTarget.value)}
          />

          <fieldset class="flex flex-col gap-2">
            <legend class="text-sm font-medium text-fg-2">Format</legend>
            <div class="grid grid-cols-2 gap-2">
              <For each={FORMATS}>
                {(f) => (
                  <label
                    class={`lift flex items-start gap-2.5 rounded-md border p-2.5 ${
                      format() === f.id
                        ? "border-transparent bg-[var(--color-selection-bg)] shadow-[0_0_0_1.5px_var(--color-accent-1)]"
                        : "border-glass-stroke hover:bg-[var(--color-control-fill)]"
                    }`}
                  >
                    <input
                      type="radio"
                      name="format"
                      value={f.id}
                      checked={format() === f.id}
                      onChange={() => setFormat(f.id)}
                      class="mt-1 h-3 w-3 accent-[var(--color-accent-1)]"
                    />
                    <div class="flex min-w-0 flex-1 flex-col">
                      <span class="text-sm font-medium text-fg-1">{f.label}</span>
                      <span class="text-xs text-fg-2">{f.sub}</span>
                    </div>
                  </label>
                )}
              </For>
            </div>
          </fieldset>
        </Show>

        <Show when={err()}>
          <div class="select-text text-sm text-[var(--color-err)]">{err()}</div>
        </Show>
      </div>
      <CloneDialog
        open={cloneOpen()}
        onOpenChange={setCloneOpen}
        onCloned={() => {
          reset();
          props.onClose();
        }}
      />
      <TemplateGallery
        open={galleryOpen()}
        onOpenChange={setGalleryOpen}
        onCreated={(project) => {
          reset();
          props.onCreated(project);
        }}
      />
    </Dialog>
  );
};

function inferNameFromPath(absPath: string): string {
  const trimmed = absPath.replace(/[\\/]+$/, "");
  const lastSep = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  const base = lastSep >= 0 ? trimmed.slice(lastSep + 1) : trimmed;
  return base.replace(/\.zip$/i, "");
}
