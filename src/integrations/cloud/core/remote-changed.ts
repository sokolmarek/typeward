/**
 * A write was refused because the server's copy is not the one we last synced.
 * Nothing was written; the engine compares both versions and tries again.
 */
export class RemoteChangedError extends Error {
  constructor(relPath: string) {
    super(`"${relPath}" changed on the server since it was last synced.`);
    this.name = "RemoteChangedError";
  }
}
