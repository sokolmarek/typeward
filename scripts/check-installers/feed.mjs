// The update feed of a release, before anybody is offered it: every platform is
// there and gets its own package, every signature is valid for the key that
// installed copies carry, the checksums fit, and the notes are the written ones.
//
//   node feed.mjs --dir <all files of the release> --tag <vX.Y.Z>
//                 --notes <the hand-written notes> --body <text of the release page>

import { createHash, createPublicKey, verify } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { platformKeysFor } from "../build-latest-json.mjs";
import { Checks, arg, required } from "./lib.mjs";

const REPOSITORY = "https://github.com/sokolmarek/typeward";

/** What the installed copies of 0.1.1 and later ask for. */
export const PLATFORMS = ["aarch64", "x86_64"].flatMap((arch) => [
  `windows-${arch}`,
  `windows-${arch}-nsis`,
  `darwin-${arch}`,
  `darwin-${arch}-app`,
  `linux-${arch}-appimage`,
  `linux-${arch}-deb`,
  `linux-${arch}-rpm`,
]);

const fromBase64 = (text) => Buffer.from(text, "base64");
/** The 12 bytes in front of a raw Ed25519 key in the SPKI format. */
const SPKI = Buffer.from("302a300506032b6570032100", "hex");

/** The key of tauri.conf.json: a minisign file, encoded once more. */
export function readPublicKey(encoded) {
  const line = fromBase64(encoded).toString("utf8").split("\n")[1];
  const bytes = fromBase64(line);
  if (bytes.length !== 42 || bytes.toString("latin1", 0, 2) !== "Ed") throw new Error("not a minisign public key");
  return {
    id: bytes.subarray(2, 10),
    key: createPublicKey({ key: Buffer.concat([SPKI, bytes.subarray(10)]), format: "der", type: "spki" }),
  };
}

/** What is wrong with a signature of the feed for these bytes, or "". */
export function signatureTrouble(encoded, bytes, fileName, version, publicKey) {
  const [, line, comment, line2] = fromBase64(encoded).toString("utf8").split(/\r?\n/);
  const signature = fromBase64(line ?? "");
  const trusted = /^trusted comment: (.*)$/.exec(comment ?? "")?.[1];
  if (signature.length !== 74 || trusted === undefined || !line2) return "it is not a minisign signature";
  if (!signature.subarray(2, 10).equals(publicKey.id)) return "it was made with another key";
  const kind = signature.toString("latin1", 0, 2);
  const signed = kind === "ED" ? createHash("blake2b512").update(bytes).digest() : bytes;
  const raw = signature.subarray(10);
  if (!verify(null, signed, publicKey.key, raw)) return "it does not fit the file";
  if (!verify(null, Buffer.concat([raw, Buffer.from(trusted)]), publicKey.key, fromBase64(line2))) {
    return "its trusted comment was changed";
  }
  const field = (name) => trusted.split("\t").find((part) => part.startsWith(`${name}:`))?.slice(name.length + 1);
  const named = field("file");
  // Both Macs sign a file of the same name, which release.yml renames later.
  const sameName = named === fileName || (named === "Typeward.app.tar.gz" && fileName.endsWith(".app.tar.gz"));
  if (!sameName) return `it was made for ${named}`;
  // The app refuses an update whose signed version is not the one that the feed names.
  return field("version") === version ? "" : `it was made for version ${field("version")}`;
}

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const tidy = (text) => text.replaceAll("\r\n", "\n").trim();

/**
 * Every rule with what breaks it, "" when nothing does.
 * `files` maps the names of the release's files to their bytes.
 */
