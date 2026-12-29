/**
 * Which saved facts a request to forget something means: only those in whose text every asked word stands. A ranking has no say in it, and neither
 * have the labels that Omega puts on a fact. `/forget <words>` takes them; the model's `forget` tool offers them first, and takes by id (forget-tool.ts).
 * Where no fact has all the words, `/forget` shows the closest ones, and the person says which they mean.
 */
import type { MemoryRecord } from "@omega/core";
import { regExpTest, regExpTester } from "../own-fields.js";
import { COMMON_QUERY_WORDS } from "./query-terms.js";
import { goesOn } from "./recalled-facts.js";

/** So many close facts are shown: nobody has said yet that one of them is meant. */
export const FORGET_MAX_MATCHES = 5;

export interface NamedFacts {
  /** What goes, newest first. One with exactly the asked text goes alone. */
  readonly taken: readonly MemoryRecord[];
  /** How many others have only some of the words. */
  readonly others: number;
  /** When none has every word: those with at least half of the words that say what is meant, the closest first. */
  readonly closest: readonly MemoryRecord[];
}

/** Alone they name nothing, no more than "the" and "is" (query-terms.ts), a letter, or one sign of a script that writes syllables. */
const NAMES_NOTHING: ReadonlySet<string> = new Set(
  "i me my mine you your yours he him his she her hers we us our ours they them their theirs ich mir mich mein meine meinen meinem meiner meines der die das den dem des ein eine einen ist sind und oder von mit für auf im am zu zum zur bei aus user users nutzer benutzer".split(
    " ",
  ),
);
const isOneSign = regExpTester(/^(?:[a-z]|[\p{Script=Hiragana}\p{Script=Katakana}])$/u);
const namesNothing = (word: string): boolean =>
  NAMES_NOTHING.has(word) || COMMON_QUERY_WORDS.has(word) || isOneSign(word);

