import { vi } from "vitest";

import type { Project } from "~/adapters/types";
import { SyncEngine, type SyncEngineOptions } from "~/integrations/cloud/core/engine";
import { clearSyncStatus, getSyncStatus } from "~/integrations/cloud/core/sync-status";
import type { SyncStatus } from "~/integrations/types";
import { createWebdavProvider } from "~/integrations/cloud/webdav";

import { memoryDav } from "./memory-dav";
import { memoryFs } from "./memory-fs";

/**
 * A project synced through the real WebDAV provider and the real engine, with
 * only the disk and the server replaced by in-memory fakes. The test file mocks
 * `@tauri-apps/plugin-fs` and `~/integrations/cloud/webdav/ipc` with them.
 */

export const PROJECT_ROOT = "/projects/thesis";
export const REMOTE_ROOT = "Typeward/thesis";
const PROJECT_ID = "thesis";
const ACCOUNT = {
  accountId: "me@dav.example.com",
  baseUrl: "https://dav.example.com/files/me/",
  username: "me",
  allowPrivateHost: false,
};

const provider = () => createWebdavProvider(ACCOUNT);

/** The same project the way the app sees it: open in the editor, and bound to
 * an account that is listed in the settings. */
export const boundProject: Project = {
  rootPath: PROJECT_ROOT,
  rootFile: "main.tex",
  format: "latex",
  name: "Thesis",
  integrations: {
    cloudOrigin: { provider: "webdav", accountId: ACCOUNT.accountId, remotePath: REMOTE_ROOT },
  },
};
export const boundAccount = { provider: "webdav" as const, ...ACCOUNT };

const engines: SyncEngine[] = [];

export function resetSync(): void {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  memoryFs.reset();
  memoryDav.reset();
  memoryFs.put(`${PROJECT_ROOT}/.typeward/project.json`, "{}");
}

export async function teardownSync(): Promise<void> {
  for (const engine of engines.splice(0)) await engine.stop();
  clearSyncStatus(provider().id, PROJECT_ID);
  vi.useRealTimers();
}

export function createEngine(overrides: Partial<SyncEngineOptions> = {}): SyncEngine {
  const cloud = provider();
  const engine = new SyncEngine(cloud, {
    providerId: cloud.id,
    projectId: PROJECT_ID,
    rootId: REMOTE_ROOT,
    projectsRoot: "/projects",
    cacheRoot: PROJECT_ROOT,
    // Far out of reach, so a test decides when each pull happens.
    pollIntervalMs: 100_000_000,
    ...overrides,
  });
  engines.push(engine);
  return engine;
}

/** Start an engine and wait for its first pull, startup scan and pushes. */
export async function startEngine(overrides: Partial<SyncEngineOptions> = {}): Promise<SyncEngine> {
  const engine = createEngine(overrides);
  await engine.start();
  await settle(engine);
  return engine;
}

/** Stop the engine and forget the in-memory status, like closing the project. */
export async function closeProject(engine: SyncEngine): Promise<void> {
  await engine.stop();
  clearSyncStatus(provider().id, PROJECT_ID);
}

/** Let queued passes run, including pushes due within `ms` of now. */
export async function settle(engine: SyncEngine, ms = 2_000): Promise<void> {
  await flush(engine);
  await vi.advanceTimersByTimeAsync(ms);
  await flush(engine);
  await vi.advanceTimersByTimeAsync(ms);
  await flush(engine);
}

/** Wait until no pass is running or queued. Hashing finishes on another thread,
 * so this waits for the engine's own queue instead of a fixed time. */
async function flush(engine: SyncEngine): Promise<void> {
  const queue = engine as unknown as { chain: Promise<unknown> };
  let seen: Promise<unknown>;
  do {
    seen = queue.chain;
    await seen;
    await new Promise((resolve) => setImmediate(resolve));
  } while (seen !== queue.chain);
}

/** Captured before any test installs fake timers. */
const realSetTimeout = globalThis.setTimeout;

/** For tests without an engine at hand: let fake time pass until `done`. */
export async function until(done: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (done()) return;
    await vi.advanceTimersByTimeAsync(10_000);
    await new Promise((resolve) => realSetTimeout(resolve, 1));
  }
  throw new Error(`timed out waiting until ${what}`);
}

export function status(): SyncStatus {
  return getSyncStatus(provider().id, PROJECT_ID);
}

export const local = {
  put: (rel: string, content: string | Uint8Array, mtimeMs?: number) =>
    memoryFs.put(`${PROJECT_ROOT}/${rel}`, content, mtimeMs),
  delete: (rel: string) => memoryFs.delete(`${PROJECT_ROOT}/${rel}`),
  text: (rel: string) => memoryFs.text(`${PROJECT_ROOT}/${rel}`),
  bytes: (rel: string) => memoryFs.bytes(`${PROJECT_ROOT}/${rel}`),
  list: () => memoryFs.list(PROJECT_ROOT),
  /** The `.conflict-*` copies of the project, relative to its root. */
  copies: () => memoryFs.list(PROJECT_ROOT).filter((p) => p.includes(".conflict-")),
};

export const remote = {
  put: (rel: string, content: string | Uint8Array, modifiedMs?: number) =>
    memoryDav.put(`${REMOTE_ROOT}/${rel}`, content, modifiedMs),
  delete: (rel: string) => memoryDav.delete(`${REMOTE_ROOT}/${rel}`),
  text: (rel: string) => memoryDav.text(`${REMOTE_ROOT}/${rel}`),
  bytes: (rel: string) => memoryDav.bytes(`${REMOTE_ROOT}/${rel}`),
  list: () => memoryDav.list().map((p) => p.slice(REMOTE_ROOT.length + 1)),
  requests: (method: string) =>
    memoryDav.requests(method).map((p) => p.slice(REMOTE_ROOT.length + 1)),
};

/** A modification time later than anything the in-memory server hands out. */
export const NEWER = Date.UTC(2030, 0, 1);
/** A modification time earlier than any local file in these tests. */
export const OLDER = 1_000;
