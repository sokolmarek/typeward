import { type Msg, type Values, language, msg, tr } from "./index";

/**
 * Messages that Rust writes, in its own words. An error crosses the bridge as
 * one English line, which the code compares and the log keeps, so it is
 * translated only where it is shown. A message that is missing here is shown
 * in English. scripts/i18n.test.ts checks that Rust still says each of them.
 */
const MESSAGES: Msg[] = [
  msg("Typeward ran into an internal error. Try again, and restart the app if it keeps happening."),
  msg("path is outside the configured projects root: {path}"),
  msg("destination already exists: {path}"),
  msg("source does not exist: {path}"),
  msg("cannot move a folder into itself"),
  msg("source is already in that folder"),
  msg("too many files in one import (max {count})"),
  msg("project already exists at {path}"),
  msg("no .tex or .typ entry file found in folder"),
  msg("network error: {reason}"),
  msg("server returned {status}: {detail}"),
  msg("no git identity configured; set user.name and user.email in your git config"),
  msg("This project has uncommitted changes: {files}. Commit or discard them, then pull again."),
  msg('There is no branch named "{name}".'),
  msg('There is already a branch named "{name}".'),
  msg("The remote has commits you do not have yet. Pull first, then push again."),
  msg("The remote refused the push: {reason}"),
  msg("could not download {spec}: the server answered {status}"),
  msg("could not unpack {spec}: {reason}"),
  msg("it is too large"),
];

interface Pattern {
  message: Msg;
  names: string[];
  matches: RegExp;
}

let patterns: Pattern[] | undefined;
const all = (): Pattern[] =>
  (patterns ??= MESSAGES.map((message) => {
    const names: string[] = [];
    const source = message.split(/(\{\w+\})/).map((part, i) => {
      if (i % 2 === 0) return part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      names.push(part.slice(1, -1));
      return "([\\s\\S]+?)";
    });
    return { message, names, matches: new RegExp(`^${source.join("")}$`) };
  }));

/** What Rust said, in the language of the user. The values may be messages too. */
export function fromBackend(text: string): string {
  if (language() === "en") return text;
  for (const { message, names, matches } of all()) {
    const found = matches.exec(text);
    if (!found) continue;
    const values: Values = {};
    names.forEach((name, i) => (values[name] = fromBackend(found[i + 1])));
    return tr(message, values);
  }
  return text;
}
