import { invoke } from "@tauri-apps/api/core";
import { t } from "~/i18n";
import { bytesBody, unframeMetaBody } from "~/integrations/ipc-frame";
import { isTauriMobile } from "~/lib/platform";
import type {
  CompileResult,
  Diagnostic,
  Project,
  ProjectBuild,
  ProjectFormat,
  ProjectIntegrations,
} from "~/adapters/types";

/** True on desktop builds (Win/Mac/Linux); false on Android/iOS. */
export function isDesktop(): boolean {
  return !isTauriMobile();
}

/**
 * Guard for wrappers whose Rust command is cfg-gated off mobile builds
 * (TeX detection, LSP — see `src-tauri/src/lib.rs`). Calling one on
 * mobile would otherwise reject with Tauri's opaque unknown-command error;
 * fail fast with an actionable message at the single wrapper chokepoint.
 */
export function assertDesktopCommand(command: string): void {
  if (isTauriMobile()) {
    throw new Error(
      t('"{command}" is a desktop-only feature, unavailable on this device.', { command }),
    );
  }
}

// ----- TeX engine detection ------------------------------------------------

export interface TexEngine {
  name: string;
  path: string | null;
  version: string | null;
  installed: boolean;
}

export interface EngineProbe {
  engines: TexEngine[];
  anyLatexAvailable: boolean;
  /** Whether this build ships the Tectonic sidecar (Windows/Linux ARM64 builds do not). */
  tectonicBundled: boolean;
}

export const detectTex = (): Promise<EngineProbe> => {
  assertDesktopCommand("detect_tex");
  return invoke("detect_tex");
};

// ----- Projects ------------------------------------------------------------

export const listProjects = (root?: string): Promise<Project[]> =>
  invoke("list_projects", { root });

export const createProject = (params: {
  name: string;
  format: ProjectFormat;
  parent?: string;
  /** One of `lib/document-language.ts`. English without it. */
  language?: string;
}): Promise<Project> => invoke("create_project", params);

export const openProject = (path: string): Promise<Project> =>
  invoke("open_project", { path });

/** `name` is the display name; without it the folder's name is used. */
export const importProjectFolder = (path: string, name?: string): Promise<Project> =>
  invoke("import_project_folder", { path, name: name ?? null });

export const setProjectIntegrations = (
  projectRoot: string,
  integrations: ProjectIntegrations,
): Promise<Project> =>
  invoke("set_project_integrations", { projectRoot, integrations });

/** Set (ISO `YYYY-MM-DD`) or clear (`null`) a project's deadline. */
export const setProjectDeadline = (
  projectRoot: string,
  deadline: string | null,
): Promise<Project> =>
  invoke("set_project_deadline", { projectRoot, deadline });

/** Replace a project's tag list (normalized + capped in Rust). */
export const setProjectTags = (
  projectRoot: string,
  tags: string[],
): Promise<Project> => invoke("set_project_tags", { projectRoot, tags });

/** Assign the project to a space (`null` clears membership). */
export const setProjectSpace = (
  projectRoot: string,
  space: string | null,
): Promise<Project> => invoke("set_project_space", { projectRoot, space });

/** Move a project to the in-app trash (`true`) or restore it (`false`). */
export const setProjectTrashed = (
  projectRoot: string,
  trashed: boolean,
): Promise<Project> => invoke("set_project_trashed", { projectRoot, trashed });

export const setProjectArchived = (
  projectRoot: string,
  archived: boolean,
): Promise<Project> =>
  invoke("set_project_archived", { projectRoot, archived });

/** Stamp the project's last-opened time. Fire-and-forget on open. */
export const touchProjectOpened = (projectRoot: string): Promise<void> =>
  invoke("touch_project_opened", { projectRoot });

/** Rename a project's display name (folder path unchanged). */
export const renameProject = (
  projectRoot: string,
  name: string,
): Promise<Project> => invoke("rename_project", { projectRoot, name });

/** Move a project to the OS trash (recoverable). */
export const deleteProject = (projectRoot: string): Promise<void> =>
  invoke("delete_project", { projectRoot });

/** Duplicate a project into a fresh sibling folder; returns the new project. */
export const duplicateProject = (
  projectRoot: string,
  newName?: string,
): Promise<Project> =>
  invoke("duplicate_project", { projectRoot, newName: newName ?? null });

export interface TodoItem {
  file: string;
  line: number;
  kind: "todo" | "fixme" | "note";
  text: string;
}

/** Scan the project's source files for TODO/FIXME/NOTE markers. */
export const scanProjectTodos = (projectRoot: string): Promise<TodoItem[]> =>
  invoke("scan_project_todos", { projectRoot });

// ----- File I/O ------------------------------------------------------------

export const readProjectTextFile = (
  projectRoot: string,
  relPath: string,
): Promise<string> =>
  invoke("read_project_text_file", { projectRoot, relPath });

/** How a file that is not UTF-8 reads in one encoding. */
export interface EncodingPreview {
  /** WHATWG name in lower case, for example `windows-1252`. */
  encoding: string;
  /** The first lines with more than ASCII in them. */
  lines: string[];
  /** Whether every byte has a meaning in this encoding. */
  fits: boolean;
}

/** Without an encoding, the most likely one is used. */
export const previewTextEncoding = (
  projectRoot: string,
  relPath: string,
  encoding?: string,
): Promise<EncodingPreview> =>
  invoke("preview_text_encoding", { projectRoot, relPath, encoding: encoding ?? null });

/** Save a UTF-8 copy beside the file. Resolves to the path of the copy. */
export const convertTextCopy = (
  projectRoot: string,
  relPath: string,
  encoding: string,
): Promise<string> => invoke("convert_text_copy", { projectRoot, relPath, encoding });

/**
 * Read raw bytes for a project-relative file. The WASM compile provider
 * pulls figure assets (`.png`/`.jpg`/`.pdf`) through this so
 * `\includegraphics{...}` resolves inside the engine's in-memory FS.
 *
 * The command returns a raw IPC body (ArrayBuffer), not a JSON number array,
 * so large reads don't pay the ~3-4x serialization bloat.
 */
export const readProjectBinaryFile = async (
  projectRoot: string,
  relPath: string,
): Promise<Uint8Array> => {
  const buf = await invoke<ArrayBuffer>("read_project_binary_file", {
    projectRoot,
    relPath,
  });
  return new Uint8Array(buf);
};

export const writeProjectTextFile = (
  projectRoot: string,
  relPath: string,
  content: string,
): Promise<void> =>
  invoke("write_project_text_file", { projectRoot, relPath, content });