export function feedTroubles({ files, tag, publicKey, notes, body }) {
  const found = [];
  const rule = (name, troubles) => found.push({ name, trouble: troubles.filter(Boolean).join("; ") });
  const feed = JSON.parse(files.get("latest.json")?.toString("utf8") ?? "{}");
  const entries = Object.entries(feed.platforms ?? {});
  const nameOf = (entry) => decodeURIComponent(entry.url?.split("/").pop() ?? "");

  rule("the feed names the version of the tag", [`v${feed.version}` === tag ? "" : `${feed.version} instead of ${tag}`]);
  rule("the feed has a date", [Number.isNaN(Date.parse(feed.pub_date)) ? `pub_date is ${feed.pub_date}` : ""]);
  const keys = entries.map(([key]) => key);
  rule(`the feed has ${PLATFORMS.length} platforms`, [
    ...PLATFORMS.filter((key) => !keys.includes(key)).map((key) => `${key} is missing`),
    ...keys.filter((key) => !PLATFORMS.includes(key)).map((key) => `${key} is not expected`),
  ]);
  rule(
    "every address is a file of this release",
    entries.map(([key, entry]) => {
      const name = nameOf(entry);
      if (entry.url !== `${REPOSITORY}/releases/download/${tag}/${name}`) return `${key}: ${entry.url}`;
      return files.has(name) ? "" : `${key}: there is no ${name}`;
    }),
  );
  rule(
    "every platform gets its own kind of package",
    entries.map(([key, entry]) => (platformKeysFor(nameOf(entry)).includes(key) ? "" : `${key} gets ${nameOf(entry)}`)),
  );
  rule("every signature is valid for the key in tauri.conf.json", [
    entries.length ? "" : "there is none",
    ...entries.map(([key, entry]) => {
      const bytes = files.get(nameOf(entry));
      const trouble = bytes ? signatureTrouble(entry.signature ?? "", bytes, nameOf(entry), feed.version, publicKey) : "its file is missing";
      return trouble && `${key}: ${trouble}`;
    }),
  ]);

  const sums = new Map(
    (files.get("SHA256SUMS")?.toString("utf8") ?? "")
      .split("\n")
      .map((line) => /^([0-9a-f]{64}) [ *](.+)$/.exec(line.trimEnd()))
      .filter(Boolean)
      .map(([, sum, name]) => [name, sum]),
  );
  const summed = [...files.keys()].filter((name) => name !== "SHA256SUMS");
  rule("SHA256SUMS fits every file", [
    ...summed.filter((name) => !sums.has(name)).map((name) => `${name} has no line`),
    ...summed.filter((name) => sums.has(name) && sums.get(name) !== sha256(files.get(name))).map((name) => `${name} has another sum`),
    ...[...sums.keys()].filter((name) => !files.has(name)).map((name) => `${name} is not in the release`),
  ]);

  const written = tidy(notes ?? "");
  rule("the notes in the feed are the hand-written ones", [
    written ? "" : `there is no text in .github/release-notes/${tag}.md`,
    tidy(feed.notes ?? "") ? "" : "the feed has no notes",
    written && tidy(feed.notes ?? "") !== written ? "the feed has another text" : "",
  ]);
  rule("the release page starts with the same notes", [written && tidy(body ?? "").startsWith(written) ? "" : "it does not"]);
  return found;
}

function main() {
  const dir = required("dir");
  const tag = required("tag");
  const here = dirname(fileURLToPath(import.meta.url));
  const config = JSON.parse(readFileSync(join(here, "../../src-tauri/tauri.conf.json"), "utf8"));
  const read = (path) => (path && existsSync(path) ? readFileSync(path, "utf8") : "");
  const checks = new Checks(`Feed of ${tag}`, arg("shots", "shots"));
  const files = new Map(readdirSync(dir).map((name) => [name, readFileSync(join(dir, name))]));
  const troubles = feedTroubles({
    files,
    tag,
    publicKey: readPublicKey(config.plugins.updater.pubkey),
    notes: read(arg("notes")),
    body: read(arg("body")),
  });
  for (const { name, trouble } of troubles) checks.check(name, !trouble, trouble);
  checks.note("files", [...files.keys()].join(", "));
  checks.finish();
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
