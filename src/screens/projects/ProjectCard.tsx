import { Cloud, CloudOff, FileText, FolderOpen, GitBranch, MoreHorizontal } from "lucide-solid";
import type { Component } from "solid-js";
import { For, Show, createResource } from "solid-js";
import type { Project, ProjectFormat } from "~/adapters/types";
import { tagTint, tintColor } from "~/components/projects/tints";
import { t, tn } from "~/i18n";
import { readCloudOrigin } from "~/integrations/cloud/registry";
import * as ipc from "~/ipc";
import type { SpaceDef } from "~/ipc";
import { absoluteStamp, relativeTime } from "~/lib/time";
import { ProjectWords } from "~/lib/word-count";
import { integrationsSettings } from "~/stores/settings-store";
import { touchAffordances } from "~/stores/viewport-store";
import { projectCardWords, spaces } from "~/stores/workspace-store";
import { DeadlineButton, type OpenDeadline } from "./DeadlinePopover";

const FORMAT_LABEL: Record<ProjectFormat, string> = {
  latex: "LaTeX",
  typst: "Typst",
};

// Theme-aware via CSS vars set in tokens.css + light theme overrides.
const FORMAT_ACCENT: Record<ProjectFormat, string> = {
  latex: "var(--format-latex)",
  typst: "var(--format-typst)",
};


const openOnKey = (onOpen: () => void) => (e: KeyboardEvent) => {
  // The buttons on the card have their own use for these keys.
  if (e.target !== e.currentTarget) return;
  if (e.key === "Enter" || e.key === " ") {
    e.preventDefault();
    onOpen();
  }
};

/** Resolve a project's space to its catalog entry (for the tint bar + title). */
const spaceOf = (p: Project): SpaceDef | undefined =>
  p.space ? spaces().find((s) => s.id === p.space) : undefined;


/** Cloud + git presence chips, shown inline in the card/row footer. */
const SyncChips: Component<{ project: Project }> = (props) => {
  // readCloudOrigin, not the raw field: a project bound to a provider this
  // build no longer supports still carries `cloudOrigin` on disk, and claiming
  // it is synced when no engine will ever mount for it is worse than silence.
  const cloud = () => readCloudOrigin(props.project);
  const connected = (accountId: string) =>
    integrationsSettings().cloud.accounts.some((a) => a.accountId === accountId);
  const git = () => props.project.integrations?.git;
  return (
    <>
      <Show when={cloud()}>
        {(c) => (
          <span
            class="flex flex-shrink-0 items-center gap-1 text-fg-2"
            title={
              connected(c().accountId)
                ? t("Syncs with {path} on {account}", {
                    path: c().remotePath,
                    account: c().accountId,
                  })
                : t(
                    "Does not sync: {account} is not connected on this device. Connect it in Settings.",
                    { account: c().accountId },
                  )
            }
          >
            <Show when={connected(c().accountId)} fallback={<CloudOff size={11} />}>
              <Cloud size={11} />
            </Show>
            {connected(c().accountId) ? t("Cloud") : t("Sync off")}
          </span>
        )}
      </Show>
      <Show when={git()}>
        {(g) => (
          <span
            class="flex flex-shrink-0 items-center text-fg-3"
            title={
              g().branch
                ? t("Git repository · {branch}", { branch: g().branch! })
                : t("Git repository")
            }
          >
            <GitBranch size={11} />
          </span>
        )}
      </Show>
    </>
  );
};

/** Full created/modified/last-opened stamps for a card/row title attribute. */
function metaTitle(p: Project): string {
  const parts: string[] = [];
  if (p.createdAt != null) parts.push(t("Created {when}", { when: absoluteStamp(p.createdAt) }));
  if (p.modifiedAt != null) parts.push(t("Modified {when}", { when: absoluteStamp(p.modifiedAt) }));
  if (p.lastOpenedAt != null)
    parts.push(t("Last opened {when}", { when: absoluteStamp(p.lastOpenedAt) }));
  return parts.join(" · ");
}

const OverflowButton: Component<{ onOpen: (x: number, y: number) => void }> = (
  props,
) => (
  <button
    type="button"
    aria-label={t("Project options")}
    onClick={(e) => {
      e.stopPropagation();
      const r = e.currentTarget.getBoundingClientRect();
      props.onOpen(r.left, r.bottom + 4);
    }}
    // 44px target on coarse pointers only — keyed on touchAffordances(), not
    // the viewport width, so narrow mouse-driven windows keep the compact size.
    class={`flex flex-shrink-0 items-center justify-center rounded text-fg-3 hover:bg-[var(--color-control-fill)] hover:text-fg-1 ${
      touchAffordances() ? "h-11 w-11" : "h-6 w-6"
    }`}
  >
    <MoreHorizontal size={14} />
  </button>
);

