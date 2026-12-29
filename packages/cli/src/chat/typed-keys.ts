import { redactSecretValuesInText, SECRET_VALUE_PATTERNS } from "@omega/core";
import { regExpExec, regExpMatchAll, regExpTest } from "../own-fields.js";
import { KEY_BEHIND_A_WORD } from "../secret-key-starts.js";
import { alsoHide, namedPlaces, shownBeginning } from "./hidden-keys.js";
import { keyStart, pastedPlaces, rememberPasted } from "./hidden-keys.js";
import { serverPasswordPlaces, withoutServerPasswords } from "./address-password.js";
import { carriesKey } from "./key-in-address.js";

/** Texts in which no key stands by its form, which hangs on the text alone. What was pasted or named since is asked every time. */
export type WithoutKeys = ReadonlySet<string>;
/** Only while {@link withLookedAt} runs. */
let lookedAt: WithoutKeys | undefined;

/** So many texts are kept of one look, and so many characters: what is left is looked at when somebody asks. */
export const MOST_TEXTS_AHEAD = 10_000;
export const MOST_CHARS_AHEAD = 8 * 1024 * 1024;

/**
 * Looks at `texts` before somebody asks {@link holdsKey} about all of them at once: a few ms at a time, with `turn` between, so that keys are read
 * meanwhile. What it found is the caller's alone: nothing of it stays here, also when `turn` fails.
 */
export async function lookForKeysAhead(texts: Iterable<string>, turn: () => Promise<void>): Promise<WithoutKeys> {
  const found = new Set<string>(); let chars = 0, since = performance.now();
  for (const text of texts) {
    if (found.size >= MOST_TEXTS_AHEAD || (chars += text.length) > MOST_CHARS_AHEAD) break;
    if (redactSecretValuesInText(text) === text) found.add(text);
    if (performance.now() - since < 4) continue;
    await turn();
    since = performance.now();
  }
  return found;
}

/** `work`, which does not look again at what was looked at before it. It forgets that in any case. */
export function withLookedAt<Result>(found: WithoutKeys | undefined, work: () => Result): Result {
  const before = lookedAt;
  lookedAt = found;
  try { return work(); } finally { lookedAt = before; }
}

/**
 * Whether a key stands in `text` that somebody typed or pasted. `@omega/core` decides what a key is, by the same rule that
 * masks what is stored: a known beginning with a long body behind it, never a word that is only long or random. So a commit
 * number, an id or a file name is no key here. A long value is one where its name says so (`aws_secret_access_key=…`).
 */
export const holdsKey = (text: string): boolean =>
  (lookedAt?.has(text) !== true && redactSecretValuesInText(text) !== text) ||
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

/**
 * `sk-••••9f2c`: enough to know which key it is, and too little to use it. With the dots of the message box, which nobody writes in a
 * sentence: so it is known again whoever made the key, without a list of makers.
 */
const shortKey = (key: string): string =>
  `${shownBeginning(key, key)}••••${key.startsWith("-----") ? "" : key.slice(-4)}`;

/** The short form of a key in a text that was stored, also the one of versions before 1.15.0, `sk-ant-…9f2c`. */
export const SHORT_KEYS =
  /(?:(?<![\w+/.-])[\w+/.-]{1,3}•{4}(?:[\w+/=.-]{4})?|\b(?:[A-Za-z][\w.-]{0,15}[-_.]|AIza|AKIA|ASIA|ABSK|eyJ.)…[\w+/=.-]{4}|-----BEGIN …)/gu;

/** `text` as it is shown and stored: of a key only its beginning and its end. */
export function withShortKeys(typed: string): string {
  const text = withoutServerPasswords(typed);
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
    : withShortKeys(withoutKeyLines(text));
}

/**
 * `text` without a key that was only put there: at the end of a line, or straight beside a word. In the middle of a sentence it is a part of
 * what is said, and its short form stays. A line that held nothing else goes with it.
 */
function withoutKeyLines(text: string): string {
  const isWord = (sign: string | undefined): boolean =>
    sign !== undefined && regExpTest(/[\p{L}\p{N}_]/u, sign);
  let out = "";
  let from = 0;
  for (const [start, whole] of placesOf(text)) {
    const end = start + keyToUse(text.slice(start, whole)).length;
    const next = text.indexOf("\n", end);
    const behind = text.slice(end, next < 0 ? text.length : next);
    const before = text[start - 1];
    const isAtEnd = behind.trim() === "" && (before === undefined || regExpTest(/\s/u, before)); // not behind `NAME=`
    if (!isAtEnd && !isWord(before) && !isWord(text[end])) continue;
    out += text.slice(from, start);
    from = end;
    if (behind.trim() !== "") continue;
    // Step by step: a pattern for the blanks at the end takes seconds for a long text with many of them.
    let last = out.length;
    while (last > 0 && (out[last - 1] === " " || out[last - 1] === "\t")) last -= 1;
    out = out.slice(0, last);
    from += behind.length;
    if (out === "" || out.endsWith("\n")) from = Math.min(from + 1, text.length);
  }
  out += text.slice(from);
  return from === text.length ? out.replace(/\n$/u, "") : out;
}

/** Whether a key or a server's password stands in what is written in the message box, or a key in what was pasted there. */
export const draftHoldsKey = (draft: {
  readonly text: string;
  readonly held?: string | undefined;
  readonly pastes: readonly { readonly payload: string }[];
}): boolean =>
  [draft.text, draft.held ?? "", ...draft.pastes.map(({ payload }) => payload)].some(holdsKey) ||
  serverPasswordPlaces(draft.text).length > 0;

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
const WHOLE_KEYS = [
  String.raw`sk-ant-[a-z]{3,8}\d\d-[\w-]{93}AA`,
  ...[20, 58, 74].map(
    (n) => String.raw`sk-(?:(?:proj|svcacct|admin)-)?[\w-]{${n}}T3BlbkFJ[\w-]{${n}}`,
  ),
  String.raw`sk-or-v1-[0-9a-f]{64}|AIza[\w-]{35}|gsk_[A-Za-z0-9]{52}|xai-[A-Za-z0-9]{80}|hf_[A-Za-z0-9]{34}`,
  String.raw`gh[pousr]_[A-Za-z0-9]{36}|github_pat_\w{82}`,
].join("|");
const WHOLE_KEY = new RegExp(`^(?:${WHOLE_KEYS})$`, "u");
const WHOLE_IN_FRONT = new RegExp(`^(?:${WHOLE_KEYS})`, "u");
/** `key` without a word that was glued to its end, where the form shows how long it is. All of it stays hidden: only what signs in is cut. */
export const keyToUse = (key: string): string => regExpExec(WHOLE_IN_FRONT, key)?.[0] ?? key;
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
  // A whole key with a word glued to its end: the patterns take no such key where its form has a length of its own. All of it is hidden,
  // since it can be a longer one of somebody else; what signs in is cut (keyToUse).
  for (const word of lines.split(/\s+/u)) {
    const start = keyStart(word);
    const run = start < 0 ? "" : (regExpExec(/^[\w-]+/u, word.slice(start))?.[0] ?? "");
    if (regExpTest(WHOLE_IN_FRONT, run)) rememberPasted(run);
  }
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
