import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const { bundle } = JSON.parse(readFileSync("src-tauri/tauri.conf.json", "utf8"));

/** What only a downloaded installer shows. The builds and their tests pass without it. */
describe("the installers", () => {
  it("have a signature that lets macOS offer Open Anyway on Apple silicon", () => {
    expect(bundle.macOS.signingIdentity).toBe("-");
  });

  it("ask Linux for OpenSSL 3, which git2 links to", () => {
    expect(bundle.linux.rpm.depends).toEqual(["libssl.so.3()(64bit)", "libcrypto.so.3()(64bit)"]);
    expect(bundle.linux.deb.depends).toContain("libssl3t64 | libssl3");
  });
});
