/**
 * Cloud-backed project creation. The remote root is `Typeward/<project name>`
 * (see `core/remote-root.ts`).
 */

import { exists, readDir, remove, writeTextFile } from "@tauri-apps/plugin-fs";

import * as ipc from "~/ipc";
import type { Project, ProjectFormat } from "~/adapters/types";

import { SyncEngine, projectCacheRoot } from "./core";
import {
  cloudProviderForAccount,
  findLocalCopy,
  type CloudAccountRef,
} from "./registry";
import type { RemoteFolder } from "~/integrations/types";

export interface CreateCloudBackedProjectOptions {
  account: CloudAccountRef;
  remoteRoot: RemoteFolder;
  /** Display name for the new project. */
  name: string;
  format: ProjectFormat;
  /** Of the document that an empty folder starts with. */
  language?: string;
  projectsRoot: string;
}

export interface CreateCloudBackedProjectResult {
  project: Project;
  /** This device already had a copy, possibly in the trash. Nothing was made. */
  existing: boolean;
}

export async function createCloudBackedProject(
  opts: CreateCloudBackedProjectOptions,
): Promise<CreateCloudBackedProjectResult> {
  const here = await ipc.listProjects(opts.projectsRoot);
  const copy = findLocalCopy(here, opts.account, opts.remoteRoot.id);
  if (copy) return { project: copy, existing: true };

  const { projectId, cacheRoot } = await freeCacheRoot(opts);
  try {
    return { project: await setUp(opts, projectId, cacheRoot), existing: false };
  } catch (e) {
    // Only what this attempt downloaded. Left behind, it would be a folder
    // nobody can see or use, and the next attempt starts a new one.
    await remove(cacheRoot, { recursive: true }).catch(() => {});
    throw e;
  }
}

async function setUp(
  opts: CreateCloudBackedProjectOptions,
  projectId: string,
  cacheRoot: string,
): Promise<Project> {
  const { name } = opts;
  const provider = cloudProviderForAccount(opts.account);
  const engine = new SyncEngine(provider, {
    providerId: provider.id,
    projectId,
    rootId: opts.remoteRoot.id,
    projectsRoot: opts.projectsRoot,
    cacheRoot,
  });

  // Plant the remote folder. A new project's folder under `Typeward/` does
  // not exist yet, and the enumeration below would 404 on it; the call is
  // idempotent, so re-opening an existing remote folder costs one MKCOL.
  await provider.ensureFolder(opts.remoteRoot.id);

  // Seed the cache from existing remote content before any metadata is written.
  // This downloads remote files, records their sync state, and persists the
  // post-enumeration cursor so the first sync pass continues cleanly instead of
  // conflicting a planted starter against the remote.
  const seededCount = await engine.seedFromRemote();

  let project: Project;
  if (seededCount > 0) {
    // Remote had content — detect the root file from what we just downloaded.
    try {
      project = await ipc.importProjectFolder(cacheRoot, name);
    } catch (e) {
      // With a document in the folder it failed for another reason, and the
      // starter could replace the user's own main file, here and on the server.
      if (await hasDocument(cacheRoot)) throw e;
      // Remote folder has files but no .tex/.typ entry: add a starter for the
      // requested format, then import. The first start of the engine uploads it.
      await seedStarterFile(cacheRoot, name, opts.format);
      project = await ipc.importProjectFolder(cacheRoot, name);
    }
  } else {
    // Empty remote — the usual starter shell; the engine uploads it on its first start.
    project = await ipc.createProject({
      name,
      format: opts.format,
      language: opts.language,
      parent: cacheRoot,
    });
  }

  // The binding is what makes opening the project start an engine.
  return ipc.setProjectIntegrations(project.rootPath, {
    cloudOrigin: {
      provider: opts.account.provider,
      accountId: opts.account.accountId,
      remotePath: opts.remoteRoot.id,
    },
  });
}

/** Whether the folder has a file that a project can start from. */
async function hasDocument(cacheRoot: string): Promise<boolean> {
  return (await readDir(cacheRoot)).some(({ name }) => /\.(tex|typ)$/i.test(name));
}

/** A cache folder that does not exist yet, so a failed attempt may remove it. */
async function freeCacheRoot(
  opts: CreateCloudBackedProjectOptions,
): Promise<{ projectId: string; cacheRoot: string }> {
  for (;;) {
    const projectId = makeProjectId(opts.remoteRoot.name);
    const cacheRoot = projectCacheRoot(opts.projectsRoot, opts.account.provider, projectId);
    if (!(await exists(cacheRoot))) return { projectId, cacheRoot };
  }
}

/**
 * Minimal starter for a remote folder that had files but no LaTeX/Typst entry.
 *
 * Mirrors Rust's canonical `ProjectFormat::starter_content` (project.rs); kept
 * in sync by hand because no existing IPC seeds a starter into a pre-existing
 * folder (create_project makes a fresh directory, import_project_folder only
 * detects an existing root file). Keep the two in step until a
 * write_starter_file IPC exists.
 */
async function seedStarterFile(
  cacheRoot: string,
  name: string,
  format: ProjectFormat,
): Promise<void> {
  const sep = cacheRoot.includes("\\") ? "\\" : "/";
  const file = format === "typst" ? "main.typ" : "main.tex";
  const content =
    format === "typst"
      ? `= ${name}\n\nWelcome to ${name}.\n`
      : `\\documentclass{article}\n\\title{${name}}\n\\author{}\n\\date{\\today}\n\n\\begin{document}\n\\maketitle\n\nWelcome to ${name}.\n\\end{document}\n`;
  await writeTextFile(`${cacheRoot}${sep}${file}`, content);
}

function makeProjectId(folderName: string): string {
  const slug = folderName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32) || "project";
  const suffix = Math.random().toString(36).slice(2, 8);
  return `${slug}-${suffix}`;
}
