import { spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { platformKeysFor } from "../build-latest-json.mjs";
import { feedTroubles, readPublicKey } from "./feed.mjs";
import { describeShot, readTitle } from "./png.mjs";
import { lostSettings, merge } from "./seed.mjs";

const TAG = "v9.8.7";
const PACKAGES = [
  "Typeward-9.8.7-1.aarch64.rpm",
  "Typeward-9.8.7-1.x86_64.rpm",
  "Typeward_9.8.7_aarch64.AppImage",
  "Typeward_9.8.7_amd64.AppImage",
  "Typeward_9.8.7_amd64.deb",
  "Typeward_9.8.7_arm64.deb",
  "Typeward_9.8.7_arm64-setup.exe",
  "Typeward_9.8.7_x64-setup.exe",
  "Typeward_aarch64-apple-darwin.app.tar.gz",
  "Typeward_x86_64-apple-darwin.app.tar.gz",
];
const NOTES = "What is new\n\n- Everything.\n";

const base64 = (...parts) => Buffer.concat(parts.map((p) => Buffer.from(p))).toString("base64");

/** A key pair in the format of minisign, as `tauri signer generate` makes it. */
function newKey() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const id = createHash("sha256").update(publicKey.export({ format: "der", type: "spki" })).digest().subarray(0, 8);
  const raw = publicKey.export({ format: "der", type: "spki" }).subarray(12);
  return {
    encoded: base64(`untrusted comment: test\n${base64("Ed", id, raw)}\n`),
    sign(bytes, name, version = "9.8.7") {
      const signature = sign(null, createHash("blake2b512").update(bytes).digest(), privateKey);
      const comment = `timestamp:1\tfile:${name}\tversion:${version}`;
      const both = sign(null, Buffer.concat([signature, Buffer.from(comment)]), privateKey);
      return base64(`untrusted comment: test\n${base64("ED", id, signature)}\ntrusted comment: ${comment}\n${base64(both)}\n`);
    },
  };
}
const key = newKey();

/** A complete release, with a way to break it before the checksums are made or after. */
function troublesOf({ breakFeed, breakFiles, ...rest } = {}) {
  const files = new Map(PACKAGES.map((name) => [name, Buffer.from(`the bytes of ${name}`)]));
  const feed = { version: "9.8.7", notes: NOTES, pub_date: "2026-12-29T00:00:00Z", platforms: {} };
  for (const name of PACKAGES) {
    const signed = name.endsWith(".app.tar.gz") ? "Typeward.app.tar.gz" : name;
    for (const platform of platformKeysFor(name)) {
      feed.platforms[platform] = {
        signature: key.sign(files.get(name), signed),
        url: `https://github.com/sokolmarek/typeward/releases/download/${TAG}/${name}`,
      };
    }
  }
  breakFeed?.(feed, files);
  files.set("latest.json", Buffer.from(JSON.stringify(feed)));
  const sum = (bytes) => createHash("sha256").update(bytes).digest("hex");
  files.set("SHA256SUMS", Buffer.from([...files].map(([name, bytes]) => `${sum(bytes)}  ${name}\n`).join("")));
  breakFiles?.(files);
  return feedTroubles({ files, tag: TAG, publicKey: readPublicKey(key.encoded), notes: NOTES, body: `${NOTES}\n### Verify`, ...rest })
    .filter((rule) => rule.trouble)
    .map((rule) => `${rule.name}: ${rule.trouble}`)
    .join("\n");
}

