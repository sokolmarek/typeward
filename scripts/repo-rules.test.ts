// @vitest-environment node
import { describe, expect, it } from "vitest";

// @ts-expect-error - plain .mjs build script, no type declarations by design.
import { CURRENT_RELEASE, versionsIn } from "./bump-version.lib.mjs";
import {
  cssWithoutComments,
  filesIn,
  hashPieces,
  type Piece,
  plainPieces,
  read,
  rustPieces,
  typeScriptPieces,
  walkTypeScript,
  withoutHtmlComments,
} from "./visible-text";

/** Rules about the whole repository that a person would only notice too late. */

const APP_FILES = filesIn("src", [".ts", ".tsx"]).filter(
  (f) => !/\.test\.tsx?$|^src\/test[/-]/.test(f),
);

const STRINGS: Piece[] = [
  ...APP_FILES.flatMap((f) => typeScriptPieces(f, read(f))),
  ...filesIn("src-tauri/src", [".rs"]).flatMap((f) => rustPieces(f, read(f))),
  ...filesIn("src-tauri/gen/android/app/src/main", [".kt"]).flatMap((f) => rustPieces(f, read(f))),
  ...["docs/astro.config.mjs", "docs/scripts/og.mjs"].flatMap((f) => typeScriptPieces(f, read(f))),
];

const TEMPLATES = filesIn("src-tauri/resources/templates", [".tex", ".typ", ".bib", ".json"]);

const PAGES: Piece[] = [
  ...["README.md", "SECURITY.md", "THIRD-PARTY-NOTICES.md", "package.json", ...TEMPLATES],
  ...filesIn("docs/src/content", [".md", ".mdx"]),
  ...filesIn(".github", [".md"]),
  ...filesIn("src/i18n/catalogs", [".json"]),
  ...filesIn("src-tauri", [".json"]).filter((f) => /^src-tauri\/tauri\.[\w.-]*conf\.json$/.test(f)),
].flatMap((f) => plainPieces(f, read(f)));

const REST: Piece[] = [
  ...["src-tauri/Cargo.toml", "cliff.toml", ...filesIn(".github", [".yml"])].flatMap((f) =>
    hashPieces(f, read(f)),
  ),
  ...[
    "index.html",
    "docs/public/site.webmanifest",
    "src-tauri/msix/AppxManifest.xml",
    ...filesIn("docs/src/components", [".astro"]),
    ...filesIn("src-tauri/gen/android/app/src/main/res", [".xml"]),
  ].flatMap((f) => plainPieces(f, cssWithoutComments(withoutHtmlComments(read(f))))),
  // The characters of the symbol palette are data; their names are text.
  ...plainPieces(
    "src/lib/symbols/symbols.json",
    read("src/lib/symbols/symbols.json").replace(/"char": "."/gu, ""),
  ),
];

const EVERYTHING = [...STRINGS, ...PAGES, ...REST];

const at = (p: Piece): string => `${p.file}:${p.line}  ${p.text.trim().slice(0, 160)}`;