/**
 * Ids of the review-comment shards present in `<project>/.typeward/reviews/`,
 * one per install that has ever commented on the project. Rust validates every
 * name against the id shape before returning it and folds the pre-shard
 * `comments.json` sidecar into this install's shard on the way, so the caller
 * only ever sees well-formed shards.
 */
export const listReviewShards = (projectRoot: string): Promise<string[]> =>
  invoke("list_review_shards", { projectRoot });

/**
 * Persist arbitrary binary bytes. Used by the LaTeX engine of the tablets to
 * save the PDF beside the main file, where every other engine puts it.
 *
 * The bytes ride as the raw IPC request body (ArrayBuffer) rather than a JSON
 * number array; the path metadata travels as percent-encoded headers (the JSON
 * arg slot is taken by the raw body, and header values must be ASCII).
 */
export const writeProjectBinaryFile = (
  projectRoot: string,
  relPath: string,
  bytes: Uint8Array,
): Promise<void> =>
  invoke("write_project_binary_file", bytesBody(bytes), {
    headers: {
      "x-project-root": encodeURIComponent(projectRoot),
      "x-rel-path": encodeURIComponent(relPath),
    },
  });

// ----- File-tree operations (context menus) --------------------------------
//
// Renderer-driven file ops backing the FileTree context menus. Each Rust
// command gates on the opened-project registry, validates the project-relative
// path (leading-dash guard included), and rejects `.typeward`/`.git` first
// components. The watcher picks the changes up automatically (fsVersion bump).

/** Repoint the project's entry (`rootFile`) — root-file picker / rename-the-root. */
export const setProjectRootFile = (
  projectRoot: string,
  relPath: string,
): Promise<Project> =>
  invoke("set_project_root_file", { projectRoot, relPath });

/** Move a project-relative file. Source must exist and not be a symlink; dest must be free. */
export const renameProjectFile = (
  projectRoot: string,
  fromRel: string,
  toRel: string,
): Promise<void> =>
  invoke("rename_project_file", { projectRoot, fromRel, toRel });

/** Trash (desktop) or hard-remove (mobile) a project-relative file or directory. */
export const deleteProjectPath = (
  projectRoot: string,
  relPath: string,
): Promise<void> =>
  invoke("delete_project_path", { projectRoot, relPath });

/** Create a project-relative directory (parents included). */
export const createProjectDir = (
  projectRoot: string,
  relPath: string,
): Promise<void> =>
  invoke("create_project_dir", { projectRoot, relPath });

/** Copy a project-relative file to a fresh "<name> copy.ext" sibling; returns the new rel path. */
export const duplicateProjectFile = (
  projectRoot: string,
  relPath: string,
): Promise<string> =>
  invoke("duplicate_project_file", { projectRoot, relPath });

/** Reveal a project-relative file in the OS file manager (registry-gated). */
export const revealProjectPath = (
  projectRoot: string,
  relPath: string,
): Promise<void> => invoke("reveal_project_path", { projectRoot, relPath });

/**
 * Copy OS-absolute files (drag-drop / file picker) into a project directory
 * (`""` = project root). Dropped/picked paths sit outside the fs plugin's
 * runtime scope, so the copy happens in Rust. Collisions auto-suffix " (2)";
 * returns the created rel paths.
 */
export const importFilesIntoProject = (
  projectRoot: string,
  targetRelDir: string,
  sourcePaths: string[],
): Promise<string[]> =>
  invoke("import_files_into_project", { projectRoot, targetRelDir, sourcePaths });

/**
 * Move a project-relative file or directory into another project directory
 * (`""` = project root), keeping the leaf name. Never overwrites; returns the
 * new rel path.
 */
export const moveProjectPath = (
  projectRoot: string,
  fromRel: string,
  toRelDir: string,
): Promise<string> =>
  invoke("move_project_path", { projectRoot, fromRel, toRelDir });

/**
 * Reuse the Rust LaTeX log parser from frontend compile paths (WASM engine).
 * Keeps diagnostic shape identical across engines without a TS duplicate.
 */
export const parseLatexLog = (
  log: string,
  entry: string,
  projectRoot?: string,
): Promise<Array<Diagnostic & { source: string }>> =>
  invoke("parse_latex_log_cmd", { log, entry, projectRoot });

// ----- Compile -------------------------------------------------------------

/**
 * Backend compile result wire shape. Matches the TS `CompileResult` type from
 * src/adapters/types.ts. Diagnostics carry a `source` field that the typed
 * adapter shape lacks; we drop it on the way through.
 */
interface BackendCompileResult {
  ok: boolean;
  outputPath?: string;
  diagnostics: Array<Diagnostic & { source: string }>;
  log: string;
  durationMs: number;
  pdfUnchanged?: boolean;
}

/** Structured, resolved build options passed to `compile_latex`. */
export interface BuildOptionsWire {
  engine: "pdflatex" | "xelatex" | "lualatex" | "tectonic";
  recipe: "latexmk" | "engine-only" | "engine-bibtex" | "engine-biber";
  shellEscape: boolean;
  synctex: boolean;
  haltOnError: boolean;
  /** Chapter-draft include stems (`chapters/ch010`); omitted for a full build. */
  includeOnly?: string[];
}

/**
 * Deletes auxiliary build artifacts (aux/bbl/log/…, plus every .aux in the
 * tree). Returns the number of files removed. The recovery for the stale-aux
 * wedge after a bibliography-setup change.
 */
export const compileClean = (project: Project): Promise<number> =>
  invoke<number>("compile_clean", { project });

// ----- LaTeX on tablets ------------------------------------------------------

/** Cuts the body of a framed answer into the files its header lists. */
function* framedFiles<T extends { size: number }>(
  files: T[],
  body: Uint8Array,
  isSent: (file: T) => boolean = () => true,
): Generator<[T, Uint8Array | undefined]> {
  let at = 0;
  for (const file of files) {
    if (!isSent(file)) yield [file, undefined];
    // A copy, because a view would keep the whole answer in memory.
    else yield [file, body.slice(at, (at += file.size))];
  }
}

export interface LatexProjectFiles {
  /** `bytes` is absent for a file that still has the stamp in `known`. */
  files: { path: string; stamp: string; bytes?: Uint8Array }[];
  /** Files the engine does not get: they are too large, or there are too many. */
  leftOut: { path: string; size: number; tooMany: boolean }[];
  /** Changed files did not fit into this answer. Ask again with the new stamps. */
  more: boolean;
}

export const latexProjectFiles = async (
  projectRoot: string,
  mainFile: string,
  known: Record<string, string>,
): Promise<LatexProjectFiles> => {
  const { meta, body } = unframeMetaBody<{
    files: { path: string; size: number; stamp: string; sent: boolean }[];
    leftOut: LatexProjectFiles["leftOut"];
    more: boolean;
  }>(await invoke<ArrayBuffer>("latex_project_files", { projectRoot, mainFile, known }));
  const files = [...framedFiles(meta.files, body, (f) => f.sent)];
  return {
    files: files.map(([{ path, stamp }, bytes]) => ({ path, stamp, bytes })),
    leftOut: meta.leftOut,
    more: meta.more,
  };
};

