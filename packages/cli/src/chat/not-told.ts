/**
 * What on a new page would lead people to a stranger: a mail address, a phone number, a street or a postcode that stands neither in the person's
 * words nor in anything that was read in the chat. A model likes to fill such a gap, and nobody notices before the page is public. Prices, hours
 * and names are not looked for: a made-up "bike stand in front of the house" has no mark by which a program could know it.
 */
import type { Message } from "@omega/core";
import { ownField } from "../own-fields.js";

const MAIL = /[\p{L}\p{N}._%+-]{1,64}@(?:[\p{L}\p{N}-]{1,63}\.){1,4}\p{L}{2,24}/gu;
/** Kept free for examples: nobody gets such a mail. */
const FOR_EXAMPLES = /@(?:[^@]*\.)?(?:example\.\w+|example|test|invalid|localhost)$/iu;

/** `+49 761 123456`, `0761 / 12 34 56`, `(555) 123-4567`. */
const PHONE =
  /(?<![\p{L}\p{N}.,:-])(?:\+\d{1,3}|\(?0\d|\(\d{3}\)|\d{3}[-.](?=\d{3}[-.]\d{4}))[\d ()/.-]{5,20}\d(?![\p{L}\p{N}:])/gu;
/** A day, or the hours of a shop, written with dots. */
const DAY_OR_HOURS =
  /^\d{1,2}[./-]\d{1,2}[./-]\d{2,4}$|^\d{1,2}[.]\d{2} ?[-–] ?\d{1,2}[.]\d{2}$|^0\.\d+$/u;
/** Numbers that belong to nobody, for films and examples. */
const FOR_FILMS = /555-?01\d\d$/u;

const TOWN = String.raw`\p{Lu}[\p{L}'’-]{2,30}`;
const STREETS: readonly RegExp[] = [
  /\p{Lu}[\p{L}-]{2,30}(?:stra(?:ß|ss)e|str\.|weg|gasse|platz|allee|ring|damm|ufer)\s\d{1,4}\s?[a-z]?(?![\p{L}\p{N}])/gu,
  /(?<![\p{L}\p{N}])\d{1,5}\s(?:\p{Lu}[\p{L}'’.-]{1,20}\s){1,3}(?:Street|St|Road|Rd|Avenue|Ave|Lane|Ln|Drive|Dr|Boulevard|Blvd|Square)(?![\p{L}\p{N}])/gu,
  /(?<![\p{L}\p{N}])\d{1,4}(?:\s(?:bis|ter))?,?\s(?:rue|avenue|boulevard|place|chemin|quai)\s[\p{L}'’ -]{3,40}/gu,
  /(?<![\p{L}\p{N}])(?:Calle|Avenida|Plaza|Paseo|Via|Viale|Piazza|Corso)\s[\p{L}'’ ]{2,30},?\s\d{1,4}(?![\p{L}\p{N}])/gu,
];
/** `79100 Freiburg`, `Springfield, IL 62704`, `London SW1A 1AA`. A round number is an amount. */
const POSTCODES: readonly RegExp[] = [
  new RegExp(String.raw`(?<![\p{L}\p{N}.,])(?!\d{2}000)\d{5}\s${TOWN}`, "gu"),
  new RegExp(String.raw`${TOWN},\s[A-Z]{2}\s\d{5}(?!\d)`, "gu"),
  new RegExp(String.raw`${TOWN},?\s[A-Z]{1,2}\d[A-Z\d]?\s\d[A-Z]{2}(?![\p{L}\p{N}])`, "gu"),
];

/** Letters and digits only, one way of writing for a street. */
const plain = (text: string): string =>
  text
    .normalize("NFKC")
    .toLowerCase()
    .replaceAll("ß", "ss")
    .replace(/str\./gu, "strasse")
    .replace(/[^\p{L}\p{N}]+/gu, "");
const digitsOf = (text: string): string => text.replace(/\D+/gu, "");
/** The digits of a phone number stand together, however it is written. */
const joined = (text: string): string => text.replace(/(?<=\d)[ ()/.-]+(?=\d)/gu, "");
/** The end of a number is the same with the code of the country and without it. */
const END_OF_A_NUMBER = 6;

const LONGEST = 200_000;

/** What a reader could follow on the page and what stands nowhere in `told`, each once, in the order of the page. */
export function notTold(page: string, told: readonly string[]): readonly string[] {
  const words = page.slice(0, LONGEST).replace(/[^\S\n]+/gu, " ");
  const found: { readonly at: number; readonly text: string; readonly isKnown: () => boolean }[] =
    [];
  const all = (pattern: RegExp): RegExpStringIterator<RegExpExecArray> => words.matchAll(pattern);
  const known = { words: "", numbers: "" };
  for (const text of told) {
    known.words += ` ${plain(text)}`;
    known.numbers += ` ${joined(text)}`;
  }
  for (const { 0: text, index } of all(MAIL))
    if (!FOR_EXAMPLES.test(text))
      found.push({ at: index, text, isKnown: () => known.words.includes(plain(text)) });
  for (const { 0: match, index } of all(PHONE)) {
    const text = match.trim();
    const digits = digitsOf(text);
    if (digits.length < 7 || digits.length > 15 || DAY_OR_HOURS.test(text)) continue;
    if (FOR_FILMS.test(text)) continue;
    found.push({
      at: index,
      text,
      isKnown: () => known.numbers.includes(digits.slice(-END_OF_A_NUMBER)),
    });
  }
  for (const { 0: text, index } of STREETS.flatMap((street) => [...all(street)]))
    found.push({ at: index, text, isKnown: () => known.words.includes(plain(text)) });
  for (const { 0: text, index } of POSTCODES.flatMap((code) => [...all(code)])) {
    const code = text.match(/\d{5}|[A-Z]{1,2}\d[A-Z\d]? \d[A-Z]{2}/u)?.[0] ?? text;
    const town = text.match(new RegExp(TOWN, "u"))?.[0] ?? "";
    // `15300 Besucher` is no place: one that the person named is, and one behind a street.
    const isPlace =
      known.words.includes(plain(town)) ||
      STREETS.some((street) => words.slice(Math.max(0, index - 60), index).match(street) !== null);
    if (isPlace) found.push({ at: index, text, isKnown: () => known.words.includes(plain(code)) });
  }
  const seen = new Set<string>();
  return found
    .sort((one, other) => one.at - other.at)
    .flatMap(({ text, isKnown }) => {
      const key = plain(text);
      if (seen.has(key) || isKnown()) return [];
      seen.add(key);
      return [text.trim()];
    });
}

const AT_MOST = 6;

/** The line below the answer. */
export function notToldLine(facts: readonly string[]): string {
  const more = facts.length - AT_MOST;
  return `Not in your words, please check before you publish: ${facts.slice(0, AT_MOST).join(", ")}${more > 0 ? ` and ${more} more` : ""}.`;
}

/**
 * Everything in a conversation that is not the model's own: what the person typed, their rules, and what was read. What Omega wrote does not
 * count, nor a look at a page that it made (`isOwn`): there the model would read its own words again.
 */
export function toldIn(
  messages: readonly Message[],
  isOwn: (call: { readonly name: string; readonly arguments: unknown }) => boolean,
): readonly string[] {
  const own = new Set<string>();
  for (const { toolCalls } of messages)
    for (const call of toolCalls ?? []) if (WRITES.has(call.name) || isOwn(call)) own.add(call.id);
  return messages.flatMap(({ role, content, toolCallId, metadata }) => {
    if (role === "assistant" || (toolCallId !== undefined && own.has(toolCallId))) return [];
    if (metadata !== undefined && ownField(metadata, "runtimeContinuation") !== undefined)
      return [];
    return [typeof content === "string" ? content : JSON.stringify(content)];
  });
}
const WRITES: ReadonlySet<string> = new Set(["file_write", "edit_file", "file_move"]);
