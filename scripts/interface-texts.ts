import { read, walkTypeScript } from "./visible-text";

/** What the code asks the catalogs for, and what it shows without asking. */

export interface Message {
  file: string;
  line: number;
  text: string;
  /** `tn`: a translation has a form for every kind of number. */
  plural: boolean;
}

interface Node {
  type: string;
  start: number;
  [key: string]: unknown;
}

const lineAt = (source: string, offset: number): number =>
  source.slice(0, offset).split("\n").length;

/** The function, with the place of the text among its arguments. */
const TEXT_AT: Record<string, number> = { t: 0, msg: 0, rich: 0, tn: 2 };

const calledName = (node: Node): string => {
  const callee = node.callee as { name?: string; property?: { name?: string } };
  return callee.name ?? callee.property?.name ?? "";
};
const importsTexts = (source: string): boolean => /from "(?:~\/i18n|\.\/index)"/.test(source);

export function messagesOf(file: string, source = read(file)): Message[] {
  const found: Message[] = [];
  if (!importsTexts(source)) return found;
  walkTypeScript(file, source, (node) => {
    if (node.type !== "CallExpression") return;
    const name = calledName(node as unknown as Node);
    if (!(name in TEXT_AT)) return;
    const arg = (node.arguments as Node[])[TEXT_AT[name]];
    if (arg?.type !== "Literal" || typeof arg.value !== "string") return;
    if (arg.value) {
      found.push({ file, line: lineAt(source, node.start), text: arg.value, plural: name === "tn" });
    }
  });
  return found;
}

/** Attributes and fields of objects that hold a text for the user. */
const TEXT_NAMES =
  /^(?:label|title|subtitle|hint|description|placeholder|note|fallback|heading|message|summary|okLabel|cancelLabel|confirmLabel|use|reason|alt|unavailable|aria-(?:label|description|roledescription|valuetext)|(?:added|removed)Label)$/;
/** The functions that show what they are given, or throw it at somebody who does. */
const SHOWS =
  /^(?:notify(?:Error|Info|Success|Choice)|ask|confirm|message|Error|withShortcut|set(?:Error|Err|Summary|Success|ActionError|ImportError|ListErr|ChatError))$/;
const PASSES_ON = [
  "ConditionalExpression",
  "LogicalExpression",
  "ParenthesizedExpression",
  "TemplateLiteral",
  "JSXExpressionContainer",
  "TSAsExpression",
];

/** Names and signs that are the same in every language. */
const SAME_EVERYWHERE =
  /^(?:(?:pdf|Xe|Lua)?LaTeX(?:mk)?|latexmk|Typst|Tectonic|TeX Live|BibTeX|Biber|SyncTeX|PDF|HTML|AI|TODO|DOI|arXiv|Zotero|Mendeley|WebDAV|Ollama|Claude|Gemini|ChatGPT|Markdown|Vim|Emacs|Typeward|GitHub|Overleaf|UTF-8|[KM]B|px|esc|%)$/;

/** Where a sentence may stand that nobody but a developer or a program reads. */
const NOT_SHOWN = /^(?:t|tr|tn|rich|msg|recordError|warn|error|log|debug|invoke|matches|closest|querySelector(?:All)?)$/;
const isSentence = (text: string): boolean =>
  /^\p{Lu}[\p{L}'’]*,? (?:.* )?\p{L}{2,}/u.test(text) && !/^(?:Bearer|Mod)\b/.test(text);

/** Text that reaches the screen in English whatever the language is. */
export function untranslated(file: string, source = read(file)): string[] {
  const found: string[] = [];
  const parents = new Map<Node, Node | undefined>();
  const isForNobody = (node: Node): boolean => {
    let around = parents.get(node);
    while (around && PASSES_ON.includes(around.type)) around = parents.get(around);
    if (around?.type === "CallExpression") return NOT_SHOWN.test(calledName(around));
    if (around?.type === "BinaryExpression") return around.operator !== "+";
    return (
      around?.type === "JSXAttribute" &&
      /^(?:class|style|d)$/.test((around.name as { name: string }).name)
    );
  };
  const isShown = (node: Node): boolean => {
    let inner = node;
    let around = parents.get(node);
    while (around && PASSES_ON.includes(around.type)) {
      if (around.type === "ConditionalExpression" && around.test === inner) return false;
      inner = around;
      around = parents.get(around);
    }
    if (!around) return false;
    if (around.type === "JSXElement" || around.type === "JSXFragment") return true;
    if (around.type === "JSXAttribute") return TEXT_NAMES.test((around.name as { name: string }).name);
    if (around.type === "Property") {
      const key = around.key as { name?: string; value?: string };
      return around.value === inner && TEXT_NAMES.test(key.name ?? key.value ?? "");
    }
    return (
      (around.type === "CallExpression" || around.type === "NewExpression") &&
      around.callee !== inner &&
      SHOWS.test(calledName(around))
    );
  };
  walkTypeScript(file, source, (node, parent) => {
    parents.set(node as unknown as Node, parent as unknown as Node | undefined);
    const text =
      node.type === "JSXText"
        ? (node.value as string)
        : node.type === "Literal" && typeof node.value === "string"
          ? node.value
          : node.type === "TemplateLiteral"
            ? (node.quasis as { value: { cooked: string } }[]).map((q) => q.value.cooked).join("…")
            : "";
    const plain = text.replace(/\s+/g, " ").trim();
    if (!/\p{L}{2}/u.test(plain) || SAME_EVERYWHERE.test(plain)) return;
    // The name of a file, a class or an id.
    if (node.type !== "JSXText" && /^[a-z][\w./:-]*$/.test(plain)) return;
    const own = node as unknown as Node;
    if (node.type === "JSXText" || isShown(own) || (isSentence(plain) && !isForNobody(own))) {
      found.push(`${file}:${lineAt(source, node.start)}  ${plain.slice(0, 120)}`);
    }
  });
  return found;
}
