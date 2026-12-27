import { redactSecretValuesInText, SECRET_VALUE_PATTERNS } from "@omega/core";
import { regExpExec, regExpMatchAll, regExpTest } from "../own-fields.js";
import { KEY_BEHIND_A_WORD } from "../secret-key-starts.js";
import { alsoHide, BEGINNING, namedPlaces } from "./hidden-keys.js";
import { keyStart, pastedPlaces, rememberPasted } from "./hidden-keys.js";
import { carriesKey } from "./key-in-address.js";

/**
 * Whether a key stands in `text` that somebody typed or pasted. `@omega/core` decides what a key is, by the same rule that
 * masks what is stored: a known beginning with a long body behind it, never a word that is only long or random. So a commit
 * number, an id or a file name is no key here. A long value is one where its name says so (`aws_secret_access_key=…`).
 */
export const holdsKey = (text: string): boolean =>
  redactSecretValuesInText(text) !== text ||
  namedPlaces(text).length > 0 ||
  pastedPlaces(text).places.length > 0;

const OF_CORE = SECRET_VALUE_PATTERNS.map(({ source }) => new RegExp(source, "g"));
const PATTERNS = [...OF_CORE, new RegExp(KEY_BEHIND_A_WORD, "g")];
/** The same inside a word, for a key behind a line break or a sign as code writes it, `\\nsk-…`. */
const INSIDE_A_WORD = OF_CORE.map(({ source }) => new RegExp(source.replace(/^\\b/u, ""), "g"));

type Place = readonly [from: number, to: number];

/** Where the keys stand: those that were pasted, sign for sign, and what the patterns find beside them. */
function placesOf(text: string): readonly Place[] {
  const { places, rest } = pastedPlaces(text);
  if (places.length === 0) return placesByForm(text);
  return holdsKey(rest)
    ? [...places, ...placesByForm(rest)].sort(([a], [b]) => a - b)
    : [...places].sort(([a], [b]) => a - b);
}

/** Two patterns can each find a part of the same key: together they are one. */
function placesByForm(text: string, patterns = PATTERNS): readonly Place[] {
  const found = patterns
    .flatMap((pattern) =>
      regExpMatchAll(text, pattern).map(({ index, 0: key }): [number, number] => [
        index,
        index + key.length,
      ]),
    )
    .concat(namedPlaces(text).map(([from, to]): [number, number] => [from, to]))
    .sort(([a], [b]) => a - b);
  const places: [number, number][] = [];
  for (const [from, to] of found) {
    const last = places.at(-1);
    if (last !== undefined && from < last[1]) last[1] = Math.max(last[1], to);
    else places.push([from, to]);
  }
  const areAll = patterns === INSIDE_A_WORD || !holdsKey(around(text, places, () => " "));
  return areAll ? places : placesByForm(text, INSIDE_A_WORD);
}

/** `text` with something else in the place of each key. */
function around(text: string, places: readonly Place[], write: (key: string) => string): string {
  let out = "";
  let from = 0;
  for (const [start, end] of places) {
    out += text.slice(from, start) + write(text.slice(start, end));
    from = end;
  }
  return out + text.slice(from);
}

/** The keys in `text`, each one once. */
export function keysIn(text: string): readonly string[] {
  if (!holdsKey(text)) return [];
  return [...new Set(placesOf(text).map(([from, to]) => text.slice(from, to)))];
}

/** `sk-ant-…9f2c`: enough to know which key it is, and too little to use it. Without a known beginning, the first four characters. */
function shortKey(key: string): string {
  const beginning = regExpExec(BEGINNING, key)?.[0] ?? key.slice(0, 4);
  return `${beginning}…${beginning.startsWith("-----") ? "" : key.slice(-4)}`;
}

/** The short form of a key in a text that was stored. */
export const SHORT_KEYS =
  /(?:\b(?:[A-Za-z][\w.-]{0,15}[-_.]|AIza|AKIA|ASIA|ABSK|eyJ.)…[\w+/=.-]{4}|-----BEGIN …)/gu;

/** `text` as it is shown and stored: of a key only its beginning and its end. */
export function withShortKeys(text: string): string {
  return holdsKey(text) ? redactSecretValuesInText(around(text, placesOf(text), shortKey)) : text;
}

