import { describe, expect, it } from "vitest";

import { existsSync, readFileSync } from "node:fs";

import {
  IDENTITY_NAMES,
  checkProgram,
  fillManifest,
  packageLanguages,
  packageVersion,
  readProgram,
  // @ts-expect-error - plain .mjs build script, no type declarations by design.
} from "./build-msix.lib.mjs";

const ASSETS = "design_files/icon-kit/windows/msix";
const template = readFileSync("src-tauri/msix/AppxManifest.xml", "utf8");
const VALUES = {
  name: "Typeward.Dev",
  publisher: 'CN=1234-ABCD, O="A & B"',
  publisherName: "A & B",
  version: "0.2.0",
  arch: "arm64",
  languages: ["en-us"],
};
const manifest = (values = {}): Document => {
  const xml = fillManifest(template, { ...VALUES, ...values });
  return new DOMParser().parseFromString(xml, "application/xml");
};

describe("the version of the package", () => {
  it("does not start with 0 and leaves the last number to the Store", () => {
    expect(packageVersion("0.2.0")).toBe("1.2.0.0");
    expect(packageVersion("1.0.0")).toBe("2.0.0.0");
    expect(packageVersion("12.34.56")).toBe("13.34.56.0");
  });

  it("goes up with every release", () => {
    const releases = ["0.1.1", "0.2.0", "0.2.1", "0.10.0", "1.0.0", "1.0.1", "1.1.0", "2.0.0"];
    const packages = releases.map((v) => packageVersion(v).split(".").map(Number));
    const value = ([a, b, c]: number[]) => (a * 65536 + b) * 65536 + c;
    expect(packages.map(value)).toEqual(packages.map(value).sort((a, b) => a - b));
    expect(new Set(packages.map(value)).size).toBe(releases.length);
  });

  it("is refused where a package cannot say it", () => {
    for (const version of ["0.2.0-beta.1", "0.2", "0.65536.0", "65535.0.0", ""]) {
      expect(() => packageVersion(version), version).toThrow();
    }
  });
});

describe("the languages of the package", () => {
  it("leaves out a draft", () => {
    const all = { en: { name: "English" }, cs: { name: "Čeština", draft: true } };
    expect(packageLanguages(all)).toEqual(["en-us"]);
    expect(packageLanguages({ ...all, cs: { name: "Čeština" } })).toEqual(["en-us", "cs-cz"]);
  });
});