const ArchivedChip: Component = () => (
  <span
    class="mono rounded px-1.5 py-0.5 text-[10px] text-fg-3"
    style={{ background: "var(--color-control-fill)" }}
  >
    {t("Archived")}
  </span>
);

const TagChip: Component<{ tag: string }> = (props) => (
  <span
    class="mono flex items-center gap-1 rounded px-1 py-0.5 text-[10px] text-fg-3"
    style={{ background: "var(--color-control-fill)" }}
  >
    <span
      class="h-1 w-1 rounded-full"
      style={{ background: tagTint(props.tag) }}
    />
    <span class="max-w-[72px] truncate">{props.tag}</span>
  </span>
);

// Cards and rows have a fixed height, so the browser can leave out those that are
// scrolled away (`content-visibility`). With 200 projects that is most of the work.
interface CardProps {
  project: Project;
  trash: boolean;
  onOpen: () => void;
  onMenu: (x: number, y: number) => void;
  onDeadline: OpenDeadline;
}

export const ProjectCard: Component<CardProps> = (props) => {
  const accentColor = () => FORMAT_ACCENT[props.project.format];
  const tags = () => props.project.tags ?? [];
  const space = () => spaceOf(props.project);
  const cardTitle = () => {
    const s = space();
    const meta = metaTitle(props.project);
    return [s ? t("Space: {name}", { name: s.name }) : "", meta].filter(Boolean).join(" · ");
  };
  return (
    <div
      role="button"
      tabindex={0}
      title={cardTitle() || undefined}
      onClick={props.onOpen}
      onKeyDown={openOnKey(props.onOpen)}
      onContextMenu={(e) => {
        e.preventDefault();
        props.onMenu(e.clientX, e.clientY);
      }}
      class={`card-glow group relative flex flex-col gap-2 overflow-hidden rounded-xl text-left ${
        props.project.archived || props.trash ? "opacity-60" : ""
      }`}
      style={{
        "min-height": "180px",
        "content-visibility": "auto",
        "contain-intrinsic-height": "auto 180px",
        background: "var(--color-card-bg)",
        padding: "var(--ui-pad-card)",
      }}
    >
      <Show when={space()}>
        {(s) => (
          <span
            class="pointer-events-none absolute inset-y-0 left-0 w-[3px]"
            style={{ background: tintColor(s().tint) }}
          />
        )}
      </Show>
      <div class="flex items-center gap-2">
        <span
          class="mono rounded px-1.5 py-0.5 text-[10px] font-medium"
          style={{
            background: "var(--color-control-fill)",
            color: accentColor(),
            border: `1px solid color-mix(in oklab, ${accentColor()} 30%, transparent)`,
          }}
        >
          {FORMAT_LABEL[props.project.format]}
        </span>
        <Show when={props.project.archived}>
          <ArchivedChip />
        </Show>
        <div class="ml-auto flex items-center gap-0.5">
          <Show when={!props.trash}>
            <DeadlineButton deadline={props.project.deadline} onOpen={props.onDeadline} />
          </Show>
          <OverflowButton onOpen={props.onMenu} />
        </div>
      </div>

      <div
        class="mt-1 flex-1 text-base font-semibold leading-snug text-fg-1"
        style={{
          "text-wrap": "pretty",
          display: "-webkit-box",
          "-webkit-line-clamp": 2,
          "-webkit-box-orient": "vertical",
          overflow: "hidden",
        }}
      >
        {props.project.name}
      </div>

      <Show when={tags().length > 0}>
        <div class="flex flex-wrap items-center gap-1">
          <For each={tags().slice(0, 3)}>{(tag) => <TagChip tag={tag} />}</For>
          <Show when={tags().length > 3}>
            <span class="mono text-[10px] text-fg-2">+{tags().length - 3}</span>
          </Show>
        </div>
      </Show>

      <div class="mono flex flex-col gap-0.5 text-xs text-fg-3">
        <div class="flex items-center justify-between gap-2">
          <span class="flex min-w-0 items-center gap-1.5">
            <FolderOpen size={10} style={{ opacity: 0.6 }} />
            <span class="truncate">{props.project.rootFile}</span>
            <SyncChips project={props.project} />
          </span>
          <ProjectWordCount project={props.project} />
        </div>
        <div class="truncate">
          <Show
            when={props.trash}
            fallback={
              <Show when={props.project.modifiedAt != null}>
                {t("Modified {when}", { when: relativeTime(props.project.modifiedAt!) })}
              </Show>
            }
          >
            <Show when={props.project.trashedAt != null}>
              {t("Trashed {when}", { when: relativeTime(props.project.trashedAt!) })}
            </Show>
          </Show>
        </div>
      </div>
    </div>
  );
};

