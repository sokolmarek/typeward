import { describe, expect, it } from "vitest";
import {
  DOWNLOADS,
  FILES,
  icuSubset,
  missingFiles,
  standInFonts,
  tarEntries,
  tarEntry,
  verifyDownload,
} from "./fetch-texlive.lib.mjs";

function entry(name, body, prefix = "") {
  const bytes = tarEntry(name, Buffer.from(body));
  bytes.write(prefix, 345);
  return bytes;
}

describe("fetch-texlive", () => {
  it("pins a digest and a size for every download and every shipped file", () => {
    for (const { sha256, size } of Object.values(DOWNLOADS)) {
      expect(sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(size).toBeGreaterThan(0);
    }
    for (const digest of Object.values(FILES)) expect(digest).toMatch(/^[0-9a-f]{64}$/);
    for (const engine of ["pdflatex", "bibtexu", "makeindex", "biber"]) {
      expect(FILES).toHaveProperty([`${engine}/emscripten/${engine}.js`]);
      expect(FILES).toHaveProperty([`${engine}/emscripten/${engine}.wasm`]);
    }
    expect(FILES).toHaveProperty(["LICENSE.TL"]);
  });

  it("refuses a download that is not the pinned file", () => {
    expect(() => verifyDownload("texmf.tar.gz", Buffer.from("<html>"))).toThrow(/not the file pinned/);
    const sameSize = Buffer.alloc(DOWNLOADS["makeindex-emscripten.tar.gz"].size);
    expect(() => verifyDownload("makeindex-emscripten.tar.gz", sameSize)).toThrow(/not the file/);
  });

  it("reports every file that is not there", () => {
    expect(missingFiles("no/such/folder")).toEqual(Object.keys(FILES));
  });

  it("reads tar entries and leaves out one that the end of the data cuts off", () => {
    const tar = Buffer.concat([
      entry("a.bst", "one"),
      entry("b.bst", "x".repeat(513), "texmf/bibtex"),
      entry("cut.bst", "y".repeat(2000)).subarray(0, 1024),
    ]);
    const found = [...tarEntries(tar)];
    expect(found.map((e) => [e.name, e.body.length])).toEqual([
      ["a.bst", 3],
      ["texmf/bibtex/b.bst", 513],
    ]);
    expect(found[1].blocks.length).toBe(512 * 3);
  });

  it("cuts ICU data down to the named tables", () => {
    const header = Buffer.alloc(32);
    header.writeUInt16LE(32, 0);
    const contents = Buffer.alloc(64);
    contents.writeUInt32LE(3, 0);
    ["i/a.res\0", "i/b.res\0", "i/c.res\0"].forEach((name, i) => {
      contents.writeUInt32LE(28 + i * 8, 4 + i * 8);
      contents.writeUInt32LE(64 + i * 16, 8 + i * 8);
      contents.write(name, 28 + i * 8, "latin1");
    });
    const bodies = ["a", "b", "c"].map((x) => Buffer.from(x.repeat(16)));
    const cut = icuSubset(Buffer.concat([header, contents, ...bodies]), ["a.res", "c.res"]);
    expect(cut.readUInt32LE(32)).toBe(2);
    const item = (i) => {
      const nameAt = 32 + cut.readUInt32LE(36 + i * 8);
      const bodyAt = 32 + cut.readUInt32LE(40 + i * 8);
      return [cut.toString("latin1", nameAt, nameAt + 7), cut.toString("latin1", bodyAt, bodyAt + 16)];
    };
    expect(item(0)).toEqual(["i/a.res", "a".repeat(16)]);
    expect(item(1)).toEqual(["i/c.res", "c".repeat(16)]);
    expect(() => icuSubset(Buffer.concat([header, contents, ...bodies]), ["d.res"])).toThrow();
  });

  it("writes a header whose checksum adds up", () => {
    const header = tarEntry("texmf/a.tfm", Buffer.from("metrics")).subarray(0, 512);
    const stored = parseInt(header.toString("latin1", 148, 154), 8);
    header.fill(" ", 148, 156);
    expect(header.reduce((sum, byte) => sum + byte, 0)).toBe(stored);
  });

  it("stands in for a missing size with the nearest smaller design", () => {
    const fonts = new Map(standInFonts());
    expect(fonts.get("ecrm1095")).toBe("ec-lmr10");
    expect(fonts.get("ecrm1440")).toBe("ec-lmr12");
    expect(fonts.get("ecrm3583")).toBe("ec-lmr17");
    expect(fonts.get("ecti0500")).toBe("ec-lmri7");
    expect(fonts.get("tcrm1000")).toBe("ts1-lmr10");
    expect(fonts.get("ectt0800")).toBe("ec-lmtt8");
  });
});
