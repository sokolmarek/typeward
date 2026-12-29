// @vitest-environment node
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { LANGUAGE_IDS, languageOf } from "../src/i18n/languages";
import { type Message, messagesOf, untranslated } from "./interface-texts";
import { ROOT, filesIn, read } from "./visible-text";

type Forms = Partial<Record<Intl.LDMLPluralRule, string>>;
type Catalog = Record<string, string | Forms>;

const DIR = "src/i18n/catalogs";
const catalogs = LANGUAGE_IDS.filter((id) => id !== "en").map((id) => ({
  id,
  catalog: JSON.parse(readFileSync(join(ROOT, DIR, `${id}.json`), "utf8")) as Catalog,
}));

const APP_FILES = filesIn("src", [".ts", ".tsx"]).filter(
  (f) => !/\.test\.tsx?$|^src\/(?:test[/-]|widgets\/|i18n\/index)/.test(f),
);
const messages = APP_FILES.flatMap((f) => messagesOf(f));
const asked = new Map(messages.map((m) => [m.text, m]));

/** What is right in English, whatever the language is. Each has to match something. */
const STAYS_ENGLISH = [
  // Asked of a model, which follows English best.
  /^src\/integrations\/ai\/(?:actions|context)\.ts/,
  // Only a developer meets these errors.
  /^src\/index\.tsx/,
  /^src\/integrations\/ipc-frame\.ts/,
  /visual coverage: /,
  /Unsafe remote path|targets internal state|Unknown cloud provider id/,
  /missing token bundle|These files are not saved|cannot read …/,
  // The log of a build is in the language of TeX.
  /^src\/providers\/compile\/texlive-wasm-/,
  // Saved under this name, and translated where it is shown.
  /^src\/stores\/ai-chat-jsonl\.ts/,
  /Untitled project|(?:LaTeX|Typst) sample|export-project\.ts:\d+  Reviewer/,
  // Names, code, and the words by which CodeMirror finds a translation.
  /  (?:Daylight|Lamplight|Aurora|Paper|FIXME|NOTE|Aa|file:)$/,
  /  \\(?:label|section)\{/,
  /  (?:Go to line|Selection deleted|(?:Unf|F)olded lines|Control character)$/,
];

/** `npm run i18n` brings the catalogs in line: what is new is empty, what is unused goes. */
if (import.meta.env.MODE === "i18n") {
  for (const { id, catalog } of catalogs) {
    const forms = new Intl.PluralRules(id).resolvedOptions().pluralCategories;
    const empty = (m: Message) => (m.plural ? Object.fromEntries(forms.map((f) => [f, ""])) : "");
    const next = Object.fromEntries(
      [...asked]
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([text, m]) => [text, catalog[text] ?? empty(m)]),
    );
    for (const text of Object.keys(catalog)) delete catalog[text];
    Object.assign(catalog, next);
    writeFileSync(join(ROOT, DIR, `${id}.json`), `${JSON.stringify(next, null, 2)}\n`);
  }
}

const names = (text: string): string =>
  [...new Set(text.match(/\{\w+\}|<\/\w+>/g))].sort().join(" ");

/** What is wrong with a translation, in words for whoever edits it on GitHub. */
function problems(id: string, catalog: Catalog, wanted: ReadonlyMap<string, Message>): string[] {
  const found: string[] = [];
  const forms = new Intl.PluralRules(id).resolvedOptions().pluralCategories;
  for (const [text, m] of wanted) {
    const own = catalog[text];
    if (own === undefined || own === "") {
      found.push(`missing: ${JSON.stringify(text)} (${m.file}:${m.line})`);
    } else if ((typeof own === "object") !== m.plural) {
      found.push(`${m.plural ? "needs a text per number" : "needs one text"}: ${JSON.stringify(text)}`);
    } else if (typeof own === "object") {
      const lacks = forms.filter((f) => !own[f]);
      if (lacks.length > 0) found.push(`lacks ${lacks.join(", ")}: ${JSON.stringify(text)}`);
      for (const [form, t] of Object.entries(own)) {
        if (t && names(t) !== names(text)) found.push(`other {names} in "${form}": ${JSON.stringify(text)}`);
      }
    } else if (names(own) !== names(text)) {
      found.push(`other {names} or <tags>: ${JSON.stringify(text)}`);
    }
  }
  for (const text of Object.keys(catalog)) {
    if (!wanted.has(text)) found.push(`no longer used: ${JSON.stringify(text)}`);
  }
  return found;
}