const EM_DASH = /[\u2014\u2015]|\\u\{?2014|&(?:mdash|#8212|#x2014);/i;
const emDashes = (pieces: Piece[]): string[] =>
  pieces.filter((p) => EM_DASH.test(p.text) && !p.inTable).map(at);

/**
 * Signs that some systems draw as an emoji count too, unless the selector for
 * text (FE0E) follows. Arrows and the marks of law are ordinary characters.
 */
const EMOJI =
  /[\uFE0F\u20E3\p{Regional_Indicator}]|(?![\u00A9\u00AE\u2122\u2190-\u21FF])\p{Extended_Pictographic}(?!\uFE0E)/u;
const emoji = (pieces: Piece[]): string[] => pieces.filter((p) => EMOJI.test(p.text)).map(at);

const KEYS_ONLY = /^(?:[A-Za-z]+\+)+\S+$/;
/** The names of keys in the code. A person reads Ctrl or the sign on a Mac key. */
const rawShortcuts = (pieces: Piece[]): string[] =>
  pieces.filter((p) => /\bMod\+/.test(p.text) && (p.shown || !KEYS_ONLY.test(p.text))).map(at);

/**
 * The license withholds the right to sell, so the app is not open source. The
 * words may stand after a "not", in the name of the initiative, for the libraries
 * inside, and in the license of Tectonic, which has to be quoted as it is.
 */
function openSourceClaims(file: string, source: string): string[] {
  return [...source.matchAll(/\bopen[-\s]+source\b|\bF?OSS\b/gi)]
    .filter((m) => {
      const before = source.slice(Math.max(0, m.index - 40), m.index);
      const after = source.slice(m.index + m[0].length);
      return !(
        /\b(?:not|never|rather than)\b[^.]*$/i.test(before) ||
        /\bunder an extremely wide variety of\s+$/.test(before) ||
        /^\s+(?:initiative|librar(?:y|ies)|components?)\b/i.test(after)
      );
    })
    .map((m) => {
      const line = source.slice(0, m.index).split("\n").length;
      return `${file}:${line}  ${source.split("\n")[line - 1].trim().slice(0, 160)}`;
    });
}

interface Variables {
  /** Name to the files that give it a value. */
  defined: Map<string, Set<string>>;
  used: { name: string; at: string }[];
}

const LIBRARY_VARIABLES = /^--kb-/; // Kobalte sets them on its own elements.
const PROGRAM_OPTIONS = new Set(["--noconf"]); // Biber's, which look the same.

function variablesOfCss(file: string, css: string, into: Variables): void {
  const source = cssWithoutComments(withoutHtmlComments(css));
  source.split("\n").forEach((line, i) => {
    for (const [, name] of line.matchAll(/(?<![\w-])(--[\w-]+)\s*:/g)) define(into, name, file);
    for (const [, name] of line.matchAll(/var\(\s*(--[\w-]+)/g)) {
      into.used.push({ name, at: `${file}:${i + 1}  ${name}` });
    }
  });
}

function define(into: Variables, name: string, file: string): void {
  const files = into.defined.get(name) ?? new Set();
  into.defined.set(name, files.add(file));
}

function variablesOfScript(file: string, source: string, into: Variables): void {
  walkTypeScript(file, source, (node, parent) => {
    const text =
      node.type === "TemplateElement"
        ? (node.value as { cooked: string }).cooked
        : node.type === "Literal" && typeof node.value === "string"
          ? node.value
          : "";
    if (!text.includes("--")) return;
    const use = (name: string) => {
      const line = source.slice(0, node.start).split("\n").length;
      into.used.push({ name, at: `${file}:${line}  ${name}` });
    };
    if (/^--[a-z][\w-]*$/.test(text)) {
      const callee = parent?.callee as { property?: { name?: string } } | undefined;
      const gives =
        (parent?.type === "Property" && parent.key === node) ||
        callee?.property?.name === "setProperty";
      if (gives) define(into, text, file);
      else use(text);
      return;
    }
    for (const [, name] of text.matchAll(/var\(\s*(--[\w-]+)/g)) use(name);
    // The short forms that Tailwind has for a variable, bg-(--x) and [--x:1px].
    for (const [, name] of text.matchAll(/-\((--[\w-]+)\)/g)) use(name);
    for (const [, name] of text.matchAll(/(?<![\w-])\[(--[\w-]+):/g)) define(into, name, file);
  });
}

const noVariables = (): Variables => ({ defined: new Map(), used: [] });
/** A name that ends in a dash is the fixed part of one that the code completes. */
const isDefined = (name: string, defined: Variables["defined"]): boolean =>
  name.endsWith("-")
    ? [...defined.keys()].some((other) => other.startsWith(name))
    : defined.has(name);
const undefinedVariables = ({ defined, used }: Variables): string[] =>
  used
    .filter(({ name }) => !isDefined(name, defined))
    .filter(({ name }) => !LIBRARY_VARIABLES.test(name) && !PROGRAM_OPTIONS.has(name))
    .map((u) => u.at);

describe("text that a person can see", () => {
  it("is read from the code without the comments", () => {
    const tsx = `// one\nconst a = <p title="two" shortcut="three">four {"five"} {\`six \${b}\`}</p>;\nrun("seven");`;
    expect(typeScriptPieces("a.tsx", tsx).map((p) => [p.line, p.text.trim(), p.shown])).toEqual([
      [2, "two", true],
      [2, "three", false],
      [2, "four", true],
      [2, "five", true],
      [2, "", true],
      [2, "six", true],
      [2, "", true],
      [3, "seven", false],
    ]);
    const rust = `// "one"\n/* "two" */ let q = '"';\n#[error("three \\"x\\"")]\nlet r = r#"four "y""#;\n#[cfg(test)]\nmod tests {\n    "five"\n}`;
    expect(rustPieces("a.rs", rust).map((p) => [p.line, p.text])).toEqual([
      [3, 'three \\"x\\"'],
      [4, 'four "y"'],
    ]);
    expect(hashPieces("a.yml", 'a: "b" # c').map((p) => p.text.trim())).toEqual(['a: "b"']);
    expect(STRINGS.length).toBeGreaterThan(10_000);
    expect(PAGES.length).toBeGreaterThan(2_000);
  });

  it("has no em dash", () => {
    const sample = `// a \u2014 b\nconst plain = { "\u2014": "-", "\x16": "\u2014", saved: "Saved \u2014 twice" };\nconst c = <p>\u2014</p>;\nconst d = <p>{size ?? "\u2014"}</p>;\nconst e = (a, b) => (a ? \`\${a}\u2014\${b}\` : "\u2014");`;
    expect(emDashes(typeScriptPieces("a.tsx", sample))).toEqual([
      "a.tsx:2  Saved \u2014 twice",
      "a.tsx:3  \u2014",
      "a.tsx:4  \u2014",
      "a.tsx:5  \u2014",
      "a.tsx:5  \u2014",
    ]);
    expect(emDashes(EVERYTHING)).toEqual([]);
  });

  it("has no em dash in the documents that a template starts with", () => {
    const typed = /(?<!-)---(?!-)/;
    const pieces = TEMPLATES.flatMap((f) => plainPieces(f, read(f)));
    expect(typed.test("one---two")).toBe(true);
    expect(pieces.filter((p) => typed.test(p.text)).map(at)).toEqual([]);
  });

  it("has no emoji", () => {
    const sample = plainPieces(
      "a.md",
      "Done \u2705\nWarning \u26A0\n\u00A9 2026 \u2713 \u2194 \u26A0\uFE0E\nCzech \u{1F1E8}\u{1F1FF}\nStep 1\u20E3",
    );
    expect(emoji(sample)).toEqual([
      "a.md:1  Done \u2705",
      "a.md:2  Warning \u26A0",
      "a.md:4  Czech \u{1F1E8}\u{1F1FF}",
      "a.md:5  Step 1\u20E3",
    ]);
    expect(emoji(EVERYTHING)).toEqual([]);
  });

  it("names keys the way they are on the keyboard", () => {
    const sample = `const a = { shortcut: "Mod+K", hint: "Press Mod+K" };\nconst b = <Key shortcut="Mod+K" title="Mod+K">Mod+K</Key>;\nconst c = <Key shortcut={on ? "Mod+K" : off}>{keys ?? "Mod+K"}</Key>;`;
    expect(rawShortcuts(typeScriptPieces("a.tsx", sample))).toEqual([
      "a.tsx:1  Press Mod+K",
      "a.tsx:2  Mod+K",
      "a.tsx:2  Mod+K",
      "a.tsx:3  Mod+K",
    ]);
    expect(rawShortcuts(EVERYTHING)).toEqual([]);
  });

  it("does not call the app open source", () => {
    const claims = (text: string) => openSourceClaims("a.md", text).length;
    expect(claims("Typeward is an open-source editor.")).toBe(1);
    expect(claims("Not only fast. It is free and\nopen source.")).toBe(1);
    expect(claims("a FOSS editor")).toBe(1);
    expect(claims("It is not open source. Harper is an open-source library.")).toBe(0);

    const files = [...new Set([...PAGES, ...REST].map((p) => p.file))];
    expect([
      ...files.flatMap((f) => openSourceClaims(f, read(f))),
      // A redirect from the address that the page had once.
      ...STRINGS.filter((p) => p.text !== "/reference/open-source/").flatMap((p) =>
        openSourceClaims(`${p.file}:${p.line}`, p.text),
      ),
    ]).toEqual([]);
  });
});

describe("the current release", () => {
  it("is the version of package.json wherever a person reads it", () => {
    const { version } = JSON.parse(read("package.json")) as { version: string };
    const named = (CURRENT_RELEASE as { file: string }[]).map(({ file }) => [
      file,
      ...new Set<string>(versionsIn(file, read(file))),
    ]);
    // A release writes them all: npm run release -- <x.y.z>
    expect(named).toEqual([
      ["README.md", version],
      [".github/ISSUE_TEMPLATE/bug.yml", version],
      ["docs/src/data/release.json", version],
    ]);
  });
});

describe("CSS variables", () => {
  const variables = noVariables();
  for (const f of ["index.html", ...filesIn("src", [".css"])]) {
    variablesOfCss(f, read(f), variables);
  }
  for (const f of ["public/boot-theme.js", ...APP_FILES]) variablesOfScript(f, read(f), variables);

  it("are defined somewhere when they are used", () => {
    const sample = noVariables();
    variablesOfCss("a.css", ":root {\n  --a: 1px; /* --b: 1 */\n  top: var(--b, var(--c));\n}", sample);
    variablesOfScript(
      "a.tsx",
      `const a = <p class="bg-(--d) p-[var(--a)]" style={{ "--e": 1, top: "var(--e)" }} />;\nget("--f");\nget(\`--h-\${n}\`);`,
      sample,
    );
    expect(undefinedVariables(sample)).toEqual([
      "a.css:3  --b",
      "a.css:3  --c",
      "a.tsx:1  --d",
      "a.tsx:2  --f",
      "a.tsx:3  --h-",
    ]);
    variablesOfCss("b.css", ":root {\n  --h-1: 1px;\n}", sample);
    expect(undefinedVariables(sample)).not.toContain("a.tsx:3  --h-");

    expect(variables.used.length).toBeGreaterThan(500);
    expect(undefinedVariables(variables)).toEqual([]);
  });

  it("have a value in every theme", () => {
    const themes = filesIn("src/themes/themes", [".css"]);
    expect(themes.length).toBe(5); // Aurora is what the others are laid over.
    const missing = [...variables.defined]
      .filter(([, files]) => [...files].every((f) => themes.includes(f)))
      .flatMap(([name, files]) =>
        themes.filter((f) => !files.has(f)).map((f) => `${f} does not set ${name}`),
      );
    expect(missing).toEqual([]);
  });
});

/** The page is drawn again for every step of an animation, also while nobody works. */
describe("a page that rests", () => {
  it("has no animation without an end, except where the app itself is at work", () => {
    const endless = filesIn("src", [".css"]).flatMap((f) =>
      [...cssWithoutComments(read(f)).matchAll(/([^{}]+)\{[^{}]*animation[^;{}]*\binfinite\b/g)].map(
        ([, selector]) => selector.trim().replace(/\s+/g, " "),
      ),
    );
    expect([...new Set(endless)].sort()).toEqual([
      ".caret", // Behind an answer that is being written.
      ":root .animate-spin", // A spinner that fades, with motion reduced.
      ':root[data-motion="reduced"] .animate-spin',
    ]);
    const inCode = APP_FILES.filter((f) => /\banimate-(pulse|ping|bounce)\b|\binfinite\b/.test(read(f)));
    expect(inCode).toEqual(["src/components/pdf/PdfToolbar.tsx"]); // An answer that is being written.
  });

  it("has the caret that costs little on Linux in every editor", () => {
    const own = APP_FILES.filter((f) => /\bdrawSelection\b/.test(read(f)));
    expect(own).toEqual(["src/lib/editing/caret.ts"]);
  });
});

/**
 * On macOS and Linux there is no blur behind glass that floats, so only its
 * background keeps the text below from showing through.
 */
const IN_FLOATING_PARENT = ["src/components/editor/DropImport.tsx", "src/components/primitives/Dialog.tsx"];
it("glass that floats has an opaque background", () => {
  const floats = /(?<![\w-])(absolute|fixed|z-\S+)(?![\w-])/;
  let seen = 0;
  const bare = APP_FILES.flatMap((f) => {
    const source = read(f);
    const found: string[] = [];
    walkTypeScript(f, source, (node) => {
      if (node.type !== "JSXOpeningElement") return;
      const element = source.slice(node.start, node.end as number);
      const classes = /\sclass=("[^"]*"|\{`[^`]*`\})/.exec(element)?.[1] ?? "";
      if (!/(?<![\w-])glass(?![\w-])/.test(classes)) return;
      const floating = floats.test(classes) && !/(?<![\w-])relative(?![\w-])/.test(classes);
      if (!floating && !IN_FLOATING_PARENT.includes(f)) return;
      seen++;
      if (!element.includes("--color-popover-bg")) {
        found.push(`${f}:${source.slice(0, node.start).split("\n").length}`);
      }
    });
    return found;
  });
  expect(seen).toBeGreaterThan(20);
  expect(bare).toEqual([]);
});