const ONLY_A_KEY =
  /^\s*(?:(?:export\s+|set\s+|\$env:)?[A-Z][A-Z0-9_]*\s*[=:])?\s*(?:Bearer\s+)?["'`]*\s*;?\s*$/iu;

/** A message whose key went elsewhere: nothing is left when it was only the key, else its words with the short form. */
export function restOfMessage(text: string): string {
  const others = around(text, placesOf(text), () => "");
  // Many blanks beside each other say no more than one, and would take the pattern minutes.
  return regExpTest(ONLY_A_KEY, others.replace(/\s+/gu, " "))
    ? ""
    : withShortKeys(text);
}

/** Whether a key stands in what is written in the message box, or in what was pasted there. */
export const draftHoldsKey = (draft: {
  readonly text: string;
  readonly held?: string | undefined;
  readonly pastes: readonly { readonly payload: string }[];
}): boolean =>
  [draft.text, draft.held ?? "", ...draft.pastes.map(({ payload }) => payload)].some(holdsKey);

/** So long a paste stands in the box as one line of its own (`[Pasted text …]`), so nothing is glued to a key in it. */
const LONGEST = 4_000;
/**
 * As the keys look whose makers give them no form (Mistral, Cohere, Azure, Together): 32 letters and digits or more in one piece. Not a
 * commit, a number in capitals (IBAN, ULID), an address of a chain (`0x…`) or a public key (`AAAA…`).
 */
const WITHOUT_FORM = /^(?![0-9a-f]{40}$|0x|AAAA)(?=.*\d)(?=.*[a-z])[A-Za-z0-9+/]{32,}={0,2}$/u;

/** One key by its form, and nothing else. */
function isOneKey(text: string): boolean {
  if (redactSecretValuesInText(text) === text) return false;
  const [first] = placesByForm(text);
  return first !== undefined && first[0] === 0 && first[1] === text.length;
}

/** The forms that have a length of their own. Only they show that a key is whole, and so that two lines are one key. */
const WHOLE_KEY = new RegExp(
  `^(?:${[
    String.raw`sk-ant-[a-z]{3,8}\d\d-[\w-]{93}AA`,
    ...[20, 58, 74].map(
      (n) => String.raw`sk-(?:(?:proj|svcacct|admin)-)?[\w-]{${n}}T3BlbkFJ[\w-]{${n}}`,
    ),
    String.raw`sk-or-v1-[0-9a-f]{64}|AIza[\w-]{35}|gsk_[A-Za-z0-9]{52}|xai-[A-Za-z0-9]{80}|hf_[A-Za-z0-9]{34}`,
    String.raw`gh[pousr]_[A-Za-z0-9]{36}|github_pat_\w{82}`,
  ].join("|")})$`,
  "u",
);
export const isWholeKey = (text: string): boolean => regExpTest(WHOLE_KEY, text);

/** A line that can be the rest of a key: no word, no key of its own, and no number that a page shows beside a key. */
const goesOn = (line: string): boolean =>
  regExpTest(/^(?=.*(?:\d|[a-z][A-Z]))[\w-]+$/u, line) &&
  !regExpTest(/^(?:proj|org|user|asst|acct|req|sess)[-_]/u, line) &&
  keyStart(line) !== 0;

/**
 * A key that was copied out of a narrow window goes on in the next line. Its form shows when it is whole. Where it does not, the lines are
 * hidden and asked about together, but nobody can say which of them are the key: then there is no signing in (askAboutKeys).
 */
function keepBrokenKeys(text: string): void {
  const rows = text.split("\n");
  for (let at = 0; at < rows.length - 1; at += 1) {
    const row = rows[at]!.trimEnd();
    const word = Math.max(row.lastIndexOf(" "), row.lastIndexOf("\t")) + 1;
    const start = keyStart(row.slice(word) + rows[at + 1]!.trim());
    if (start < 0 || word + start >= row.length) continue;
    const from = word + start;
    const pieces = [row.slice(from)];
    let last = at;
    while (!isWholeKey(pieces.join("")) && goesOn((rows[last + 1] ?? "").trim())) {
      last += 1;
      pieces.push(rows[last]!.trim());
    }
    const key = pieces.join("");
    if (last === at || !isOneKey(key)) continue;
    rememberPasted(
      rows
        .slice(at, last + 1)
        .join("\n")
        .slice(from)
        .trimEnd(),
    );
    // When a part of it is taken out by hand, the rest is still a part of a key. Only the first line is one for sure where the end is not.
    for (const piece of isWholeKey(key) ? pieces : pieces.slice(0, 1))
      if (piece.length >= 16) rememberPasted(piece);
    at = last;
  }
}

/**
 * Keeps the keys in `text`, which came into the box in one go. `isKeyAwaited`: a key was refused, and no message has gone out since. Then a
 * long value that may be a key is taken for one, though its maker gives it no form of its own: a question too many costs one key press,
 * and without it the key goes to the model.
 */
export function keepPastedKeys(text: string, isKeyAwaited = false): void {
  if (text.length > LONGEST) return;
  const lines = text.replace(/\r\n?/gu, "\n").trim();
  keepBrokenKeys(lines);
  // By its form alone: what was kept before can be a part of this key.
  for (const [from, to] of placesByForm(lines))
    if (isOneKey(lines.slice(from, to))) rememberPasted(lines.slice(from, to));
  if (!isKeyAwaited) return;
  for (const word of lines.split(/\s+/u)) {
    const value = word.replace(/^["'`(<[]+|["'`)>\],;:.!?]+$/gu, "");
    if (!holdsKey(word) && regExpTest(WITHOUT_FORM, value) && carriesKey(value))
      rememberPasted(value);
  }
}

alsoHide((text) => (holdsKey(text) ? placesOf(text) : []));
