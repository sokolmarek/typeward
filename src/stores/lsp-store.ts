import { createSignal } from "solid-js";
import { t } from "~/i18n";
import { isTauriMobile } from "~/lib/platform";
import * as lspIpc from "~/lib/lsp/client";
import type { LspSession } from "~/lib/lsp/cm6";
import { pathToFileUri } from "~/lib/lsp/protocol";
import type { Project } from "~/adapters/types";
import type { LspLanguage } from "~/adapters/languages";
import { describeIpcError } from "~/lib/errors";
import { inBackground } from "~/lib/in-background";
import { notifyError } from "~/lib/toast";

export type { LspLanguage };

interface SessionEntry {
  language: LspLanguage;
  projectRoot: string;
  session: LspSession;
}

const [sessions, setSessions] = createSignal<SessionEntry[]>([]);

export const SERVER_NAMES: Record<LspLanguage, string> = {
  latex: "texlab",
  typst: "tinymist",
};

/** Set while a server that should run does not. */
type Trouble = "restarting" | "stopped";
const [trouble, setTrouble] = createSignal<ReadonlyMap<LspLanguage, Trouble>>(new Map());
export const serverTrouble = (language: LspLanguage): Trouble | undefined =>
  trouble().get(language);

const noteTrouble = (language: LspLanguage, state: Trouble | undefined): void => {
  if (trouble().get(language) === state) return;
  setTrouble((prev) => {
    const next = new Map(prev);
    if (state) next.set(language, state);
    else next.delete(language);
    return next;
  });
};

/** What the open project started, so that it can be started again. */
interface Launch {
  project: Project;
  isCurrent: () => boolean;
}
const launches = new Map<LspLanguage, Launch>();
/** When each server stopped on its own lately. */
const crashes = new Map<LspLanguage, number[]>();
const restartTimers = new Map<LspLanguage, ReturnType<typeof setTimeout>>();

const CRASH_WINDOW_MS = 5 * 60_000;
/** One wait per restart. A crash after the last of them ends it. */
const RESTART_DELAYS_MS = [1_000, 5_000, 20_000];

// Concurrent startSession calls for the same language both pass the
// `findSession` check before either registers — track in-flight starts so
// the second caller awaits the first instead of spawning a second server.
// Keyed by language + project root: a pending start from a switched-away
// project self-cancels via its stale isCurrent and resolves null, so handing
// it to the new project's start would leave that project without LSP.
// Cleared on stopAllSessions so a same-key reopen (A -> B -> A) issues a
// fresh start instead of adopting the abandoned one.
const inFlight = new Map<string, Promise<LspSession | null>>();

const startKey = (language: LspLanguage, rootPath: string): string =>
  `${language}::${rootPath}`;

function findSession(language: LspLanguage): LspSession | null {
  return sessions().find((s) => s.language === language)?.session ?? null;
}

/**
 * The active session's server-advertised capabilities (initialize result),
 * or null when no session is up or the server sent none. The gate for every
 * capability-dependent feature: incremental didChange, rename, references...
 */
function serverCapabilities(language: LspLanguage): Record<string, unknown> | null {
  return findSession(language)?.serverCapabilities ?? null;
}

/**
 * Start an LSP session for `language` rooted at `project.rootPath`. Returns
 * null silently if the server binary isn't installed — callers should treat
 * this as "LSP not available for this file" rather than an error.
 */
async function startSession(
  language: LspLanguage,
  project: Project,
  isCurrent: () => boolean = () => true,
): Promise<LspSession | null> {
  // A tablet has no language servers and may not start programs.
  if (isTauriMobile()) return null;
  if (isCurrent()) launches.set(language, { project, isCurrent });
  // Avoid duplicate sessions per language.
  const existing = findSession(language);
  if (existing) return existing;
  const key = startKey(language, project.rootPath);
  const pending = inFlight.get(key);
  if (pending) {
    const adopted = await pending;
    if (adopted) return adopted;
    if (!isCurrent()) return null;
    // The adopted start belonged to a since-abandoned open of the same
    // project (A -> B -> A without teardown getting there first) and
    // self-cancelled to null. This caller is still current, so fall through
    // to a fresh start instead of surfacing the stale null — but re-check
    // both registries first: another caller may have registered or reissued
    // while we awaited.
    const registered = findSession(language);
    if (registered) return registered;
    const reissued = inFlight.get(key);
    if (reissued) return reissued;
  }
  const p = doStartSession(language, project, isCurrent).finally(() => {
    // Identity-guarded: after teardown clears the map and a reopen issues a
    // fresh start under the same key, the stale start's cleanup must not
    // evict the fresh pending entry.
    if (inFlight.get(key) === p) inFlight.delete(key);
  });
  inFlight.set(key, p);
  return p;
}

