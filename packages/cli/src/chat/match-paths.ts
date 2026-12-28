/**
 * How well a path fits what was typed behind `@`, and which ones stand first. Only signs are compared here, so the message box can have this in the
 * first picture; what reads the disk is in project-files.ts and comes when the chat has begun.
 */
import type { ChatCompletionPathEntry } from "./input-completion.js";

/** A path that fits what was typed, and what decides its place among the others. */
export interface Hit extends ChatCompletionPathEntry {
  readonly rank: number;
}

/** What was typed, in small letters, and the letters alone when the beginnings of words may fit them. */
export interface Asked {
  readonly letters: string;
  readonly words?: string;
  /** The words are looked for in the name alone and not in its folders: that is how a name is written, with a dash between them. */
  readonly inName?: boolean;
}

export function askedFor(query: string): Asked {
  const letters = query.toLowerCase();
  // A dash is the same as none: `refund-19` is refund-mail-19.ts. With a dot or a folder it is a name as it is written.
  const words = letters.replace(/[-_+ ]+/gu, "");
  return /^[a-z0-9]{4,}$/u.test(words)
    ? { letters, words, inName: words !== letters }
    : { letters };
}

/** The paths that hold `query`, the best first: the name itself, its beginning, a word in it, then the rest of the path. */
export function matchPaths<
  T extends {
    readonly path: string;
    readonly kind: string;
    readonly isLast?: boolean;
    readonly changedAt?: number;
  },
>(paths: readonly T[], query: string, most: number): readonly T[] {
  const asked = askedFor(query);
  const best = bestHits(most);
  const of = new Map<string, T>();
  for (const one of paths) {
    const rank = rankOf(one.path, one.path.toLowerCase(), asked);
    if (rank === undefined) continue;
    of.set(one.path, one);
    const kind = one.kind === "directory" ? "directory" : "file";
    best.look({
      name: one.path,
      kind,
      rank: rank * 2 + (kind === "directory" ? 1 : 0),
      ...(one.isLast === true ? { isLast: true } : {}),
      ...(one.changedAt === undefined ? {} : { changedAt: one.changedAt }),
    });
  }
  return best.take().hits.map(({ name }) => of.get(name)!);
}

/** First what is no store and not left out, then how well it fits. Of two that fit as well: the newest file of this chat, the shorter path. */
export function order(a: Hit, b: Hit): number {
  return (
    Number(a.isLast === true) - Number(b.isLast === true) ||
    a.rank - b.rank ||
    (b.changedAt ?? 0) - (a.changedAt ?? 0) ||
    a.name.length - b.name.length ||
    (a.name < b.name ? -1 : 1)
  );
}

export interface FoundHits {
  readonly hits: readonly Hit[];
  /** There were more. */
  readonly isCut: boolean;
}

/** Keeps the `most` best of what it is shown. */
export function bestHits(most: number): {
  readonly look: (hit: Hit) => void;
  readonly take: () => FoundHits;
} {
  let hits: Hit[] = [];
  let count = 0;
  let worst: Hit | undefined;
  const cut = (): void => {
    hits.sort(order);
    if (hits.length <= most) return;
    hits = hits.slice(0, most);
    worst = hits[most - 1];
  };
  return {
    look(hit) {
      count += 1;
      if (worst !== undefined) {
        const isSurely = hit.rank > worst.rank && (hit.isLast === true || worst.isLast !== true);
        if (isSurely || order(hit, worst) > 0) return;
      }
      hits.push(hit);
      if (hits.length > most * 4) cut();
    },
    take() {
      cut();
      return { hits, isCut: count > most };
    },
  };
}

export function rankOf(
  where: string,
  lower: string,
  { letters, words, inName }: Asked,
): number | undefined {
  if (letters === "") return undefined;
  const from = where.lastIndexOf("/") + 1;
  const first = lower.indexOf(letters);
  if (first < 0) {
    if (words === undefined || !holdsInOrder(lower, words)) return undefined;
    const ofName = wordsBegunBy(words, where, lower, from);
    const count = ofName ?? (inName ? undefined : wordsBegunBy(words, where, lower, 0));
    // Three letters of a word on the average: with fewer, a person's name finds a file in every large project.
    if (count === undefined || count > 1 + words.length / 3) return undefined;
    return (ofName === undefined ? 16 : lower[from] === words[0] ? 4 : 10) + Math.min(count, 5);
  }
  const at = first >= from ? first : lower.indexOf(letters, from);
  if (at < 0) return 4;
  if (at > from) return isWordStart(where, at) ? 2 : 3;
  const end = from + letters.length;
  return lower.length === end || lower[end] === "." ? 0 : 1;
}

/** 0: no letter and no digit; 1: a digit; 2: a small letter; 3: a capital one. */
function sortOf(text: string, at: number): 0 | 1 | 2 | 3 {
  const code = text.charCodeAt(at);
  if (code >= 97 && code <= 122) return 2;
  if (code >= 65 && code <= 90) return 3;
  return code >= 48 && code <= 57 ? 1 : 0;
}

/** Whether a word begins there: behind a sign, a capital letter behind a small one, digits behind letters and letters behind digits. */
function isWordStart(text: string, at: number): boolean {
  const now = sortOf(text, at);
  const before = at === 0 ? 0 : sortOf(text, at - 1);
  if (before === 0) return true;
  return now !== before && !(before === 3 && now === 2);
}

/**
 * `livecont` for live-controller.ts: the letters are the beginnings of words, in the order in which the words stand. Says how many
 * words it takes, at the least. Letters that are only scattered over a path say nothing, and in a large project nearly every word
 * would find a file.
 */
function wordsBegunBy(
  asked: string,
  where: string,
  lower: string,
  from: number,
): number | undefined {
  // Most names hold the letters somewhere, and no word of them begins with the first one.
  let begin = lower.indexOf(asked[0]!, from);
  while (begin >= 0 && !isWordStart(where, begin)) begin = lower.indexOf(asked[0]!, begin + 1);
  if (begin < 0) return undefined;
  /** The fewest words for so many of the letters. */
  const words: number[] = [0];
  for (let at = begin; at < where.length; at += 1) {
    if (sortOf(where, at) === 0 || !isWordStart(where, at)) continue;
    // From the longest beginning to the shortest: a word is used once.
    for (let had = words.length - 1; had >= 0; had -= 1) {
      const count = words[had];
      if (count === undefined) continue;
      for (
        let more = 0;
        had + more < asked.length && lower[at + more] === asked[had + more];
        more += 1
      ) {
        if (more > 0 && (sortOf(where, at + more) === 0 || isWordStart(where, at + more))) break;
        words[had + more + 1] = Math.min(count + 1, words[had + more + 1] ?? Infinity);
      }
    }
  }
  return words[asked.length];
}

function holdsInOrder(text: string, letters: string): boolean {
  let at = -1;
  for (const letter of letters) {
    at = text.indexOf(letter, at + 1);
    if (at < 0) return false;
  }
  return true;
}