export interface LatexPackagesStatus {
  installed: boolean;
  installing: boolean;
  /** Bytes of an unfinished download that the next one continues from. */
  downloaded: number;
  downloadBytes: number;
  installedBytes: number;
}

export interface LatexPackagesProgress {
  step: "download" | "unpack";
  done: number;
  total: number;
}

export const latexPackagesStatus = (): Promise<LatexPackagesStatus> =>
  invoke("latex_packages_status");

/** Resolves to false when the user stopped the download. */
export const latexPackagesInstall = (): Promise<boolean> => invoke("latex_packages_install");

export const latexPackagesCancel = (): Promise<void> => invoke("latex_packages_cancel");

export const latexPackagesDelete = (): Promise<void> => invoke("latex_packages_delete");

/** Paths of the package files a document can need beyond the ones in the app. */
export const latexPackagesNeeded = (
  projectRoot: string,
  mainFile: string,
  missing: string[],
): Promise<string[]> => invoke("latex_packages_needed", { projectRoot, mainFile, missing });

export const latexPackagesRead = async (paths: string[]): Promise<Map<string, Uint8Array>> => {
  const { meta, body } = unframeMetaBody<{ path: string; size: number }[]>(
    await invoke<ArrayBuffer>("latex_packages_read", { paths }),
  );
  return new Map([...framedFiles(meta, body)].map(([file, bytes]) => [file.path, bytes!]));
};

/** Absolute path of a previous build's PDF still on disk, or null. */
export const probeLastBuildOutput = (project: Project): Promise<string | null> =>
  invoke<string | null>("probe_last_build_output", { project });

/** A `\label` or citation key with where it is defined. */
export interface IndexEntry {
  key: string;
  /** Project-relative path, forward slashes. */
  file: string;
  /** 1-based line. */
  line: number;
  /** Section title (labels) or bib entry title (citations); may be empty. */
  context: string;
}
export interface ProjectIndexResult {
  labels: IndexEntry[];
  citations: IndexEntry[];
  /** A cap was hit and the index is partial. */
  truncated: boolean;
}

/**
 * Scan (or return the cached) project-wide `\label` + citation-key index.
 * Pass `refresh: true` to force a rescan after files change on disk.
 */
export const indexProject = (
  projectRoot: string,
  refresh: boolean,
): Promise<ProjectIndexResult> =>
  invoke("index_project", { projectRoot, refresh });

/** Drop a project's cached index (on project close). */
export const unindexProject = (projectRoot: string): Promise<void> =>
  invoke("unindex_project", { projectRoot });

export interface RenameResult {
  /** Project-relative paths of the files that were rewritten. */
  filesChanged: string[];
  totalOccurrences: number;
  /** Files that may still use the old key, because they could not be read. */
  unread: string[];
  /** The project has more TeX files than the limit, and the rest was skipped. */
  truncated: boolean;
}

/**
 * Rename a `\label` and every `\ref`-family reference to it across the
 * project's `.tex` files. Either every file that uses the key is rewritten, or
 * none. The caller must save dirty buffers first and reload the affected open files after.
 */
export const renameProjectLabel = (
  projectRoot: string,
  oldKey: string,
  newKey: string,
): Promise<RenameResult> =>
  invoke("rename_project_label", { projectRoot, oldKey, newKey });

export interface ReferenceHit {
  file: string;
  line: number;
  /** "label" (the definition) or "ref" (a use). */
  kind: string;
  context: string;
}

export interface FoundReferences {
  references: ReferenceHit[];
  /** TeX files that were not searched. */
  unread: string[];
  truncated: boolean;
}

/** Every occurrence of a label key (definition + uses) across the project. */
export const findProjectReferences = (
  projectRoot: string,
  key: string,
): Promise<FoundReferences> =>
  invoke("find_project_references", { projectRoot, key });

export const compileLatex = async (
  project: Project,
  options: BuildOptionsWire,
  compileId?: string,
): Promise<CompileResult> => {
  const result = await invoke<BackendCompileResult>("compile_latex", {
    project,
    options,
    compileId,
  });
  return {
    ok: result.ok,
    outputPath: result.outputPath,
    diagnostics: result.diagnostics,
    log: result.log,
    durationMs: result.durationMs,
    pdfUnchanged: result.pdfUnchanged ?? false,
  };
};

/** Set (or clear with `null`) the per-project LaTeX build config. */
export const setProjectBuild = (
  projectRoot: string,
  build: ProjectBuild | null,
): Promise<Project> => invoke("set_project_build", { projectRoot, build });

/**
 * Set the languages a project is checked in, as BCP-47 tags with the main one
 * first. An empty list goes back to reading them from the main file.
 */
export const setProjectLanguages = (
  projectRoot: string,
  languages: string[],
): Promise<Project> => invoke("set_project_languages", { projectRoot, languages });

/**
 * The two ways a project can run programs of its own choosing during a compile,
 * each approved separately: `\write18` in the document, and the Perl in a
 * `latexmkrc`. Mirrors `TrustKind` in trust.rs.
 */
export type TrustKind = "shell-escape" | "latexmkrc";
export type TrustDecision = "granted" | "denied";

/**
 * Read a per-machine approval for a project (`null` = never decided).
 * `"changed"` is an approval of a `latexmkrc` that has other content now; it
 * allows nothing.
 */
export const trustGet = (
  projectRoot: string,
  kind: TrustKind,
): Promise<TrustDecision | "changed" | null> => invoke("trust_get", { projectRoot, kind });

/**
 * Record an approval. Denials/revocations apply as asked; a `"granted"` request
 * raises a NATIVE confirmation dialog in Rust the renderer can't fabricate, so
 * the returned value is the EFFECTIVE decision (`"granted"` only if the user
 * confirmed). A stored denial answers without a dialog: `trustClearDenial`
 * first to ask again.
 */
export const trustSet = (
  projectRoot: string,
  kind: TrustKind,
  grant: TrustDecision,
): Promise<TrustDecision> => invoke("trust_set", { projectRoot, kind, grant });

/**
 * Open a web or mail address that came out of a document. Rust shows it in a
 * native question first. Resolves to whether it was opened; rejects for any
 * other kind of address.
 */
export const openExternalLink = (url: string): Promise<boolean> =>
  invoke("open_external_link", { url });

/**
 * Clear a stored DENIAL so the trust prompt can run again, the reverse path for
 * "Blocked on this machine". A stored grant is untouched.
 */