describe("the check of the update feed", () => {
  const EXE = "windows-x86_64-nsis";

  it("finds nothing wrong with a complete release", () => {
    expect(troublesOf()).toBe("");
  });

  it.each([
    ["a missing platform", (f) => delete f.platforms["linux-x86_64-rpm"], "linux-x86_64-rpm is missing"],
    ["an unexpected platform", (f) => (f.platforms["linux-x86_64"] = f.platforms["linux-x86_64-deb"]), "linux-x86_64 is not expected"],
    ["the version of another release", (f) => (f.version = "9.8.6"), "9.8.6 instead of v9.8.7"],
    ["an address of another release", (f) => (f.platforms[EXE].url = f.platforms[EXE].url.replace(TAG, "v9.8.6")), `${EXE}: https`],
    ["a file that is not there", (f) => (f.platforms[EXE].url += ".zip"), "there is no Typeward_9.8.7_x64-setup.exe.zip"],
    ["the package of another processor", (f) => (f.platforms[EXE] = f.platforms["windows-aarch64-nsis"]), `${EXE} gets Typeward_9.8.7_arm64-setup.exe`],
    ["a signature by another key", (f, files) => (f.platforms[EXE].signature = newKey().sign(files.get(PACKAGES[7]), PACKAGES[7])), "it was made with another key"],
    ["the signature of another file", (f) => (f.platforms[EXE].signature = f.platforms["linux-x86_64-deb"].signature), "it does not fit the file"],
    ["the signature of another version", (f, files) => (f.platforms[EXE].signature = key.sign(files.get(PACKAGES[7]), PACKAGES[7], "9.8.6")), "it was made for version 9.8.6"],
    ["no signature", (f) => (f.platforms[EXE].signature = ""), "it is not a minisign signature"],
    ["empty notes", (f) => (f.notes = " \n"), "the feed has no notes"],
    ["notes that a tool wrote", (f) => (f.notes = "## 9.8.7\n- fix"), "the feed has another text"],
  ])("finds %s", (_, breakFeed, expected) => {
    expect(troublesOf({ breakFeed })).toContain(expected);
  });

  it("finds a file that changed after it was signed", () => {
    const found = troublesOf({ breakFiles: (files) => files.set(PACKAGES[4], Buffer.from("something else")) });
    expect(found).toContain("linux-x86_64-deb: it does not fit the file");
    expect(found).toContain("Typeward_9.8.7_amd64.deb has another sum");
  });

  it("finds a file without a checksum and a checksum without a file", () => {
    expect(troublesOf({ breakFiles: (files) => files.set("Extra.dmg", Buffer.from("x")) })).toContain("Extra.dmg has no line");
    expect(troublesOf({ breakFiles: (files) => files.delete(PACKAGES[0]) })).toContain(`${PACKAGES[0]} is not in the release`);
  });

  it("wants notes that somebody wrote, on the release page as well", () => {
    expect(troublesOf({ notes: "" })).toContain("there is no text in .github/release-notes/v9.8.7.md");
    expect(troublesOf({ body: "## Changelog" })).toContain("the release page starts with the same notes: it does not");
  });
});