/**
 * Words of the project from its root file on. Opt-in
 * (`workspace.projectCardWords`) because it reads the files of every project
 * when the library renders.
 */
const ProjectWordCount: Component<{ project: Project }> = (props) => {
  // A string, so that the files are read again only when it is a new version.
  const version = () => {
    const { rootPath, rootFile, modifiedAt } = props.project;
    return projectCardWords() && `${rootPath}\n${rootFile}\n${modifiedAt}`;
  };
  const [count] = createResource(version, () => {
    const { rootPath, rootFile } = props.project;
    return new ProjectWords((relPath) =>
      ipc.readProjectTextFile(rootPath, relPath).catch(() => null),
    ).total(rootFile);
  });
  return (
    <Show when={projectCardWords() && count() != null}>
      <span
        class="flex flex-shrink-0 items-center gap-1 text-fg-2"
        title={t("Words in the root file and the files that it includes")}
      >
        <FileText size={9} style={{ opacity: 0.6 }} />
        {tn(count()!, "{n}w", "{n}w")}
      </span>
    </Show>
  );
};

export const ProjectRow: Component<CardProps> = (props) => {
  const accentColor = () => FORMAT_ACCENT[props.project.format];
  const tags = () => props.project.tags ?? [];
  const space = () => spaceOf(props.project);
  return (
    <div
      role="button"
      tabindex={0}
      onClick={props.onOpen}
      onKeyDown={openOnKey(props.onOpen)}
      onContextMenu={(e) => {
        e.preventDefault();
        props.onMenu(e.clientX, e.clientY);
      }}
      class={`card-glow group relative flex items-center gap-3 overflow-hidden rounded-md px-3 text-left ${
        props.project.archived || props.trash ? "opacity-60" : ""
      }`}
      style={{
        height: "var(--ui-row-lg)",
        "content-visibility": "auto",
        background: "var(--color-card-bg)",
      }}
    >
      <Show when={space()}>
        {(s) => (
          <span
            class="pointer-events-none absolute inset-y-0 left-0 w-[3px]"
            style={{ background: tintColor(s().tint) }}
          />
        )}
      </Show>
      <span
        class="h-2 w-2 flex-shrink-0 rounded-full"
        style={{ background: accentColor() }}
      />
      <span class="min-w-0 truncate text-sm font-medium text-fg-1">
        {props.project.name}
      </span>
      <Show when={props.project.archived}>
        <ArchivedChip />
      </Show>
      <Show when={tags().length > 0}>
        <div class="hidden items-center gap-1 xl:flex">
          <For each={tags().slice(0, 2)}>{(tag) => <TagChip tag={tag} />}</For>
          <Show when={tags().length > 2}>
            <span class="mono text-[10px] text-fg-2">+{tags().length - 2}</span>
          </Show>
        </div>
      </Show>
      <span class="mono flex-shrink-0 text-xs text-fg-3">
        {FORMAT_LABEL[props.project.format]}
      </span>
      <span class="mono ml-auto flex flex-shrink-0 items-center gap-2 text-xs text-fg-3">
        <span title={metaTitle(props.project) || undefined}>
          <Show
            when={props.trash}
            fallback={
              <Show when={props.project.modifiedAt != null}>
                {t("Modified {when}", { when: relativeTime(props.project.modifiedAt!) })}
              </Show>
            }
          >
            <Show when={props.project.trashedAt != null}>
              {t("Trashed {when}", { when: relativeTime(props.project.trashedAt!) })}
            </Show>
          </Show>
        </span>
        <span class="truncate" style={{ "max-width": "180px" }}>
          {props.project.rootFile}
        </span>
        <SyncChips project={props.project} />
        <Show when={!props.trash}>
          <DeadlineButton deadline={props.project.deadline} onOpen={props.onDeadline} />
        </Show>
        <OverflowButton onOpen={props.onMenu} />
      </span>
    </div>
  );
};