export const trustClearDenial = (projectRoot: string, kind: TrustKind): Promise<void> =>
  invoke("trust_clear_denial", { projectRoot, kind });

/** The latexmkrc files the project carries, project-relative (usually none). */
export const listProjectLatexmkrc = (project: Project): Promise<string[]> =>
  invoke("list_project_latexmkrc", { project });

/** "auto" uses an installed `typst` tool, else the engine built into the app. */
export type TypstEngine = "auto" | "builtin" | "cli";

export const compileTypst = async (
  project: Project,
  compileId?: string,
  engine: TypstEngine = "auto",
): Promise<CompileResult> => {
  const result = await invoke<BackendCompileResult>("compile_typst", {
    project,
    compileId,
    engine,
  });
  return {
    ok: result.ok,
    outputPath: result.outputPath,
    diagnostics: result.diagnostics,
    log: result.log,
    durationMs: result.durationMs,
    pdfUnchanged: result.pdfUnchanged ?? false,
  };
};

/**
 * Kill an in-flight compile's process tree. Quietly succeeds when the id is
 * no longer registered (the compile finished first — a normal race). The
 * cancelled compile IPC itself rejects with the stable marker string exported
 * as `COMPILE_CANCELLED` from `~/commands/compile-runner`.
 */
export const compileCancel = (compileId: string): Promise<void> =>
  invoke("compile_cancel", { compileId });

// ----- SyncTeX -------------------------------------------------------------

export interface SyncTexForwardLocation {
  page: number;
  /** PDF points (1pt = 1/72 inch), top-left origin. */
  x: number;
  y: number;
  h: number;
  v: number;
  /** Enclosing hbox extents in pt; 0 when synctex did not report a box. */
  width: number;
  height: number;
}

export interface SyncTexInverseLocation {
  /** Absolute source path. */
  file: string;
  line: number;
}

export const synctexForward = (args: {
  projectRoot: string;
  pdfPath: string;
  /** Source file relative to projectRoot. */
  sourceFile: string;
  line: number;
}): Promise<SyncTexForwardLocation | null> => {
  return invoke("synctex_forward", { args });
};

export const synctexInverse = (args: {
  projectRoot: string;
  pdfPath: string;
  page: number;
  x: number;
  y: number;
}): Promise<SyncTexInverseLocation | null> => {
  return invoke("synctex_inverse", { args });
};

/** Source line to a place in the PDF, for the last document the built-in Typst
 *  engine compiled. Null when it did not compile this project. Points from the
 *  top left of the page. */
export const typstForward = (
  projectRoot: string,
  sourceFile: string,
  line: number,
): Promise<{ page: number; x: number; y: number } | null> => {
  return invoke("typst_forward", { projectRoot, sourceFile, line });
};

/** The reverse of {@link typstForward}. `file` is project-relative. */
export const typstInverse = (
  projectRoot: string,
  page: number,
  x: number,
  y: number,
): Promise<{ file: string; line: number } | null> => {
  return invoke("typst_inverse", { projectRoot, page, x, y });
};

// ----- Settings ------------------------------------------------------------

export interface AppSettings {
  theme: string;
  accent: string;
  editor: {
    autoCompile: boolean;
    /** "none" | "vim" | "emacs" — typed wide like lineHeight (Rust `String`);
     *  the store narrows it at the load boundary. */
    keybindings: string;
    lineWrap: boolean;
    fontSize: number;
    stopOnFirstError: boolean;
    lineNumbers: boolean;
    highlightActiveLine: boolean;
    autocomplete: boolean;
    bracketMatching: boolean;
    mathPreview: boolean;
    autoCloseBrackets: boolean;
    tabSize: number;
    lineHeight: string;
    autosaveEnabled: boolean;
    autosaveDelayMs: number;
    pdfDefaultZoom: number | string;
    pdfInvertDark: boolean;
    visualModeLatex: boolean;
  };
  projectsRoot: string;
  compileEngine: string;
  // Optional: settings.json files predating the built-in engine lack it.
  typstEngine?: string;
  onboarded: boolean;
  ui: UiSettings;
  workspace: WorkspaceSettings;
  integrations: IntegrationsSettings;
  // Optional: settings.json files predating the profile section lack it.
  profile?: ProfileSettings;
  // Optional: settings.json files predating the updates section lack it.
  updates?: UpdatesSettings;
  // Optional: settings.json files predating the history section lack it.
  history?: HistorySettings;
  // Optional: absent until the offline switch was first used.
  compile?: { strictOffline?: boolean };
  // Optional: settings.json files predating it lack it. "" is no shortcut.
  shortcuts?: Record<string, string>;
}

/** Local file-history retention (versions kept per file, clamped 10–200). */
export interface HistorySettings {
  maxVersionsPerFile: number;
}

/** Auto-update preferences. The launch check is a plain HTTPS GET to GitHub. */
export interface UpdatesSettings {
  checkAutomatically: boolean;
}

/** Who the user is on this machine. Local-only: it signs git commits and
 *  pre-fills authorship in new projects, and never leaves the device. */
export interface ProfileSettings {
  displayName: string;
  email: string;
  affiliation: string;
  /** Absolute path of the picture Rust copied into `<app_data>/profile/`.
   *  Backend-owned — `buildSettings()` omits it so a settings roundtrip
   *  can't clobber the real path. */
  avatarPath?: string;
  /** Stable per-install id, minted once by Rust at startup. It attributes
   *  review comments and names this install's review shard, so a project
   *  shared through a folder-sync client can tell two people apart.
   *  Backend-owned like `avatarPath` — never minted or cleared here. */
  localId?: string;
}

export interface UiSettings {
  /** "system", or an id of `i18n/languages.ts`. Missing in older files. */
  language?: string;
  density: string; // "compact" | "cozy" | "comfortable"
  /** Interface scale in percent (90–150, step 5). Optional: settings.json
   *  files predating the field lack it; absent = 100. */
  uiScale?: number;
  animations: boolean;
  ambientLights: boolean;
  accentGradient: boolean;
  glowEffects: boolean;
  customThemesEnabled: boolean;
  activeCustomTheme: string | null;
}

