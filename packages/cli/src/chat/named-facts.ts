/**
 * Which saved facts a request to forget something takes, for `/forget <words>` and for the model's `forget` tool: only those in whose text
 * every asked word stands. A ranking has no say in it, and neither have the labels that Omega puts on a fact.
 */
import type { MemoryRecord } from "@omega/core";
import { regExpTest } from "../own-fields.js";
import { COMMON_QUERY_WORDS } from "./query-terms.js";
import { sameWords, UNSPACED } from "./recalled-facts.js";

/** One request takes at most so many. */
export const FORGET_MAX_MATCHES = 5;

export interface NamedFacts {
  /** What goes. One with exactly the asked text goes alone. */
  readonly taken: readonly MemoryRecord[];
  /** How many more have every asked word. */
  readonly more: number;
  /** How many others have only some of the words. */
  readonly others: number;
}

/** Alone they name nothing, no more than "the" and "is" (query-terms.ts) or a letter. */
const NAMES_NOTHING: ReadonlySet<string> = new Set(
  "i me my mine ich mir mich mein meine meinen meinem meiner meines der die das den dem des ein eine einen ist sind und oder user users nutzer benutzer".split(
    " ",
  ),
);
const namesNothing = (word: string): boolean =>
  NAMES_NOTHING.has(word) || COMMON_QUERY_WORDS.has(word) || regExpTest(/^[a-z]$/u, word);

/** "The user's dog", as a model writes, is "my dog", and "the dog's name" has the word "dog". */
const plain = (text: string): string =>
  text
    .normalize("NFC")
    .toLowerCase()
    .replace(/(?<!\p{L})(?:the\s+)?user['’]s(?!\p{L})/gu, "my")
    .replace(/(?<=\p{L})['’]s(?!\p{L})/gu, "");

/** The words of a text, one behind the other. What has a mark inside is one word: `10.0.0.1`, `2027-03-04`, `/var/log/app`. */
const wordsIn = (text: string): readonly string[] =>
  plain(text)
    .split(/\s+/u)
    .map((piece) => piece.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{M}\p{N}]+$/gu, ""))
    .flatMap((piece) =>
      regExpTest(/[^\p{L}\p{M}\p{N}'’]/u, piece)
        ? [piece]
        : (piece.match(/[\p{L}\p{M}\p{N}]+/gu) ?? []),
    );

/** Where `word` stands in a plain text as a word of its own, from `from` on; -1 when it does not. "new" is not in "news". */
function placeOf(text: string, word: string, from: number): number {
  for (let at = text.indexOf(word, from); at !== -1; at = text.indexOf(word, at + 1)) {
    if (regExpTest(UNSPACED, word)) return at;
    const goesOn = regExpTest(/^[\p{L}\p{M}\p{N}]/u, text.slice(at + word.length));
    const cameBefore = regExpTest(/[\p{L}\p{M}\p{N}]$/u, text.slice(Math.max(0, at - 2), at));
    if (!goesOn && !cameBefore) return at;
  }
  return -1;
}

/** Every word stands in the text. A model's words also have to stand there in their order: "Mia owes Paul" is not "Paul owes Mia". */
function holdsAll(text: string, words: readonly string[], isByModel: boolean): boolean {
  const inText = plain(text);
  let from = 0;
  return words.every((word) => {
    const at = placeOf(inText, word, isByModel ? from : 0);
    from = at + word.length;
    return at !== -1;
  });
}

/** Whether what memory kept of a message or a task has the words of a model. There "our server" says the same as "the server". */
export function hasAskedWords(text: string, asked: string): boolean {
  const words = wordsIn(asked).filter((word) => !namesNothing(word));
  return words.length > 0 && holdsAll(text, words, true) && (!saysNo(text) || saysNo(asked));
}

/** "I do not like fish" has the words of "I like fish" and says the opposite. */
const saysNo = (text: string): boolean =>
  regExpTest(/n['’]t(?!\p{L})/iu, text) ||
  wordsIn(text).some((word) => NO.has(word) || word.startsWith("kein"));
const NO: ReadonlySet<string> = new Set(
  "no not never none nothing nobody cannot nicht nichts nie niemals niemand".split(" "),
);

const withoutMarks = (text: string): string =>
  text.trim().replace(/^["'“„«`]+|["'”“»`.!?…。]+$/gu, "");

/**
 * Of `facts`, what `asked` names: by its words, or by the id of one fact. A fact with exactly this text goes alone. When a model chose the
 * words, none goes that says no where the words do not: nobody has seen a list of them before.
 */
export function namedFacts(
  facts: readonly MemoryRecord[],
  asked: string,
  isByModel = false,
): NamedFacts {
  const byId = facts.filter(({ id }) => id === asked.trim());
  if (byId.length > 0) return { taken: byId, more: 0, others: 0 };
  const every = wordsIn(asked);
  const isExact = ({ content }: MemoryRecord): boolean =>
    sameWords(withoutMarks(content), withoutMarks(asked)) ||
    (every.length > 0 && wordsIn(content).join(" ") === every.join(" "));
  const words = every.filter((word) => !namesNothing(word));
  const exact = facts.filter(isExact);
  const isMeant = ({ content }: MemoryRecord): boolean =>
    holdsAll(content, every, isByModel) && !(isByModel && saysNo(content) && !saysNo(asked));
  const named = exact.length > 0 || words.length === 0 ? exact : facts.filter(isMeant);
  const hasSome = ({ content }: MemoryRecord): boolean =>
    words.some((word) => placeOf(plain(content), word, 0) !== -1);
  return {
    // The longest first: a text that stands in another one can be confirmed as gone only after that one.
    taken: named
      .slice(0, FORGET_MAX_MATCHES)
      .sort((one, other) => other.content.length - one.content.length),
    more: Math.max(0, named.length - FORGET_MAX_MATCHES),
    others: facts.filter((fact) => !named.includes(fact) && hasSome(fact)).length,
  };
}

/** What a person reads of the facts that a `/forget` left where they are. */
export function stayLines({ taken, more, others }: NamedFacts): readonly string[] {
  const left = taken.length + more;
  return [
    ...(left === 0
      ? []
      : [
          `${left} more saved ${left === 1 ? "fact has" : "facts have"} all of these words and ${left === 1 ? "is" : "are"} still stored. The same /forget takes ${left === 1 ? "it" : "the next ones"}.`,
        ]),
    ...(others === 0
      ? []
      : [
          `${others} other saved ${others === 1 ? "fact has" : "facts have"} some of these words and ${others === 1 ? "stays" : "stay"}.`,
        ]),
  ];
}
