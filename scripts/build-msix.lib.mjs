// What build-msix.mjs decides, apart from the files and programs it works with.

import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

/**
 * The Store refuses a version that starts with 0 and keeps the fourth number for
 * itself. It offers a package only to copies with a lower version, so this must
 * never give less for a later release.
 */
export function packageVersion(version) {
  const numbers = /^(\d+)\.(\d+)\.(\d+)$/.exec(version)?.slice(1).map(Number);
  if (!numbers) {
    throw new Error(`The Store takes only versions like 1.2.3, not "${version}".`);
  }
  const [major, minor, patch] = numbers;
  if (Math.max(major + 1, minor, patch) > 65535) {
    throw new Error(`A number in the version ${version} is too high for a package.`);
  }
  return `${major + 1}.${minor}.${patch}.0`;
}

/**
 * The names under which the program knows itself as a copy from the Store, see
 * store_package.rs. With another one it would use the data of an installed copy.
 */
export const IDENTITY_NAMES = ["Typeward.Typeward", "Typeward.Dev"];

/**
 * The languages that the package names. Each of them needs a listing in the
 * Store, so one whose texts nobody has read yet is left out.
 */
export function packageLanguages(languages) {
  return Object.entries(languages)
    .filter(([, language]) => !language.draft)
    .map(([id]) => {
      const { language, region } = new Intl.Locale(id).maximize();
      return `${language}-${region}`.toLowerCase();
    });
}

const escaped = (text) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

export function fillManifest(template, { name, publisher, publisherName, version, arch, languages }) {
  if (name && !IDENTITY_NAMES.includes(name)) {
    throw new Error(`The program does not know the package name "${name}".`);
  }
  const values = {
    IDENTITY_NAME: escaped(name),
    PUBLISHER: escaped(publisher),
    PUBLISHER_NAME: escaped(publisherName),
    VERSION: packageVersion(version),
    ARCHITECTURE: arch,
    LANGUAGES: languages.map((tag) => `<Resource Language="${escaped(tag)}" />`).join(""),
  };
  return template.replace(/__([A-Z_]+?)__/g, (_, key) => {
    if (!values[key]) throw new Error(`Nothing to put in for ${key} in the manifest.`);
    return values[key];
  });
}

const ARCHITECTURES = { 0x8664: "x64", 0xaa64: "arm64" };

/** Architecture, needed libraries and version of a 64-bit Windows program. */
export function readProgram(bytes) {
  const pe = bytes.length > 0x40 ? bytes.readUInt32LE(0x3c) : 0;
  const options = pe + 24;
  if (bytes.toString("latin1", pe, pe + 4) !== "PE\0\0" || bytes.readUInt16LE(options) !== 0x20b) {
    throw new Error("This is not a 64-bit Windows program.");
  }
  const sections = Array.from({ length: bytes.readUInt16LE(pe + 6) }, (_, i) => {
    const at = options + bytes.readUInt16LE(pe + 20) + i * 40;
    return {
      address: bytes.readUInt32LE(at + 12),
      size: bytes.readUInt32LE(at + 16),
      offset: bytes.readUInt32LE(at + 20),
    };
  });
  const offsetOf = (address) => {
    const section = sections.find((s) => address >= s.address && address < s.address + s.size);
    if (!section) throw new Error("The program is damaged: an address leads outside of it.");
    return address - section.address + section.offset;
  };
  const directory = (index) => bytes.readUInt32LE(options + 112 + index * 8);

  /** Both import tables are lists of records of one size that end with an empty one. */
  const libraries = (index, recordSize, nameAt) => {
    const names = [];
    if (!directory(index)) return names;
    for (let at = offsetOf(directory(index)); ; at += recordSize) {
      const name = bytes.readUInt32LE(at + nameAt);
      if (!name) return names;
      const start = offsetOf(name);
      names.push(bytes.toString("latin1", start, bytes.indexOf(0, start)));
    }
  };

  const version = () => {
    if (!directory(2)) return null;
    const root = offsetOf(directory(2));
    const entries = (table) =>
      Array.from(
        { length: bytes.readUInt16LE(table + 12) + bytes.readUInt16LE(table + 14) },
        (_, i) => ({
          id: bytes.readUInt32LE(table + 16 + i * 8),
          target: root + (bytes.readUInt32LE(table + 20 + i * 8) & 0x7fffffff),
        }),
      );
    const kind = entries(root).find(({ id }) => id === 16);
    if (!kind) return null;
    const data = entries(entries(kind.target)[0].target)[0].target;
    const start = offsetOf(bytes.readUInt32LE(data));
    const info = bytes.subarray(start, start + bytes.readUInt32LE(data + 4));
    const fixed = info.indexOf(Buffer.from([0xbd, 0x04, 0xef, 0xfe]));
    if (fixed < 0) return null;
    return [10, 8, 14].map((at) => info.readUInt16LE(fixed + at)).join(".");
  };

  const machine = bytes.readUInt16LE(pe + 4);
  return {
    arch: ARCHITECTURES[machine] ?? `machine ${machine.toString(16)}`,
    libraries: [...libraries(1, 20, 12), ...libraries(13, 32, 4)],
    version: version(),
  };
}

/** Throws when the program would not start from a package of this kind. */
export function checkProgram(label, program, { arch, version }) {
  if (program.arch !== arch) {
    throw new Error(`${label} is built for ${program.arch}, not for ${arch}.`);
  }
  // Windows does not have them, and the package does not bring them.
  const missing = program.libraries.filter((l) => /^(vcruntime|msvcp|vcomp|concrt)\d+/i.test(l));
  if (missing.length > 0) {
    throw new Error(`${label} needs ${missing.join(", ")}, which a new PC does not have.`);
  }
  if (version && program.version !== version) {
    throw new Error(
      `${label} has ${program.version ? `the version ${program.version}` : "no version"}, expected ${version}. Build it again.`,
    );
  }
}

/** The newest copy of a program of the Windows SDK. */
export function sdkTool(name) {
  const kits = join(process.env["ProgramFiles(x86)"] ?? "", "Windows Kits", "10", "bin");
  const versions = existsSync(kits) ? readdirSync(kits).filter((v) => /^10\.[\d.]+$/.test(v)) : [];
  const newestFirst = versions.sort((a, b) => b.localeCompare(a, "en", { numeric: true }));
  const tool = newestFirst
    .flatMap((v) => [process.arch, "x64"].map((arch) => join(kits, v, arch, name)))
    .find(existsSync);
  if (!tool) throw new Error(`${name} is missing. Install the Windows SDK.`);
  return tool;
}