export interface WorkspaceSettings {
  enableSpaces: boolean;
  enableTags: boolean;
  notificationsPanelDefault: boolean;
  defaultView: string; // "cards" | "list"
  defaultSort: string; // "last-opened" | "created" | "name" | "modified" | "format"
  /** Per-card enable map for the Projects dashboard (legacy `widgets` name). */
  widgets: Record<string, boolean>;
  dashboardEnabled: boolean;
  dashboardOrder: string[];
  /** Show an approximate word count on each project card. */
  projectCardWords: boolean;
  /** Stat ids shown on the dashboard Statistics card (frontend coerces). */
  statsCards: string[];
  /** User-defined library spaces catalog (order = display order). */
  spaces: SpaceDef[];
  /** Editor pane layout ("split" | "editor" | "preview"). Optional:
   *  settings.json files predating the field lack it; absent = "split". */
  editorLayout?: string;
  /** Console dock ("drawer" | "pdf-tab"). Optional; absent = "pdf-tab". */
  consolePosition?: string;
  /** Sidebar width in px once the user drags the handle; null/absent = keep
   *  auto-fitting the tab strip. */
  sidebarPx?: number | null;
  /** Editor panel's fraction of the editor/preview split. Optional; absent
   *  = 0.55. */
  centerSplit?: number;
  /** Dot files and LaTeX auxiliary files in the file tree. Absent = off. */
  showHiddenFiles?: boolean;
}

/** A library "space" — a named, tinted grouping. `tint` is a palette id. */
export interface SpaceDef {
  id: string;
  name: string;
  tint: string;
}

/**
 * Per-integration preferences. Tokens NEVER live here — they're stored via
 * the OS keyring (see src/integrations/auth/credentials.ts). The fields
 * below only reference *which* keyring slot is in use.
 */
export interface IntegrationsSettings {
  references: ReferencesProvidersSettings;
  cloud: {
    accounts: Array<{
      provider: string;
      accountId: string;
      label?: string;
      baseUrl?: string;
      username?: string;
      allowPrivateHost?: boolean;
    }>;
  };
  ai: {
    /** Master switch — off hides every AI surface and deactivates providers. */
    enabled: boolean;
    activeProvider?: string;
    ollamaBaseUrl?: string;
    perProviderModel: Record<string, string>;
  };
  grammar: { enabled: boolean; language?: string };
  templates: { recentTemplateIds: string[] };
}

export interface ReferencesProvidersSettings {
  activeProvider?: string;
  betterBibTex: { enabled: boolean };
  zoteroWeb: { userId?: string };
  mendeley: {
    profileId?: string;
    displayName?: string;
    redirectUri?: string;
    clientId?: string;
  };
}

export const loadSettings = (): Promise<AppSettings> => invoke("load_settings");

/**
 * Drain the file path the OS handed us at launch ("Open with Typeward"), if
 * any. A cold launch delivers it before the webview exists, so Rust parks it
 * rather than emitting into the void; calling this is also what tells Rust a
 * listener is mounted, after which further opens arrive as events. Call exactly
 * once, from the open-with listener's mount.
 */
export const takePendingOpen = (): Promise<string | null> =>
  invoke("take_pending_open");

// ----- Files outside the app, Android only (src-tauri/src/android.rs) ------

export type PickKind = "any" | "image" | "zip";

/** Open the system picker. Resolves to paths that the import commands accept. */
export const pickFiles = (kind: PickKind, multiple: boolean): Promise<string[]> =>
  invoke("pick_files", { kind, multiple });

/**
 * Ask where to save a copy of a project file and write it there. Resolves to
 * false when the user picked no place.
 */
export const exportFile = (
  projectRoot: string,
  relPath: string,
  name: string,
): Promise<boolean> => invoke("export_file", { projectRoot, relPath, name });

/** The same for text that no file holds, such as the log of a compile. */
export const exportText = (text: string, name: string): Promise<boolean> =>
  invoke("export_text", { text, name });

/** Open the share sheet with a copy of a compiled PDF. */
export const sharePdf = (
  projectRoot: string,
  relPath: string,
  name: string,
): Promise<void> => invoke("share_pdf", { projectRoot, relPath, name });

/** Make a project out of one file that another app handed over. */
export const importFileAsProject = (sourcePath: string): Promise<Project> =>
  invoke("import_file_as_project", { sourcePath });

/**
 * How this build was installed, in the updater plugin's own vocabulary:
 * `deb` | `rpm` | `appimage` | `nsis` | `msi` | `app` | `unknown`. One is not from
 * there: `msix` is a copy that the Microsoft Store installs and updates.
 *
 * The value comes from a string the bundler patches into each binary, and it is
 * what the updater uses to pick a manifest entry (`{os}-{arch}-{installer}`
 * before `{os}-{arch}`). The frontend needs it to explain why a package cannot
 * update itself. `unknown` means an unpatched binary: a dev run, or a binary
 * copied out of its bundle.
 */
export const updaterInstallKind = (): Promise<string> =>
  invoke("updater_install_kind");

/** Overwrite settings.json with the defaults (Settings → Reset app data). */
export const resetSettings = (): Promise<void> => invoke("reset_settings");

/**
 * Zip the project sources (skips `.git`/`.typeward`, symlinks, build junk)
 * into the project's `.typeward/build/` sidecar and return the zip's path.
 */
export const exportProjectZip = (project: Project): Promise<string> =>
  invoke("export_project_zip", { project });

/**
 * Convert the project's root document to Word (`.docx`) or standalone HTML via
 * pandoc. The artifact lands in the project's `.typeward/build/` sidecar and
 * its absolute path is returned; the frontend copies the bytes to the user's
 * chosen destination through the dialog (same tail as {@link exportProjectZip}).
 */
export const exportPandoc = (
  project: Project,
  format: "docx" | "html",
): Promise<string> => invoke("export_pandoc", { project, format });

