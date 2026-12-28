/**
 * Template gallery + variable form, packaged as a single dialog so the
 * caller (NewProjectDialog) doesn't manage the two-step flow.
 *
 * Two stages internally:
 *   1. Grid of cards filtered by format + tag. Click selects.
 *   2. Variable form for the manifest's `variables`, plus a name input.
 *      Submit dispatches `templateInstantiate` and resolves with the
 *      created Project.
 */

import { describeIpcError } from "~/lib/errors";
import { inBackground } from "~/lib/in-background";
import { ChevronLeft, FileText, Search } from "lucide-solid";
import type { Component } from "solid-js";
import { For, Show, createMemo, createResource, createSignal } from "solid-js";

import { DocumentLanguage, createDocumentLanguage } from "./DocumentLanguage";
import { shownTemplate } from "./builtin-templates";
import { Button } from "~/components/primitives/Button";
import { Dialog } from "~/components/primitives/Dialog";
import { t, tr } from "~/i18n";
import * as ipc from "~/ipc";
import type { Project } from "~/adapters/types";
import { SETTINGS_NOT_LOADED, profile, projectsRoot } from "~/stores/settings-store";

/** What a manifest leaves open and the profile knows, so the usual case needs no
 *  typing. The form stays editable. */
const seededDefault = (variable: ipc.TemplateVariable): string => {
  if (variable.default) return variable.default;
  switch (variable.key) {
    case "author":
    case "authors":
      return profile().displayName;
    case "institute":
      return profile().affiliation;
    default:
      return "";
  }
};

interface TemplateGalleryProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: (project: Project) => void;
}