const isLetter = regExpTester(/[\p{L}\p{M}\p{N}]/u);
const isDigit = regExpTester(/\p{N}/u);
const isMoney = regExpTester(/\p{Sc}/u);
const hasMark = regExpTester(/[^\p{L}\p{M}\p{N}'’]/u);
const isMinus = regExpTester(/[-−]/u);
/** `C#` and `F++` are other names than `C` and `F`. */
const isNameSign = regExpTester(/[#+]/u);

/** "The user's dog", as a model writes, is "my dog", "the dog's name" has the word "dog", and "20 €" is "20€". */
const plain = (text: string): string =>
  text
    .normalize("NFC")
    .toLowerCase()
    .replace(/(?<!\p{L})(?:the\s+)?user['’]s(?!\p{L})/gu, "my")
    .replace(/(?<=\p{L})['’]s(?!\p{L})/gu, "")
    .replace(/(?<=\p{N})\s(?=[%\p{Sc}])|(?<=\p{Sc})\s(?=\p{N})/gu, "");

/**
 * The words of a piece without a space. The quotes and the full stop around it are no part of them, and a sign that makes it another word is: `C#`,
 * `B-`, `-7`, `$300`, `20%`. What has a mark inside is one word: `10.0.0.1`, `2027-03-04`, `/var/log/app`.
 */
function wordsOfPiece(piece: string): readonly string[] {
  const signs = [...piece];
  const first = signs.findIndex((sign) => isLetter(sign) && !regExpTest(/\p{M}/u, sign));
  if (first === -1) return regExpTest(/\p{S}/u, piece) ? [piece] : [];
  const last = signs.length - 1 - [...signs].reverse().findIndex(isLetter);
  const before = signs[first - 1] ?? "";
  const start = isDigit(signs[first]!) && (isMoney(before) || isMinus(before)) ? first - 1 : first;
  let end = last + 1;
  while (isNameSign(signs[end] ?? "")) end += 1;
  const after = signs[end] ?? "";
  const isUnit = isDigit(signs[last]!) && (after === "%" || isMoney(after));
  if (end === last + 1 && (isUnit || (isMinus(after) && last - first < 2))) end += 1;
  const word = signs.slice(start, end).join("");
  return regExpTest(/[^\p{L}\p{M}\p{N}'’]/u, word)
    ? [word]
    : (word.match(/[\p{L}\p{M}\p{N}]+/gu) ?? []);
}

/** The words of a text, one behind the other. */
const wordsIn = (text: string): readonly string[] =>
  plain(text).split(/\s+/u).flatMap(wordsOfPiece);

const isInNumber = (one: string | undefined, mark: string, other: string | undefined): boolean =>
  regExpTest(/^[.,:]$/u, mark) && isDigit(one ?? "") && isDigit(other ?? "");

/** Whether the word that begins with `first` begins further in front: "ferry" in "seaferry", "7" in "-7", "1" in "2.1". */
function beginsEarlier(first: string, before: readonly string[]): boolean {
  const [further, near] = [before.at(-2), before.at(-1)];
  if (near === undefined) return false;
  if (goesOn(near, first)) return true;
  if (!isDigit(first)) return false;
  return isInNumber(further, near, first) || (isMinus(near) && !isLetter(further ?? ""));
}

/** Whether `word`, which has `length` signs, goes on behind it: "new" in "news", "C" in "C#", "B" in "B-", "2" in "2.1". What has a mark inside goes on behind a dot, too: "ana@post.com" in "ana@post.com.au". */
function endsLater(word: string, length: number, after: readonly string[]): boolean {
  const last = [...word.slice(-2)].at(-1)!;
  const [near, further] = after;
  if (near === undefined) return false;
  if (goesOn(last, near)) return true;
  if (!isLetter(last)) return false;
  if (near === "." && isLetter(further ?? "") && hasMark(word)) return true;
  if (isNameSign(near) || isInNumber(last, near, further)) return true;
  return isMinus(near) && length < 3 && !isLetter(further ?? "");
}

/** Whether `word` stands in a plain text as a word of its own. */
function stands(text: string, word: string): boolean {
  const signs = [...word];
  for (let at = text.indexOf(word); at !== -1; at = text.indexOf(word, at + 1)) {
    const end = at + word.length;
    // Four units of a text hold the two signs that count.
    const before = [...text.slice(Math.max(0, at - 4), at)];
    const after = [...text.slice(end, end + 4)];
    if (!beginsEarlier(signs[0]!, before) && !endsLater(word, signs.length, after)) return true;
  }
  return false;
}

/** The small words of an English request, which has "the" in it, need not stand in the fact. */
const SMALL: ReadonlySet<string> = new Set("the a an of is are".split(" "));

/**
 * The words of a request that a fact has to have. "My" is one of them: "my dog" is not Anna's dog. So are the small words of every other language, as
 * they are not known here, and the letter of "plan A".
 */
function neededWords(asked: string): readonly string[] {
  const words = [...new Set(wordsIn(asked))];
  const isEnglish = words.includes("the");
  const namesA = regExpTest(/\s["'“„«(]*A(?![\p{L}\p{N}'’])/u, asked);
  return words.filter((word) => !isEnglish || !SMALL.has(word) || (word === "a" && namesA));
}

/** Whether each of `words` stands in a text that is {@link plain} already. */
const holdsAll = (text: string, words: readonly string[]): boolean =>
  words.every((word) => stands(text, word));

/** Whether `asked` names the fact with this text. */
export const namesFact = (fact: string, asked: string): boolean =>
  wordsIn(asked).some((word) => !namesNothing(word)) && holdsAll(plain(fact), neededWords(asked));

/** Whether what memory kept of a message, a task or a fact has the words of `asked`. There "our server" says the same as "the server". */
export function hasAskedWords(text: string, asked: string): boolean {
  const words = wordsIn(asked).filter((word) => !namesNothing(word));
  return words.length > 0 && holdsAll(plain(text), words);
}

const isQuote = regExpTester(/["'“”„«‚‘`]/u);
const isEnd = regExpTester(/["'“”‘’»`.!?…。]/u);

/** Two texts are the same when this is: the letter case, the room between words, quotes around the text and its end do not count. A sign does: "C#" is not "C++". */
function bare(text: string): string {
  const signs = [...plain(text).replace(/\s+/gu, " ").trim()];
  let [from, to] = [0, signs.length];
  while (from < to && isQuote(signs[from]!)) from += 1;
  while (to > from && isEnd(signs[to - 1]!)) to -= 1;
  return signs.slice(from, to).join("").trim();
}

/** What people write before the thing itself: "about my sister", "everything about the shop", "that I like tea". "That one" names nothing without its "that". */
const BEFORE_IT =
  /^\s*(?:(?:(?:everything|anything|all)\s+)?about|that(?=\s+(?:i|my|we|our|you|your|he|his|she|her|they|their|there|the|an?)\s+\S))\s+(?=\S)/iu;

/**
 * Of `facts`, what `asked` names: by its words, or by the id of one fact. A fact with exactly this text goes alone. When nothing has the words "about"
 * or "that" too, with which a request begins, they are no part of it.
 */
export function namedFacts(facts: readonly MemoryRecord[], asked: string): NamedFacts {
  const found = namedBy(facts, asked);
  const itself = asked.replace(BEFORE_IT, "");
  return found.taken.length > 0 || itself === asked ? found : namedBy(facts, itself);
}

function namedBy(facts: readonly MemoryRecord[], asked: string): NamedFacts {
  const byId = facts.filter(({ id }) => id === asked.trim());
  if (byId.length > 0) return { taken: byId, others: 0, closest: [] };
  const bareAsked = bare(asked);
  const exact = facts.filter(({ content }) => bareAsked !== "" && bare(content) === bareAsked);
  const inPlain = new Map(facts.map((fact) => [fact, plain(fact.content)] as const));
  const words = [...new Set(wordsIn(asked))].filter((word) => !namesNothing(word));
  const needed = neededWords(asked);
  const named =
    exact.length > 0 || words.length === 0
      ? exact
      : facts.filter((fact) => holdsAll(inPlain.get(fact)!, needed));
  const isNamed = new Set(named);
  const rest = facts
    .filter((fact) => !isNamed.has(fact))
    .map((fact) => {
      const text = inPlain.get(fact)!;
      const whole = words.filter((word) => stands(text, word)).length;
      // Where nothing is named, a part of a word can be what the person has in mind.
      const parts = words.filter((word) => word.length > 2 && text.includes(word)).length;
      const near = named.length > 0 ? 0 : Math.max(whole, parts);
      // Of two that come as close, "my dog" is closer to "the name of my dog" than "the wifi name".
      const besides =
        near === 0 ? 0 : needed.filter((word) => !SMALL.has(word) && stands(text, word)).length;
      return { fact, whole, near, besides };
    });
  return {
    taken: named,
    others: rest.filter(({ whole }) => whole > 0).length,
    closest: rest
      .filter(({ near }) => near > 0 && near * 2 >= words.length)
      .sort((one, other) => other.near - one.near || other.besides - one.besides)
      .map(({ fact }) => fact),
  };
}

/** A text that stands in a longer one can be confirmed as gone only once the longer one is gone, so that one is erased first. */
export const longestFirst = (records: readonly MemoryRecord[]): readonly MemoryRecord[] =>
  [...records].sort((one, other) => other.content.length - one.content.length);

/** What a person reads of the facts that a `/forget` left where they are. */
export function stayLines({
  taken,
  others,
}: Pick<NamedFacts, "taken" | "others">): readonly string[] {
  const left = taken.length;
  return [
    ...(left === 0
      ? []
      : [
          `${left} more saved ${left === 1 ? "fact has" : "facts have"} all of these words and ${left === 1 ? "is" : "are"} still stored. The same /forget takes ${left === 1 ? "it" : "them"}.`,
        ]),
    ...(others === 0
      ? []
      : [
          `${others} other saved ${others === 1 ? "fact has" : "facts have"} some of these words and ${others === 1 ? "stays" : "stay"}.`,
        ]),
  ];
}

/** Said over the closest facts. */
export const noFactHasAll = (wasYes: boolean): string =>
  wasYes
    ? "No saved fact has all of these words, so nothing was forgotten. The closest:"
    : "No saved fact has all of these words (nothing erased yet). The closest:";
/** What can be done with them, below. */
export const closestNext = (count: number): string =>
  count === 1
    ? "/forget confirm forgets it."
    : `/forget confirm forgets these ${count}. For one of them, type more of its words.`;

/** A line of what `/forget` shows in the full screen. */
export interface ForgetShown {
  readonly content: string;
  /** Not a saved fact, but what Omega noted down from one. */
  readonly derived: boolean;
  /** The id of the fact. */
  readonly id?: string;
  /** No fact has all the words, and this is one of the closest. */
  readonly isClose?: true;
}
