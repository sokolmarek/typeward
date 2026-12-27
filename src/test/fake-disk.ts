import type { IpcOverrides } from "./ipc-mock";

// The project most tests use. Files of any other project keep their full path,
// so a write into the wrong project shows up instead of looking right.
const HOME = "/A";
const at = (root: string, rel: string): string => (root === HOME ? rel : `${root}/${rel}`);

/**
 * An in-memory project folder behind the `~/ipc` file commands, so a test can
 * assert what ended up on disk instead of which wrapper was called.
 *
 * ```ts
 * vi.mock("~/ipc", async () => {
 *   const { ipcMock } = await import("~/test/ipc-mock");
 *   const { fakeDisk } = await import("~/test/fake-disk");
 *   return ipcMock(fakeDisk.ipc);
 * });
 * ```
 */
class FakeDisk {
  readonly files = new Map<string, string>();
  readonly snapshots = new Map<string, string>();
  /** Files in an older encoding, which cannot be read as text. */
  readonly notUtf8 = new Map<string, string>();
  /** Files another program holds open: writing them fails. */
  readonly locked = new Set<string>();
  /** Set to make every snapshot write fail. */
  snapshotsFail = false;
  /** Runs before each write lands, for tests that need a slow disk. */
  beforeWrite: (relPath: string, content: string) => Promise<void> | void = () => {};

  reset(files: Record<string, string> = {}): void {
    this.files.clear();
    this.snapshots.clear();
    this.notUtf8.clear();
    this.locked.clear();
    this.snapshotsFail = false;
    this.beforeWrite = () => {};
    for (const [rel, text] of Object.entries(files)) this.files.set(rel, text);
  }

  readonly ipc: IpcOverrides = {
    readProjectTextFile: async (root, rel) => {
      if (this.notUtf8.has(at(root, rel))) throw "This file is not saved as UTF-8 text";
      const text = this.files.get(at(root, rel));
      // The Rust command's real shape; the text before the code is localized.
      if (text === undefined) throw "io error: file not found (os error 2)";
      return text;
    },
    writeProjectTextFile: async (root, rel, content) => {
      await this.beforeWrite(rel, content);
      if (this.locked.has(rel)) throw "io error: file is in use (os error 32)";
      this.notUtf8.delete(at(root, rel));
      this.files.set(at(root, rel), content);
    },
    duplicateProjectFile: async (_root, rel) => {
      const copy = rel.replace(/(\.\w+)$/, " copy$1");
      if (this.locked.has(copy)) throw "io error: access denied (os error 5)";
      for (const files of [this.files, this.notUtf8]) {
        if (files.has(rel)) files.set(copy, files.get(rel)!);
      }
      return copy;
    },
    writeSnapshot: async (root, rel, content) => {
      if (this.snapshotsFail) throw "io error: disk full (os error 112)";
      this.snapshots.set(at(root, rel), content);
    },
    clearSnapshot: async (root, rel) => {
      this.snapshots.delete(at(root, rel));
    },
    listOrphanSnapshots: async () =>
      [...this.snapshots]
        .filter(([rel]) => !this.files.has(rel))
        .map(([relPath, content]) => ({
          relPath,
          content,
          snapshotMtime: 1,
          fileMtime: null,
        })),
    deleteProjectPath: async (_root, rel) => {
      for (const path of [...this.files.keys()]) {
        if (path === rel || path.startsWith(`${rel}/`)) this.files.delete(path);
      }
    },
    historyRecord: async () => true,
  };
}

export const fakeDisk = new FakeDisk();