/** One highlight rect in top-origin, page-relative PDF points. */
export interface AnnotationQuad {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** One review comment flattened into a PDF annotation (anchor + text + tint). */
export interface AnnotationInput {
  /** Source file relative to the project root. */
  file: string;
  /** 1-based source line. */
  line: number;
  title: string;
  body: string;
  /** 1-based page, when the viewer already resolved this thread's geometry. */
  page?: number;
  /** Rects to highlight, top-origin pt. Empty falls back to SyncTeX in Rust. */
  quads?: AnnotationQuad[];
  /** Highlight tint as 0-1 RGB, pre-washed for the PDF's Multiply blend. */
  color?: [number, number, number];
}

/** An annotation that couldn't be placed (no SyncTeX mapping, missing file…). */
export interface SkippedAnnotation {
  file: string;
  line: number;
  reason: string;
}

export interface AnnotatedExportResult {
  /** Absolute path of the annotated PDF in `.typeward/build/`. */
  path: string;
  /** Count of successfully placed annotations. */
  annotated: number;
  skipped: SkippedAnnotation[];
}

/**
 * Place review comments into the compiled PDF as `/Highlight` annotations over
 * the text they anchor to, with the comment as the note body. Geometry comes
 * from the viewer when it has it, else from a SyncTeX forward search in Rust.
 * LaTeX-only (SyncTeX is the fallback mapping).
 */
export const exportPdfAnnotated = (
  project: Project,
  pdfPath: string,
  annotations: AnnotationInput[],
): Promise<AnnotatedExportResult> =>
  invoke("export_pdf_annotated", { project, pdfPath, annotations });

export const saveSettings = (settings: AppSettings): Promise<void> =>
  invoke("save_settings", { settings });

// ----- Profile -------------------------------------------------------------

/**
 * Copy an image into `<app_data>/profile/avatar.<ext>` and record it as the
 * profile picture; returns the stored absolute path. Rust writes the path into
 * settings.json itself, so the caller only mirrors the result into the store.
 */
export const setProfileAvatar = (sourcePath: string): Promise<string> =>
  invoke("set_profile_avatar", { sourcePath });

/** Forget the stored picture. Succeeds whether or not one was set. */
export const clearProfileAvatar = (): Promise<void> =>
  invoke("clear_profile_avatar");

// ----- texts of Rust ---------------------------------------------------------

/** The language of the native questions and the menu bar: an id of `i18n/languages.ts`. */
export const setInterfaceLanguage = (id: string): Promise<void> =>
  invoke("set_interface_language", { id });

// ----- macOS menu bar --------------------------------------------------------

/** Give the menu items their shortcuts. An item left out has none. */
export const setMenuShortcuts = (shortcuts: Record<string, string>): Promise<void> =>
  invoke("set_menu_shortcuts", { shortcuts });

// ----- Snippets -----------------------------------------------------------

export type SnippetFormat = "latex" | "typst" | "markdown" | "any";

export interface Snippet {
  id: string;
  name: string;
  /** What to type to get it. Empty for one that is only picked by name. */
  trigger: string;
  /** With `${1:hint}` for the places to fill in, see `~/lib/snippets/template`. */
  body: string;
  format: SnippetFormat;
}

export interface SnippetsResult {
  snippets: Snippet[];
  /** One line for each entry that could not be used. */
  problems: string[];
}

export const snippetsLoad = (): Promise<SnippetsResult> => invoke("snippets_load");

/** Replace all snippets. Returns them as they were stored. */
export const snippetsSave = (snippets: Snippet[]): Promise<Snippet[]> =>
  invoke("snippets_save", { snippets });

/** What is in a file that the user picked. Its snippets have no ids of use. */
export const snippetsReadFile = (path: string): Promise<SnippetsResult> =>
  invoke("snippets_read_file", { path });

// ----- Custom themes -------------------------------------------------------

export interface CustomTheme {
  id: string;
  name: string;
  base: string; // one of the built-in theme ids
  tokens: Record<string, string>;
}

export interface CustomThemesResult {
  themes: CustomTheme[];
  /** One line per file that failed validation (typo'd token, bad base, …). */
  warnings: string[];
}

/** Scan `<app_data>/themes/*.json` for user-authored themes. */
export const customThemesList = (): Promise<CustomThemesResult> =>
  invoke("custom_themes_list");

/** Write the bundled sample theme (no-op if present); returns its path. */
export const customThemeWriteSample = (): Promise<string> =>
  invoke("custom_theme_write_sample");

/** Open the custom themes folder in the OS file manager. */
export const customThemesOpenDir = (): Promise<void> =>
  invoke("custom_themes_open_dir");

// ----- Git ----------------------------------------------------------------

export type GitChangeKind =
  | "added"
  | "modified"
  | "deleted"
  | "renamed"
  | "typechange"
  | "none";

export interface GitFileStatus {
  path: string;
  staged: GitChangeKind;
  unstaged: GitChangeKind;
  untracked: boolean;
}

export interface GitStatusSummary {
  branch: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  /** The commit the branch is at, or null before the first one. */
  head: string | null;
  files: GitFileStatus[];
  /** Changed files left out of `files`, which has a limit. */
  more: number;
}

export interface GitCommit {
  oid: string;
  shortOid: string;
  message: string;
  authorName: string;
  authorEmail: string;
  /** Unix epoch seconds. */
  timestamp: number;
}

export interface GitCommitFile {
  path: string;
  /** The earlier name of a renamed file. */
  oldPath: string | null;
  kind: GitChangeKind;
}

export interface GitCommitDetail {
  /** The whole message. */
  message: string;
  /** The commit before this one, or null for the very first. */
  parent: string | null;
  files: GitCommitFile[];
  /** Changed files left out of `files`, which has a limit. */
  more: number;
}

/**
 * One side of a comparison. "other" is a link, a folder or a submodule. `lossy`
 * text is in another encoding than UTF-8, with characters replaced. A "large"
 * file on disk is text, and one in a commit can be anything.
 */
export type GitFileSide =
  | { kind: "text"; text: string; lossy: boolean }
  | { kind: "large"; text: null; lossy: boolean }
  | { kind: "binary" | "other"; text: null };

/** A side is null when the file does not exist there. */
export interface GitFileDiff {
  before: GitFileSide | null;
  after: GitFileSide | null;
}

export interface GitBranch {
  name: string;
  isHead: boolean;
  /** Set for a branch that is on a remote only, for example "origin/review". */
  remote: string | null;
  /** Unix epoch seconds. */
  lastCommit: number | null;
}

/** Files a git command wrote and deleted, relative to the project. */
export interface GitChangedFiles {
  changed: string[];
  removed: string[];
}

/** libgit2 (git2/OpenSSL) is desktop-only — the git commands are cfg-gated out
 * of mobile builds. `gitAvailable()` is the single lever every VCS surface
 * checks so mobile degrades to "no SCM" instead of throwing on an unknown IPC
 * command. */
export const gitAvailable = (): boolean => isDesktop();

export const gitInit = (repoPath: string, bare = false): Promise<void> => {
  assertDesktopCommand("git_init");
  return invoke("git_init", { repoPath, bare });
};

export const gitStatus = (repoPath: string): Promise<GitStatusSummary> => {
  assertDesktopCommand("git_status");
  return invoke("git_status", { repoPath });
};

/** An empty `paths` stages every change. */
export const gitStage = (repoPath: string, paths: string[]): Promise<void> => {
  assertDesktopCommand("git_stage");
  return invoke("git_stage", { repoPath, paths });
};

export const gitUnstage = (repoPath: string, paths: string[]): Promise<void> => {
  assertDesktopCommand("git_unstage");
  return invoke("git_unstage", { repoPath, paths });
};

// Commit identity comes from the user's own gitconfig (user.name/user.email);
// the app supplies none.
export const gitCommit = (repoPath: string, message: string): Promise<string> => {
  assertDesktopCommand("git_commit");
  return invoke("git_commit", { repoPath, message });
};

/**
 * Commits from `start` (the current one when left out) backwards, newest first.
 * Name the same `start` for every page, so a new commit does not shift them.
 */
export const gitLog = (
  repoPath: string,
  page: { start?: string; skip?: number; limit?: number },
): Promise<GitCommit[]> => {
  assertDesktopCommand("git_log");
  return invoke("git_log", { repoPath, ...page });
};

export const gitCommitDetail = (
  repoPath: string,
  commit: string,
): Promise<GitCommitDetail> => {
  assertDesktopCommand("git_commit_detail");
  return invoke("git_commit_detail", { repoPath, commit });
};

/**
 * The two texts behind a change: of `commit`, of what is staged, or of what is
 * on disk and not staged. `oldPath` is where a renamed file was before.
 */
export const gitFileDiff = (
  repoPath: string,
  file: { path: string; oldPath?: string | null; commit?: string; staged?: boolean },
): Promise<GitFileDiff> => {
  assertDesktopCommand("git_file_diff");
  return invoke("git_file_diff", { repoPath, staged: false, ...file });
};

/**
 * Overwrite one file with how `commit` has it, or with null with how it is
 * staged or was last committed. Go through `restoreFile` in git-actions, which
 * keeps what is replaced.
 */
export const gitRestoreFile = (
  repoPath: string,
  path: string,
  commit: string | null,
): Promise<void> => {
  assertDesktopCommand("git_restore_file");
  return invoke("git_restore_file", { repoPath, path, commit });
};

export const gitBranchList = (repoPath: string): Promise<GitBranch[]> => {
  assertDesktopCommand("git_branch_list");
  return invoke("git_branch_list", { repoPath });
};

export const gitBranchCreate = (
  repoPath: string,
  name: string,
  checkout = false,
): Promise<void> => {
  assertDesktopCommand("git_branch_create");
  return invoke("git_branch_create", { repoPath, name, checkout });
};

/** `track` names the branch on the remote when there is no local one yet. */
export const gitBranchCheckout = (
  repoPath: string,
  name: string,
  track: string | null,
): Promise<GitChangedFiles> => {
  assertDesktopCommand("git_branch_checkout");
  return invoke("git_branch_checkout", { repoPath, name, track });
};

export interface GitFetchResult {
  remote: string;
  /** Branches and tags that moved or appeared. */
  updated: number;
}

export interface GitPullResult extends GitChangedFiles {
  /** The branch pulled from, for example "origin/main". */
  upstream: string;
  /** 0 means the branch was already up to date. */
  commits: number;
}

export interface GitPushResult {
  /** The branch pushed to, for example "origin/main". */
  upstream: string;
  /** True when the push created the branch on the remote. */
  created: boolean;
  /** Commits sent to an existing branch; 0 means it was already up to date. */
  commits: number;
}

export const gitFetch = (
  repoPath: string,
  remote?: string,
): Promise<GitFetchResult> => {
  assertDesktopCommand("git_fetch");
  return invoke("git_fetch", { repoPath, remote });
};

export const gitPull = (repoPath: string, remote?: string): Promise<GitPullResult> => {
  assertDesktopCommand("git_pull");
  return invoke("git_pull", { repoPath, remote });
};

export const gitPush = (
  repoPath: string,
  remote?: string,
  branch?: string,
): Promise<GitPushResult> => {
  assertDesktopCommand("git_push");
  return invoke("git_push", { repoPath, remote, branch });
};

export const gitClone = (url: string, destPath: string): Promise<void> => {
  assertDesktopCommand("git_clone");
  return invoke("git_clone", { url, destPath });
};

export const overleafImportZip = (
  zipPath: string,
  parentDir: string,
  name: string,
): Promise<Project> => invoke("overleaf_import_zip", { zipPath, parentDir, name });

// ----- Spelling and grammar ----------------------------------------------

export type GrammarSyntax = "plain" | "markdown" | "latex" | "typst";

/** BCP-47 tags Harper's five English dialects map from. */
export type GrammarDialect = "en-US" | "en-GB" | "en-CA" | "en-AU" | "en-IN";

export const GRAMMAR_DIALECTS: readonly GrammarDialect[] = [
  "en-US",
  "en-GB",
  "en-CA",
  "en-AU",
  "en-IN",
];

/** Narrow a persisted `grammar.language` string to a known dialect, or undefined. */
export function asGrammarDialect(
  raw: string | undefined | null,
): GrammarDialect | undefined {
  return raw && (GRAMMAR_DIALECTS as readonly string[]).includes(raw)
    ? (raw as GrammarDialect)
    : undefined;
}

export interface GrammarDiagnostic {
  severity: "warning" | "info";
  message: string;
  file: string;
  line: number;
  col: number;
  endLine: number;
  endCol: number;
  source: string;
  /** What to put in place of the text. An empty one removes it. */
  replacements: string[];
  /** Harper `LintKind` key, e.g. "Spelling", "WordChoice". */
  kind: string;
  /** The word that is not in the dictionary, for a spelling issue. */
  word: string | null;
  /** Position-agnostic lint hash (decimal string) for `grammarIgnoreLint`. */
  contextHash: string;
}

/** The findings in one file, and what they can be relied on for. */
export interface GrammarReport {
  diagnostics: GrammarDiagnostic[];
  /** Languages of the document as BCP-47 tags, the main one first. */
  languages: string[];
  /** Those of them that need a dictionary first. */
  missing: string[];
  /** Most words are in none of the languages, so nothing is reported. */
  unclear: boolean;
  /** False when time ran out. The next check goes on from there. */
  complete: boolean;
}

/** `file` is relative to the project, whose languages decide what is right. */
export const grammarCheck = (
  projectRoot: string | null,
  text: string,
  file: string,
  syntax: GrammarSyntax,
  dialect?: GrammarDialect,
): Promise<GrammarReport> =>
  invoke("grammar_check", { projectRoot, text, file, syntax, dialect: dialect ?? null });

/** Add a word to the app-global personal dictionary (Harper stops flagging it). */
export const grammarAddWord = (word: string): Promise<void> =>
  invoke("grammar_add_word", { word });

export const grammarRemoveWord = (word: string): Promise<void> =>
  invoke("grammar_remove_word", { word });

export const grammarListWords = (): Promise<string[]> =>
  invoke("grammar_list_words");

/** Suppress a specific lint everywhere it recurs, by its `contextHash`. */
export const grammarIgnoreLint = (contextHash: string): Promise<void> =>
  invoke("grammar_ignore_lint", { contextHash });

export const grammarClearIgnored = (): Promise<void> =>
  invoke("grammar_clear_ignored");

/** A dictionary on this device, or one of those on offer. */
export interface SpellDictionary {
  /** BCP-47 tag of its language. */
  id: string;
  name: string;
  license: string | null;
  source: string;
  /** Bytes on disk, or to download. */
  size: number;
  installed: boolean;
}

export const spellDictionaries = (): Promise<SpellDictionary[]> =>
  invoke("spell_dictionaries");

export const spellDownloadDictionary = (id: string): Promise<void> =>
  invoke("spell_download_dictionary", { id });

/** Import by the path of either file, as the file dialog gave it. Resolves to
 *  the tag of the language it is for. */
export const spellImportDictionary = (path: string): Promise<string> =>
  invoke("spell_import_dictionary", { path });

export const spellRemoveDictionary = (id: string): Promise<void> =>
  invoke("spell_remove_dictionary", { id });

/** Corrections for a word the last check flagged, the best one first. */
export const spellSuggest = (word: string): Promise<string[]> =>
  invoke("spell_suggest", { word });

// ----- Templates --------------------------------------------------------

export interface TemplateVariable {
  key: string;
  label: string;
  default: string;
  multiline: boolean;
}

export interface TemplateFile {
  path: string;
  template: boolean;
}

export interface TemplateManifest {
  id: string;
  name: string;
  description: string;
  format: ProjectFormat;
  tags: string[];
  thumbnail: string | null;
  rootFile: string;
  /** Whether to ask which language the document is in. */
  language: boolean;
  variables: TemplateVariable[];
  files: TemplateFile[];
  source: "builtin" | "custom";
}

export const templatesList = (): Promise<TemplateManifest[]> =>
  invoke("templates_list");

export const templateInstantiate = (
  templateId: string,
  destParent: string,
  name: string,
  vars: Record<string, string>,
  language?: string,
): Promise<Project> =>
  invoke("template_instantiate", { templateId, destParent, name, vars, language });

export const templateSave = (
  project: Project,
  name: string,
  description: string,
): Promise<TemplateManifest> =>
  invoke("template_save", { project, name, description });

// ----- Autosave / recovery -------------------------------------------------

export interface Snapshot {
  relPath: string;
  content: string;
  snapshotMtime: number;
  fileMtime: number | null;
}

export const writeSnapshot = (
  projectRoot: string,
  relPath: string,
  content: string,
): Promise<void> => invoke("write_snapshot", { projectRoot, relPath, content });

export const clearSnapshot = (
  projectRoot: string,
  relPath: string,
): Promise<void> => invoke("clear_snapshot", { projectRoot, relPath });

export const listOrphanSnapshots = (projectRoot: string): Promise<Snapshot[]> =>
  invoke("list_orphan_snapshots", { projectRoot });

// ----- Project history -------------------------------------------------------

/** One recorded version of one file. `ts` epoch ms, `size` uncompressed bytes. */
export interface HistoryVersion {
  /** SHA-256 of the uncompressed content (the blob's content address). */
  hash: string;
  ts: number;
  size: number;
}

/**
 * Record the file's current on-disk state into the local version history.
 * Resolves `false` on the normal skips (unchanged content, inside the
 * 5-minute throttle window, untracked extension, oversize) — callers on the
 * save path fire-and-forget this; it must never block or fail a save.
 */
export const historyRecord = (
  projectRoot: string,
  relPath: string,
  forced = false,
): Promise<boolean> => invoke("history_record", { projectRoot, relPath, forced });

/** One recorded version anywhere in the project (a HistoryVersion + its file). */
export interface ProjectHistoryVersion extends HistoryVersion {
  relPath: string;
}

export interface ProjectHistory {
  /** Every tracked file's versions, newest first across the whole project. */
  versions: ProjectHistoryVersion[];
  /** Folder with the versions of an earlier history that could not be read. */
  setAside: string | null;
}

export const historyListProject = (projectRoot: string): Promise<ProjectHistory> =>
  invoke("history_list_project", { projectRoot });

/** Decompress one recorded version. The hash must belong to this file's history. */
export const historyReadVersion = (
  projectRoot: string,
  relPath: string,
  hash: string,
): Promise<string> => invoke("history_read_version", { projectRoot, relPath, hash });

/**
 * Overwrite the working file with a recorded version. Rust force-records the
 * current on-disk state first, so the overwritten state is always one entry
 * up in the same list. Returns the restored content for the buffer refresh.
 */
export const historyRestore = (
  projectRoot: string,
  relPath: string,
  hash: string,
): Promise<string> => invoke("history_restore", { projectRoot, relPath, hash });

/** Delete one project's entire version history (blobs + index). */
export const historyClear = (projectRoot: string): Promise<void> =>
  invoke("history_clear", { projectRoot });

// ----- Find and replace in the project -----------------------------------------

export interface SearchQuery {
  text: string;
  regex: boolean;
  matchCase: boolean;
  wholeWord: boolean;
  /** Names, parts of paths or patterns such as `*.tex`, separated by commas. */
  files: string;
  /** What a match of a regular expression becomes, when that is wanted. */
  replacement: string | null;
}

/** Offsets are those of the editor: into the text with "\n" line endings. */
export interface SearchMatch {
  from: number;
  to: number;
  line: number;
  before: string;
  /** The match, cut when it is very long. */
  found: string;
  after: string;
  /** Set when the query has a replacement. */
  replacement?: string;
}

export interface SearchedFile {
  relPath: string;
  /** SHA-256 of the text the matches were found in. */
  hash: string;
  matches: SearchMatch[];
}

export interface SearchSummary {
  moreMatches: boolean;
  moreFiles: boolean;
  /** Text files that are too large or not UTF-8. */
  unread: string[];
}

/** Payload of the `project-search` event. `done` is null until the last one. */
export interface SearchEvent {
  searchId: string;
  files: SearchedFile[];
  done: SearchSummary | null;
}

/**
 * Search every file of a project, and stop the search that is running. Results
 * arrive as `project-search` events. `openFiles` is the text of the tabs that
 * differ from their file.
 */
export const searchProject = (
  searchId: string,
  projectRoot: string,
  query: SearchQuery,
  openFiles: { relPath: string; text: string }[],
): Promise<void> => invoke("search_project", { searchId, projectRoot, query, openFiles });

export const searchStop = (searchId: string): Promise<void> =>
  invoke("search_stop", { searchId });

export interface FileEdits {
  relPath: string;
  /** The `hash` of the search result. A file with another text is not changed. */
  hash: string;
  edits: { from: number; to: number; text: string }[];
}

export interface ReplaceResult {
  /** `hash` is that of the new text. */
  changed: { relPath: string; hash: string }[];
  failed: { relPath: string; reason: string }[];
}

/**
 * Change files that are not open in a tab. The version history gets the text of
 * every one of them first; when it cannot, no file is changed.
 */
export const replaceInProject = (
  projectRoot: string,
  files: FileEdits[],
): Promise<ReplaceResult> => invoke("replace_in_project", { projectRoot, files });