export const TemplateGallery: Component<TemplateGalleryProps> = (props) => {
  const [search, setSearch] = createSignal("");
  const [selected, setSelected] = createSignal<ipc.TemplateManifest | null>(null);
  const [name, setName] = createSignal("");
  const [vars, setVars] = createSignal<Record<string, string>>({});
  const documentLanguage = createDocumentLanguage(() => selected()?.format ?? "typst");
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);

  const [templates] = createResource(
    () => props.open,
    async (isOpen) => {
      if (!isOpen) return [] as ipc.TemplateManifest[];
      return await ipc.templatesList();
    },
    { initialValue: [] },
  );

  const available = createMemo(() => {
    // Reading templates() while the resource is errored would rethrow here.
    if (templates.error) return [];
    return templates() ?? [];
  });

  const filtered = createMemo(() => {
    const q = search().trim().toLowerCase();
    if (!q) return available();
    return available().filter((template) =>
      [template, shownTemplate(template)].some((x) =>
        [x.name, x.description, ...x.tags, x.format].join(" ").toLowerCase().includes(q),
      ),
    );
  });

  const reset = () => {
    setSearch("");
    setSelected(null);
    setName("");
    setVars({});
    documentLanguage.reset();
    setError(null);
    setBusy(false);
  };

  const handleSelect = (template: ipc.TemplateManifest) => {
    setSelected(template);
    setName(template.name);
    setVars(
      Object.fromEntries(template.variables.map((v) => [v.key, seededDefault(v)])),
    );
  };

  const handleInstantiate = async () => {
    const template = selected();
    const dest = projectsRoot();
    if (!template) return;
    if (!dest) {
      setError(tr(SETTINGS_NOT_LOADED));
      return;
    }
    if (!name().trim()) {
      setError(t("Name is required."));
      return;
    }
    setError(null);
    setBusy(true);
    try {
      const project = await ipc.templateInstantiate(
        template.id,
        dest,
        name().trim(),
        vars(),
        template.language ? documentLanguage.language() : undefined,
      );
      reset();
      props.onCreated(project);
      props.onOpenChange(false);
    } catch (err) {
      setError(describeIpcError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={props.open}
      onOpenChange={(open) => {
        if (!open) reset();
        props.onOpenChange(open);
      }}
      title={
        selected()
          ? t("New project from {template}", { template: shownTemplate(selected()!).name })
          : t("Pick a template")
      }
      description={
        selected()
          ? t("Fill in the variables. They substitute into the starter files at create time.")
          : t(
              "Built-in templates ship with the app. Custom templates live under your app data directory.",
            )
      }
      widthClass="w-[680px]"
      footer={
        <Show
          when={selected()}
          fallback={
            <Button variant="ghost" onClick={() => props.onOpenChange(false)}>
              {t("Cancel")}
            </Button>
          }
        >
          <>
            <Button
              variant="ghost"
              leadingIcon={<ChevronLeft class="ui-icon-sm" />}
              onClick={() => setSelected(null)}
            >
              {t("Back")}
            </Button>
            <Button variant="primary" loading={busy()} onClick={() => inBackground(handleInstantiate())}>
              {busy() ? t("Creating…") : t("Create")}
            </Button>
          </>
        </Show>
      }
    >
      <Show
        when={selected()}
        fallback={
          <Show
            when={!templates.error}
            fallback={
              <div class="py-8 text-center text-sm text-[var(--color-err)]">
                {describeIpcError(templates.error)}
              </div>
            }
          >
            <GalleryGrid
              templates={filtered() ?? []}
              loading={templates.loading}
              search={search()}
              onSearchChange={setSearch}
              onSelect={handleSelect}
            />
          </Show>
        }
      >
        <VariableForm
          template={selected()!}
          name={name()}
          onNameChange={setName}
          vars={vars()}
          onVarChange={(key, value) => setVars({ ...vars(), [key]: value })}
          language={documentLanguage}
          onSubmit={() => {
            if (!busy()) inBackground(handleInstantiate());
          }}
          error={error()}
        />
      </Show>
    </Dialog>
  );
};

const GalleryGrid: Component<{
  templates: ipc.TemplateManifest[];
  loading: boolean;
  search: string;
  onSearchChange: (q: string) => void;
  onSelect: (t: ipc.TemplateManifest) => void;
}> = (props) => (
  <div class="flex flex-col gap-3">
    <div class="glass-inset flex h-9 items-center gap-2 rounded-md px-3 focus-within:ring-1 focus-within:ring-[var(--color-accent-1)]">
      <Search class="ui-icon-sm text-fg-3" />
      <input
        type="search"
        placeholder={t("Filter by name, format, or tag…")}
        value={props.search}
        onInput={(e) => props.onSearchChange(e.currentTarget.value)}
        class="h-full flex-1 bg-transparent text-sm text-fg-1 placeholder:text-fg-2 outline-none"
        autofocus
      />
    </div>
    <Show
      when={props.templates.length > 0}
      fallback={
        <div class="py-8 text-center text-sm text-fg-3">
          {props.loading ? t("Loading templates…") : t("No matching templates.")}
        </div>
      }
    >
      <For each={groups(props.templates)}>
        {(group) => (
          <section aria-label={group.heading} class="flex flex-col gap-2">
            <Show when={group.heading}>
              <h3 class="label-xs text-fg-3">{group.heading}</h3>
            </Show>
            <div class="grid grid-cols-2 gap-2">
              <For each={group.templates}>
                {(template) => (
                  <TemplateCard template={template} onSelect={() => props.onSelect(template)} />
                )}
              </For>
            </div>
          </section>
        )}
      </For>
    </Show>
  </div>
);

/** The user's own templates apart from the shipped ones, once there are any. */
function groups(
  templates: ipc.TemplateManifest[],
): { heading?: string; templates: ipc.TemplateManifest[] }[] {
  const custom = templates.filter((template) => template.source === "custom");
  if (custom.length === 0) return [{ templates }];
  const builtin = templates.filter((template) => template.source !== "custom");
  return [
    { heading: t("Custom##templates"), templates: custom },
    { heading: t("Built in##templates"), templates: builtin },
  ].filter((group) => group.templates.length > 0);
}

const TemplateCard: Component<{
  template: ipc.TemplateManifest;
  onSelect: () => void;
}> = (props) => {
  const shown = createMemo(() => shownTemplate(props.template));
  return (
    <button
      type="button"
      onClick={() => props.onSelect()}
      class="lift glass-inset flex flex-col items-start gap-1 rounded-lg border border-glass-stroke p-3 text-left hover:border-[var(--color-accent-1)]/40 hover:bg-[var(--color-control-fill)]"
    >
      <div class="flex w-full items-center gap-2">
        <FileText class="ui-icon-sm text-fg-3" />
        <span class="text-sm font-medium text-fg-1">
          {shown().name}
        </span>
        <span
          class="mono ml-auto rounded-full px-1.5 py-0.5 text-[10px] uppercase tracking-wider"
          style={{
            background: "var(--color-control-fill)",
            color: "var(--color-fg-3)",
          }}
        >
          {props.template.format}
        </span>
      </div>
      <Show when={shown().description}>
        <p class="line-clamp-2 text-xs leading-relaxed text-fg-3">
          {shown().description}
        </p>
      </Show>
      <Show when={shown().tags.length > 0}>
        <div class="flex flex-wrap gap-1">
          <For each={shown().tags}>
            {(tag) => (
              <span class="mono rounded-full bg-[var(--color-control-fill)] px-1.5 py-0.5 text-[10px] text-fg-3">
                {tag}
              </span>
            )}
          </For>
        </div>
      </Show>
    </button>
  );
};

const VariableForm: Component<{
  template: ipc.TemplateManifest;
  name: string;
  onNameChange: (v: string) => void;
  vars: Record<string, string>;
  onVarChange: (key: string, value: string) => void;
  language: ReturnType<typeof createDocumentLanguage>;
  onSubmit: () => void;
  error: string | null;
}> = (props) => (
  <div class="flex flex-col gap-3">
    <label class="flex flex-col gap-1">
      <span class="text-sm font-medium text-fg-2">
        {t("Project name")}
      </span>
      <input
        type="text"
        value={props.name}
        onInput={(e) => props.onNameChange(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.isComposing) props.onSubmit();
        }}
        class="glass-inset h-9 rounded-md px-2.5 text-sm text-fg-1 outline-none focus-visible:ring-1 focus-visible:ring-[var(--color-accent-1)]"
      />
    </label>

    <For each={shownTemplate(props.template).variables}>
      {(variable) => (
        <label class="flex flex-col gap-1">
          <span class="text-sm font-medium text-fg-2">
            {variable.label}
          </span>
          <Show
            when={variable.multiline}
            fallback={
              <input
                type="text"
                value={props.vars[variable.key] ?? ""}
                onInput={(e) => props.onVarChange(variable.key, e.currentTarget.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.isComposing) props.onSubmit();
                }}
                class="glass-inset h-9 rounded-md px-2.5 text-sm text-fg-1 outline-none focus-visible:ring-1 focus-visible:ring-[var(--color-accent-1)]"
              />
            }
          >
            <textarea
              value={props.vars[variable.key] ?? ""}
              onInput={(e) => props.onVarChange(variable.key, e.currentTarget.value)}
              rows={3}
              class="glass-inset resize-none rounded-md px-2.5 py-2 text-sm text-fg-1 outline-none focus-visible:ring-1 focus-visible:ring-[var(--color-accent-1)]"
            />
          </Show>
        </label>
      )}
    </For>

    <Show when={props.template.language}>
      <DocumentLanguage choice={props.language} />
    </Show>

    <Show when={props.error}>
      <div class="select-text text-sm text-[var(--color-err)]">
        {props.error}
      </div>
    </Show>
  </div>
);
