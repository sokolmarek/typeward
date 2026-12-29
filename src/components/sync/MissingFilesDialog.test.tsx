import { render } from "@solidjs/testing-library";
import { afterEach, beforeAll, beforeEach, it, vi } from "vitest";

vi.mock("@tauri-apps/plugin-fs", async () => (await import("~/test/memory-fs")).pluginFsMock);
vi.mock("~/integrations/cloud/webdav/ipc", async () => (await import("~/test/memory-dav")).davIpcMock);
vi.mock("~/ipc", async () =>
  (await import("~/test/ipc-mock")).ipcMock({ saveSettings: async () => {} }),
);

import { setSyncDialog, syncDialog } from "~/integrations/cloud/core";
import { initCloudSync, runningEngine } from "~/integrations/cloud/init";
import { setProject } from "~/stores/editor-store";
import {
  integrationsSettings,
  setIntegrationsSettings,
  setProjectsRoot,
} from "~/stores/settings-store";
import { memoryDav } from "~/test/memory-dav";
import {
  boundAccount,
  boundProject,
  local,
  remote,
  resetSync,
  status,
  teardownSync,
  until,
} from "~/test/sync-harness";

import { SyncDialogs } from "./SyncDialogs";

const files = Array.from({ length: 12 }, (_, i) => `runs/${i}.csv`);

beforeAll(() => {
  setProjectsRoot("/projects");
  setIntegrationsSettings({ ...integrationsSettings(), cloud: { accounts: [boundAccount] } });
  initCloudSync();
});

beforeEach(resetSync);

afterEach(async () => {
  setSyncDialog(null);
  setProject(null);
  await until(() => runningEngine() === null, "the engine stopped");
  await teardownSync();
});

it.each([
  ["Delete on the server", 1, 0],
  ["Get them back", 13, 12],
])("closes on '%s' while the sync goes on", async (answer, onServer, here) => {
  for (const rel of ["main.tex", ...files]) remote.put(rel, rel);
  setProject(boundProject);
  await until(() => files.every((rel) => local.bytes(rel) !== null), "the project was pulled");
  await until(() => status().phase === "idle", "the first sync ended");
  for (const rel of files) local.delete(rel);
  runningEngine()!.noteDiskChanges(["runs"]);
  await until(() => status().heldDeletions.length === 12, "the question came up");

  let answerServer = () => {};
  const slow = new Promise<void>((resolve) => (answerServer = resolve));
  memoryDav.before = () => slow;
  render(() => <SyncDialogs />);
  setSyncDialog("missing-files");
  [...document.querySelectorAll("button")].find((b) => b.textContent === answer)!.click();
  await until(() => status().heldDeletions.length === 0, "the answer was taken");
  await until(() => syncDialog() === null, "the dialog closed");

  answerServer();
  await until(() => remote.list().length === onServer, "the server has the answer");
  await until(() => files.filter((rel) => local.bytes(rel) !== null).length === here, "so has the disk");
});