describe("the texts of the interface", () => {
  it("knows what is wrong with a translation", () => {
    const m = (text: string, plural = false): [string, Message] => [text, { file: "a.ts", line: 1, text, plural }];
    const wanted = new Map([m("Open"), m("Saved {name}"), m("{n} files", true), m("Get <a>it</a>")]);
    const bad: Catalog = {
      "Saved {name}": "Uloženo",
      "{n} files": { one: "{n} soubor", other: "souborů" },
      "Get <a>it</a>": "Stáhnout",
      Close: "Zavřít",
    };
    expect(problems("cs", bad, wanted)).toEqual([
      'missing: "Open" (a.ts:1)',
      'other {names} or <tags>: "Saved {name}"',
      'lacks few, many: "{n} files"',
      'other {names} in "other": "{n} files"',
      'other {names} or <tags>: "Get <a>it</a>"',
      'no longer used: "Close"',
    ]);
  });

  it("finds text that is not translated", () => {
    const sample = `import { t } from "~/i18n";
const a = <p title="Two words" class="Not This one">Hello {t("fine")}</p>;
notifyError(t("fine"), "Not fine");
const b = () => (x ? "Also not fine" : "ok");
recordError("scope", "For developers only");
const c = <b>LaTeX</b>;`;
    expect(untranslated("a.tsx", sample).map((l) => l.replace(/^a\.tsx:/, ""))).toEqual([
      "2  Two words",
      "2  Hello",
      "3  Not fine",
      "4  Also not fine",
    ]);
  });

  it("does not use one text for a number and for something else", () => {
    const mixed = messages.filter((m) => asked.get(m.text)!.plural !== m.plural);
    expect(mixed.map((m) => `${m.file}:${m.line}  ${m.text}`)).toEqual([]);
  });

  it.each(catalogs)("are all there in $id", ({ id, catalog }) => {
    expect(asked.size).toBeGreaterThan(200);
    // What a draft lacks shows in English.
    const allowed = languageOf(id).draft ? /^(?:missing|lacks)/ : /^$/;
    expect(problems(id, catalog, asked).filter((p) => !allowed.test(p))).toEqual([]);
  });

  it("are still what Rust says", () => {
    const plain = (text: string) => text.replace(/\$?\{[^}]*\}/g, "{}");
    const said = new Set(
      [...filesIn("src-tauri/src", [".rs"]), ...filesIn("src-tauri/gen/android/app/src/main/java/com/typeward/app", [".kt"])].flatMap((f) =>
        // Comments, characters and raw strings are read as well, for the quotes in them.
        [...read(f).matchAll(/\/\/.*|'(?:\\.|[^'\\])'|r(#*)"[\s\S]*?"\1|"((?:[^"\\]|\\[\s\S])*)"/g)].map((m) =>
          plain((m[2] ?? "").replace(/\\\r?\n\s*/g, "").replace(/\\(["\\])/g, "$1")),
        ),
      ),
    );
    const own = messagesOf("src/i18n/backend.ts");
    expect(own.length).toBeGreaterThan(10);
    expect(own.filter((m) => !said.has(plain(m.text))).map((m) => m.text)).toEqual([]);
  });

  it("are there in the same languages in Rust", () => {
    const ids = [...read("src-tauri/src/language.rs").matchAll(/^    id: "(\w+)",$/gm)];
    expect(ids.map((m) => m[1])).toEqual([...LANGUAGE_IDS]);
  });

  it("have a catalog for every language, and none besides", () => {
    const files = readdirSync(join(ROOT, DIR)).sort();
    expect(files).toEqual(catalogs.map((c) => `${c.id}.json`).sort());
  });

  it("are translated where they are shown", () => {
    const english = APP_FILES.flatMap((f) => untranslated(f, read(f)));
    expect(english.filter((hit) => !STAYS_ENGLISH.some((p) => p.test(hit)))).toEqual([]);
    expect(STAYS_ENGLISH.filter((p) => !english.some((hit) => p.test(hit)))).toEqual([]);
  });
});