describe("the manifest", () => {
  it("has every value, also with signs that XML reserves", () => {
    const document = manifest();
    expect(document.querySelector("parsererror")).toBeNull();
    const identity = document.querySelector("Identity")!;
    expect(identity.getAttribute("Name")).toBe(VALUES.name);
    expect(identity.getAttribute("Publisher")).toBe(VALUES.publisher);
    expect(identity.getAttribute("Version")).toBe("1.2.0.0");
    expect(identity.getAttribute("ProcessorArchitecture")).toBe("arm64");
    expect(document.querySelector("PublisherDisplayName")!.textContent).toBe("A & B");
    expect(document.documentElement.outerHTML).not.toContain("__");
  });

  it("is refused with a value missing", () => {
    expect(() => manifest({ name: "" })).toThrow("IDENTITY_NAME");
    expect(() => manifest({ languages: [] })).toThrow("LANGUAGES");
  });

  it("is refused with a name that the program does not take for its own", () => {
    expect(() => manifest({ name: "12345Someone.Typeward" })).toThrow("does not know");
    const rust = readFileSync("src-tauri/src/store_package.rs", "utf8");
    const known = /fn is_our_package\b[^[]*\[([^\]]*)\]/.exec(rust)![1]!;
    expect([...known.matchAll(/"([^"]+)_"/g)].map((m) => m[1])).toEqual(IDENTITY_NAMES);
  });

  it("names the languages it is given", () => {
    const tags = [...manifest({ languages: ["en-us", "cs-cz"] }).querySelectorAll("Resource")];
    expect(tags.map((r) => r.getAttribute("Language"))).toEqual(["en-us", "cs-cz"]);
  });

  it("opens the same files as the installer", () => {
    const { bundle } = JSON.parse(readFileSync("src-tauri/tauri.conf.json", "utf8"));
    const document = manifest();
    const types = [...document.getElementsByTagName("uap3:FileTypeAssociation")].map((a) => ({
      name: a.getElementsByTagName("uap:DisplayName")[0].textContent,
      ext: [...a.getElementsByTagName("uap:FileType")].map((t) => t.textContent!.slice(1)),
      mimeType: a.getElementsByTagName("uap:FileType")[0].getAttribute("ContentType"),
    }));
    expect(types).toEqual(
      bundle.fileAssociations.map(({ name, ext, mimeType }: Record<string, unknown>) => ({
        name,
        ext,
        mimeType,
      })),
    );
  });

  it("names pictures that the icon kit has, for every scale", () => {
    const pictures = new Set(
      [...template.matchAll(/Assets\\(\w+)\.png/g)].map(([, name]) => name),
    );
    expect(pictures.size).toBe(6);
    for (const name of pictures) {
      for (const scale of ["", ".scale-200", ".scale-400"]) {
        expect(existsSync(`${ASSETS}/${name}${scale}.png`), name + scale).toBe(true);
      }
    }
    for (const size of [16, 20, 24, 30, 32, 36, 40, 48, 60, 64, 72, 80, 96, 256]) {
      for (const form of ["", "_altform-unplated", "_altform-lightunplated"]) {
        const file = `Square44x44Logo.targetsize-${size}${form}.png`;
        expect(existsSync(`${ASSETS}/${file}`), file).toBe(true);
      }
    }
  });
});

describe("the index of the pictures", () => {
  it("starts at the root, so that its names are the paths in the manifest", () => {
    const config = new DOMParser().parseFromString(
      readFileSync("src-tauri/msix/priconfig.xml", "utf8"),
      "application/xml",
    );
    const index = config.querySelector("index")!;
    expect([index.getAttribute("root"), index.getAttribute("startIndexAt")]).toEqual(["\\", "\\"]);
  });
});

/** The parts of a Windows program that the check reads, in one section. */
function program({
  machine = 0x8664,
  imports = ["KERNEL32.dll"],
  delayed = [] as string[],
  version = [0, 2, 0] as number[] | null,
} = {}): Buffer {
  const ADDRESS = 0x1000;
  const OFFSET = 0x400;
  const section = Buffer.alloc(0x1000);
  let end = 0x800;
  const put = (bytes: Buffer): number => {
    bytes.copy(section, end);
    end += bytes.length;
    return ADDRESS + end - bytes.length;
  };
  const table = (at: number, names: string[], size: number, nameAt: number) => {
    names.forEach((n, i) =>
      section.writeUInt32LE(put(Buffer.from(`${n}\0`, "latin1")), at + i * size + nameAt),
    );
    return names.length > 0 ? ADDRESS + at : 0;
  };
  const directories: Record<number, number> = {
    1: table(0x000, imports, 20, 12),
    13: table(0x200, delayed, 32, 4),
  };
  if (version) {
    const info = Buffer.alloc(0x5c);
    info.writeUInt32LE(0xfeef04bd, 0x28);
    [version[1], version[0], 0, version[2]].forEach((n, i) => info.writeUInt16LE(n, 0x30 + i * 2));
    // Three levels: the kind, the name and the language, and then the data.
    [0x400, 0x420, 0x440].forEach((at, level) => {
      section.writeUInt16LE(1, at + 14);
      section.writeUInt32LE(level === 0 ? 16 : 1, at + 16);
      section.writeUInt32LE(level === 2 ? 0x60 : 0x80000000 + (level + 1) * 0x20, at + 20);
    });
    section.writeUInt32LE(put(info), 0x460);
    section.writeUInt32LE(info.length, 0x464);
    directories[2] = ADDRESS + 0x400;
  }

  const head = Buffer.alloc(OFFSET);
  const PE = 0x80;
  const OPTIONS = PE + 24;
  head.writeUInt32LE(PE, 0x3c);
  head.write("PE\0\0", PE, "latin1");
  head.writeUInt16LE(machine, PE + 4);
  head.writeUInt16LE(1, PE + 6);
  head.writeUInt16LE(240, PE + 20);
  head.writeUInt16LE(0x20b, OPTIONS);
  for (const [index, address] of Object.entries(directories)) {
    head.writeUInt32LE(address, OPTIONS + 112 + Number(index) * 8);
  }
  head.writeUInt32LE(ADDRESS, OPTIONS + 240 + 12);
  head.writeUInt32LE(section.length, OPTIONS + 240 + 16);
  head.writeUInt32LE(OFFSET, OPTIONS + 240 + 20);
  return Buffer.concat([head, section]);
}

describe("the program in the package", () => {
  const check = (parts: Parameters<typeof program>[0], arch = "x64") => () =>
    checkProgram("typeward.exe", readProgram(program(parts)), { arch, version: "0.2.0" });

  it("is read", () => {
    const bytes = program({ machine: 0xaa64, imports: ["a.dll", "b.dll"], delayed: ["c.dll"] });
    expect(readProgram(bytes)).toEqual({
      arch: "arm64",
      libraries: ["a.dll", "b.dll", "c.dll"],
      version: "0.2.0",
    });
    expect(readProgram(program({ version: null })).version).toBeNull();
    expect(() => readProgram(Buffer.from("MZ"))).toThrow("not a 64-bit Windows program");
  });

  it("passes when Windows has all it needs", () => {
    expect(check({})).not.toThrow();
    expect(check({ imports: ["KERNEL32.dll", "api-ms-win-crt-runtime-l1-1-0.dll"] })).not.toThrow();
  });

  it("is refused when it needs the Visual C++ runtime", () => {
    expect(check({ imports: ["KERNEL32.dll", "VCRUNTIME140.dll"] })).toThrow("VCRUNTIME140.dll");
    expect(check({ delayed: ["msvcp140_1.dll"] })).toThrow("msvcp140_1.dll");
  });

  it("is refused without a version, or with that of another build", () => {
    expect(check({ version: null })).toThrow("no version");
    expect(check({ version: [0, 1, 1] })).toThrow("the version 0.1.1");
  });

  it("is refused for another kind of processor", () => {
    expect(check({}, "arm64")).toThrow("built for x64, not for arm64");
  });
});
