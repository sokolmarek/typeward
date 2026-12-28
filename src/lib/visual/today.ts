/** Names babel and polyglossia use that are not the English name of the language. */
const OTHER_NAMES: Record<string, string> = {
  austrian: "de-AT",
  brazil: "pt-BR",
  brazilian: "pt-BR",
  british: "en-GB",
  francais: "fr",
  magyar: "hu",
  naustrian: "de-AT",
  ngerman: "de",
  norsk: "nb",
  nswissgerman: "de-CH",
  nynorsk: "nn",
  portuges: "pt-PT",
  portuguese: "pt-PT",
  swissgerman: "de-CH",
  UKenglish: "en-GB",
  ukenglish: "en-GB",
};
const BY_ENGLISH_NAME =
  "af be bg bs ca cs cy da de el es et eu fi fr ga gl hr hu id is it lt lv mk nl pl ro ru sk sl sq sv tr uk".split(
    " ",
  );
let byName: Map<string, string> | null = null;

function tagOf(name: string): string | undefined {
  if (!byName) {
    const english = new Intl.DisplayNames("en", { type: "language" });
    byName = new Map(BY_ENGLISH_NAME.map((tag) => [english.of(tag)!.toLowerCase(), tag]));
  }
  return OTHER_NAMES[name] ?? byName.get(name);
}

const LANGUAGE =
  /\\usepackage\s*\[([^\]]*)\]\s*\{babel\}|\\set(?:main|default)language\s*(?:\[[^\]]*\])?\s*\{([^}]*)\}/g;

/** `\today` as the document prints it: "August 1, 2026", or "1. srpna 2026" in a
 *  Czech one. */
export function today(preamble: string, date = new Date()): string {
  let tag = "en-US";
  for (const [, options, main] of preamble.replace(/(^|[^\\])%.*/g, "$1").matchAll(LANGUAGE)) {
    const names = (options ?? main).split(",").map((name) => name.trim());
    // The last one is the language of the document, unless one is called main.
    const chosen = names.find((name) => /^main\s*=/.test(name))?.replace(/^main\s*=\s*/, "");
    tag = tagOf(chosen ?? names.at(-1)!) ?? tag;
  }
  return date.toLocaleDateString(tag, { year: "numeric", month: "long", day: "numeric" });
}
