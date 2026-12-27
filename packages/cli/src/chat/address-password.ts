import { regExpMatchAll, regExpReplace, regExpTest } from "../own-fields.js";

/**
 * The password in an address, such as `postgres://user:password@host/db` or `redis://:password@host`. Who and where stay to be read. It
 * ends at the last `@` before the path, because a password can have one, and never goes on over a quotation mark.
 */
const PASSWORD =
  /\b([a-z](?<!\b[a-z][a-z0-9+.-]*?\b[a-z])[a-z0-9+.-]*:\/\/[^\s/@:?#"'<>\\]*):([^\s/?#"'<>\\]+)@/gi;
/** The same where a sign stands in it that an address has only in its path, as people paste it: `user:a/b@host`. A port is no password. */
const PASSWORD_AS_TYPED =
  /\b([a-z](?<!\b[a-z][a-z0-9+.-]*?\b[a-z])[a-z0-9+.-]*:\/\/[^\s/@:?#"'<>\\[]*):(?!\d{1,5}(?:[/?#\s]|$))([^\s"']{1,300})@/gi;
/** What only stands for a password: a variable, a place to fill in, or a mark that hides one already. */
const STANDS_FOR_ONE =
  /^(?:\$\{?\w+\}?|\$\(\w+\)|%\w+%|\{+\w+\}+|<[^<>]*>|\*+|\[redacted[^\]]*\])$/iu;
/** The commands behind which a server's address stands. */
const SERVER_LINE = /^\s*\/(?:mcp|connect)\s/iu;
const HIDDEN = "[redacted]";

type Place = readonly [from: number, to: number];

/** `text` with a mark in the place of each password that stands in an address. */
export const withoutAddressPasswords = (text: string): string =>
  regExpReplace(text, PASSWORD, (whole: string, before: string, password: string) =>
    regExpTest(STANDS_FOR_ONE, password) ? whole : `${before}:${HIDDEN}@`,
  );

/** Where the passwords stand in the addresses of `line`, which is one that connects a server, or a word of it. */
export function passwordPlaces(line: string): readonly Place[] {
  if (!line.includes("://")) return [];
  const found: { readonly from: number; readonly to: number; readonly password: string }[] = [];
  for (const pattern of [PASSWORD, PASSWORD_AS_TYPED])
    for (const { index, 1: before = "", 2: password = "" } of regExpMatchAll(line, pattern)) {
      const from = index + before.length + 1;
      const to = from + password.length;
      if (!found.some((one) => from < one.to && to > one.from)) found.push({ from, to, password });
    }
  return found
    .filter(({ password }) => !regExpTest(STANDS_FOR_ONE, password))
    .map(({ from, to }): Place => [from, to])
    .sort(([a], [b]) => a - b);
}

/** The same for a line that somebody typed: no place in one that connects no server. */
export const serverPasswordPlaces = (typed: string): readonly Place[] =>
  regExpTest(SERVER_LINE, typed) ? passwordPlaces(typed) : [];

/** A typed line as it is shown and kept: of a server's address only the password is hidden. Any other text stays as it is. */
export const withoutServerPasswords = (typed: string): string =>
  regExpTest(SERVER_LINE, typed) ? withoutPasswords(typed) : typed;

/** What Omega says of a server, or a word of its line, with a mark in the place of each password. */
export function withoutPasswords(line: string): string {
  let out = "";
  let at = 0;
  for (const [from, to] of passwordPlaces(line)) {
    out += line.slice(at, from) + HIDDEN;
    at = to;
  }
  return out + line.slice(at);
}

/** Whether an address has the mark where its password was: such a line came back from the history. */
export const hasHiddenPassword = (word: string): boolean =>
  regExpTest(/:\/\/[^\s/@]*:\[redacted\]@/u, word);