describe("the step that sorts the installers", () => {
  const lines = readFileSync(".github/workflows/check-installers.yml", "utf8").split(/\r?\n/);
  const step = lines.slice(lines.findIndex((line) => line.endsWith("- name: Sort them by platform")));
  const from = step.findIndex((line) => line.endsWith("run: |")) + 1;
  const to = step.findIndex((line, i) => i > from && line.trim() && !line.startsWith("          "));
  const script = step.slice(from, to).join("\n");
  // The one that PowerShell finds first is the one of WSL.
  const bash = process.platform === "win32" ? "C:/Program Files/Git/bin/bash.exe" : "bash";

  /** Runs the step on a folder with these files, as the runner does. */
  function sorted(names, tag) {
    const dir = mkdtempSync(join(tmpdir(), "sort-"));
    try {
      for (const age of ["new", "old"]) {
        mkdirSync(join(dir, age));
        for (const name of names) writeFileSync(join(dir, age, name), name);
      }
      const { status, stdout, stderr } = spawnSync(bash, ["--noprofile", "--norc", "-eo", "pipefail", "-c", script], {
        cwd: dir,
        encoding: "utf8",
        env: { ...process.env, TAG: tag, GITHUB_OUTPUT: "output" },
      });
      const output = existsSync(join(dir, "output")) ? readFileSync(join(dir, "output"), "utf8") : "";
      return { status, said: stdout + stderr, output, deb: existsSync(join(dir, "sorted/linux-x64/new", PACKAGES[4])) };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it("hands on the files of the tag, and those of a build without one", () => {
    expect(sorted(PACKAGES, TAG)).toMatchObject({ status: 0, output: "version=9.8.7\n", deb: true });
    expect(sorted(PACKAGES, "")).toMatchObject({ status: 0, output: "version=9.8.7\n", deb: true });
  });

  it("stops when the files are not of the version of the tag", () => {
    const { status, said, output } = sorted(PACKAGES, "v9.8.8");
    expect(said).toContain("::error::The release v9.8.8 has the files of version 9.8.7.");
    expect({ status, output }).toEqual({ status: 1, output: "" });
  });

  it.each(["Typeward-9.8.6-1.x86_64.rpm", "Typeward_9.8.6_arm64.deb"])("stops when one file is of another version: %s", (name) => {
    const { status, said } = sorted([...PACKAGES, name], TAG);
    expect(said).toContain("should have one version");
    expect(status).toBe(1);
  });
});

describe("the check of a picture", () => {
  const png = (width, height, colorAt) => {
    const chunk = (type, body) => {
      const length = Buffer.alloc(4);
      length.writeUInt32BE(body.length);
      return Buffer.concat([length, Buffer.from(type), body, Buffer.alloc(4)]);
    };
    const header = Buffer.alloc(13);
    header.writeUInt32BE(width, 0);
    header.writeUInt32BE(height, 4);
    header.set([8, 2, 0, 0, 0], 8);
    const rows = Buffer.alloc((width * 3 + 1) * height);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) rows.fill(colorAt(x, y), y * (width * 3 + 1) + 1 + x * 3, y * (width * 3 + 1) + 4 + x * 3);
    }
    return Buffer.concat([
      Buffer.from("89504e470d0a1a0a", "hex"),
      chunk("IHDR", header),
      chunk("IDAT", deflateSync(rows)),
      chunk("IEND", Buffer.alloc(0)),
    ]);
  };

  it("refuses one color, a gradient, and an empty window with its frame", () => {
    expect(describeShot(png(480, 320, () => 240)).ok).toBe(false);
    expect(describeShot(png(480, 320, (x) => x / 2)).ok).toBe(false);
    const emptyWindow = (x, y) => {
      if (x < 30 || x >= 450) return 0;
      return y < 18 && x < 200 && x % 7 < 3 ? 20 : 240;
    };
    expect(describeShot(png(480, 320, emptyWindow)).ok).toBe(false);
  });

  const text = (x, y) => x % 7 < 3 && y % 30 < 12;

  it("takes a page with text", () => {
    expect(describeShot(png(480, 320, (x, y) => (text(x, y) ? 20 : 240))).ok).toBe(true);
  });

  // A dark window: a sidebar with text, the editor, and a white page in the preview.
  const EDITOR = { x: 160, y: 40, w: 160, h: 280 };
  const PREVIEW = { x: 320, y: 40, w: 160, h: 280 };
  const window = ({ editor = true, page = true, ink = true, button = false }) =>
    png(480, 320, (x, y) => {
      if (x < 160) return text(x, y) ? 220 : 30;
      if (x < 320) return editor && text(x, y) ? 220 : 30;
      if (page && x >= 340 && x < 460 && y >= 60 && y < 220) return ink && y > 80 && y < 100 && text(x, y) ? 20 : 255;
      return button && y > 150 && y < 200 && text(x, y) ? 220 : 30;
    });

  it("wants something in the editor and in the preview, each by itself", () => {
    const areas = { editor: EDITOR, preview: PREVIEW };
    expect(describeShot(window({}), areas).ok).toBe(true);
    const noEditor = window({ editor: false });
    expect(describeShot(noEditor).ok).toBe(true);
    expect(describeShot(noEditor, areas)).toMatchObject({ ok: false, detail: expect.stringContaining("the editor is empty") });
    const noPreview = window({ page: false });
    expect(describeShot(noPreview).ok).toBe(true);
    expect(describeShot(noPreview, areas)).toMatchObject({ ok: false, detail: expect.stringContaining("the preview is empty") });
    expect(describeShot(window({}), { ...areas, editor: null }).detail).toContain("there is no editor");
    expect(describeShot(window({}), { ...areas, editor: { ...EDITOR, y: 400 } }).detail).toContain("the editor has only 160x0 pixels");
  });

  it("wants a page with text on it where a PDF is", () => {
    const areas = { editor: EDITOR, page: PREVIEW };
    expect(describeShot(window({}), areas).ok).toBe(true);
    expect(describeShot(window({ ink: false }), areas).detail).toContain("the page in the preview is empty");
    expect(describeShot(window({ page: false, button: true }), areas).detail).toContain("the preview shows no page");
  });

  it("reads a title only when it stands out from its bar", () => {
    const bar = { x: 60, y: 8, w: 390, h: 16 };
    const title = (front, behind) => png(480, 60, (x, y) => (y < 32 ? (x > 80 && x < 150 && y > 10 && y < 22 && x % 5 < 2 ? front : behind) : 128));
    expect(readTitle(title(90, 255), bar).readable).toBe(true);
    expect(readTitle(title(150, 30), bar).readable).toBe(true);
    // As macOS 26 draws a dark theme on a light system, and the reverse.
    expect(readTitle(title(255, 255), bar).readable).toBe(false);
    expect(readTitle(title(8, 30), bar).readable).toBe(false);
    expect(readTitle(title(90, 255), { x: NaN, y: undefined, w: NaN, h: 16 }).readable).toBe(false);
  });
});

describe("the check of the settings", () => {
  it("finds what an update lost or changed, however deep", () => {
    const before = { theme: "lamplight", editor: { fontSize: 19, tabSize: 8 }, spaces: [{ id: "a" }] };
    expect(lostSettings(before, merge(before, { editor: { extra: true }, language: "en" }))).toEqual([]);
    expect(lostSettings(before, merge(before, { editor: { fontSize: 14 } }))).toEqual(["editor.fontSize"]);
    expect(lostSettings(before, { theme: "daylight" })).toEqual(["theme", "editor", "spaces"]);
  });
});