async function doStartSession(
  language: LspLanguage,
  project: Project,
  isCurrent: () => boolean,
): Promise<LspSession | null> {

  let transport: lspIpc.LanguageServerClient;
  try {
    transport = await lspIpc.startLsp({
      languageId: language,
      projectRoot: project.rootPath,
    });
  } catch (e) {
    // Most common case: the LSP binary (texlab / tinymist) isn't installed.
    // Swallow it: the editor still works, just without LSP features. Only a
    // server that ran before, or that the user asked for, is missed.
    console.warn(`LSP unavailable for ${language}:`, e);
    if (isCurrent() && serverTrouble(language)) {
      noteTrouble(language, "stopped");
      notifyError(
        t("{server} did not start", { server: SERVER_NAMES[language] }),
        describeIpcError(e),
      );
    }
    return null;
  }
  if (!isCurrent()) {
    await transport.stop().catch(() => {
      /* stale startup; server may already be gone */
    });
    return null;
  }

  const client = lspIpc.wrap(transport);
  try {
    // On demand: this store is part of the boot bundle, and the module brings
    // all of CodeMirror with it.
    const { initSession } = await import("~/lib/lsp/cm6");
    const session = await initSession(client, pathToFileUri(project.rootPath));
    if (!isCurrent()) {
      await session.stop().catch(() => {
        /* stale startup; server may already be gone */
      });
      return null;
    }
    setSessions((prev) => [
      ...prev,
      { language, projectRoot: project.rootPath, session },
    ]);
    noteTrouble(language, undefined);
    transport.onClose(() => {
      // A session that was stopped on purpose has left the list already.
      if (!sessions().some((e) => e.session === session)) return;
      setSessions((prev) => prev.filter((e) => e.session !== session));
      void transport.stop().catch(() => {
        /* the process is gone; this only detaches the listeners */
      });
      restartAfterCrash(language);
    });
    return session;
  } catch (e) {
    console.warn(`LSP initialize failed for ${language}:`, e);
    await client.stop().catch(() => {
      /* the process may be gone already */
    });
    if (isCurrent()) restartAfterCrash(language);
    return null;
  }
}

function restartAfterCrash(language: LspLanguage): void {
  const launch = launches.get(language);
  if (!launch?.isCurrent()) return;
  const now = Date.now();
  const recent = (crashes.get(language) ?? []).filter((t) => now - t < CRASH_WINDOW_MS);
  const delay = RESTART_DELAYS_MS[recent.length];
  crashes.set(language, [...recent, now]);
  if (delay === undefined) {
    noteTrouble(language, "stopped");
    notifyError(
      t("{server} keeps stopping", { server: SERVER_NAMES[language] }),
      t("Its completion and checks are off for now. Editing and compiling work as before."),
      { label: t("Restart"), run: () => inBackground(restartServer(language)) },
    );
    return;
  }
  noteTrouble(language, "restarting");
  restartTimers.set(
    language,
    setTimeout(() => inBackground(startSession(language, launch.project, launch.isCurrent)), delay),
  );
}

/** Whether the open project has a server to restart, running or not. */
function canRestartServer(language: LspLanguage): boolean {
  return launches.has(language);
}

/** Stop the server if it runs, and start it again. */
async function restartServer(language: LspLanguage): Promise<void> {
  const launch = launches.get(language);
  if (!launch) return;
  clearTimeout(restartTimers.get(language));
  crashes.delete(language);
  noteTrouble(language, "restarting");
  const running = findSession(language);
  setSessions((prev) => prev.filter((e) => e.language !== language));
  await running?.stop().catch(() => {
    /* server already gone */
  });
  await startSession(language, launch.project, launch.isCurrent);
}

/**
 * Stop every running session, when the project is closed or replaced. Errors
 * are swallowed (the server might already be dead).
 */
async function stopAllSessions(): Promise<void> {
  // Pending starts belong to the project being closed — drop them (before the
  // empty-sessions early return: a start can be in flight with nothing
  // registered yet) so a same-key reopen issues a fresh start instead of
  // adopting a promise that self-cancels to null via its stale isCurrent.
  inFlight.clear();
  for (const timer of restartTimers.values()) clearTimeout(timer);
  restartTimers.clear();
  launches.clear();
  crashes.clear();
  if (trouble().size > 0) setTrouble(new Map());
  const current = sessions();
  // No-op when already empty: setSessions([]) writes a fresh array reference
  // each time, and would wake everything that reads sessions() for nothing.
  if (current.length === 0) return;
  setSessions([]);
  await Promise.all(
    current.map((s) =>
      s.session.stop().catch(() => {
        /* server already gone; ignore */
      }),
    ),
  );
}

export {
  canRestartServer,
  findSession,
  restartServer,
  serverCapabilities,
  sessions,
  startSession,
  stopAllSessions,
};
