/**
 * The words of a changed line that are new or that go, so that one sees them at once in a line of which the rest stays. A line that has
 * nothing in common with the one before it has none: all of it is new.
 */

/** The empty columns behind the sign of a line, where it has a number. */
export const SIGN_GAP = 2;

/** From where to where in the text, the end not included. */
export type Span = readonly [from: number, to: number];

/** Words, runs of blanks, and every other sign for itself. */
const PARTS = /[\p{L}\p{N}_]+|\s+|[^]/gu;
/** So much of the shorter line has to stay, or the two are two lines and not one that was changed. */
const LEAST_SHARED = 0.3;
/** Longer lines are data: nobody looks for one word in them, and they take time. */
const LONGEST = 600;

const lengthOf = (parts: readonly string[]): number => parts.join("").replace(/\s/gu, "").length;

/** Without the blanks at both ends; undefined where nothing is left. */
function spanOf(parts: readonly string[], from: number, to: number): Span | undefined {
  let [first, last] = [from, to];
  while (first < last && parts[first]!.trim() === "") first += 1;
  while (last > first && parts[last - 1]!.trim() === "") last -= 1;
  if (first === last) return undefined;
  const start = parts.slice(0, first).join("").length;
  return [start, start + parts.slice(first, last).join("").length];
}

/** What two lines have in common, as a share of the shorter one, and what is different in each; undefined where that is next to nothing. */
interface Difference {
  readonly share: number;
  readonly old: Span | undefined;
  readonly fresh: Span | undefined;
}
function difference(before: string, after: string): Difference | undefined {
  if (before.length > LONGEST || after.length > LONGEST) return undefined;
  const [old, fresh] = [before.match(PARTS) ?? [], after.match(PARTS) ?? []];
  const least = Math.min(old.length, fresh.length);
  let head = 0;
  while (head < least && old[head] === fresh[head]) head += 1;
  let tail = 0;
  while (tail < least - head && old[old.length - 1 - tail] === fresh[fresh.length - 1 - tail])
    tail += 1;
  const shared = lengthOf([...old.slice(0, head), ...old.slice(old.length - tail)]);
  const share = shared / Math.max(1, Math.min(lengthOf(old), lengthOf(fresh)));
  if (shared === 0 || share < LEAST_SHARED) return undefined;
  return {
    share,
    old: spanOf(old, head, old.length - tail),
    fresh: spanOf(fresh, head, fresh.length - tail),
  };
}

/** What is different between a line and the one that takes its place. */
export function differentWords(
  before: string,
  after: string,
): readonly [Span | undefined, Span | undefined] {
  const found = difference(before, after);
  return [found?.old, found?.fresh];
}

/** In a longer piece of a change each line is compared with the one at the same place only. */
const FEW_LINES = 24;

/**
 * For each line of a change, its different words, counted from its sign. A line that goes is compared with the one that comes in its
 * place: of those below the place of the line before it, the one that has the most in common with it.
 */
export function changedWords(lines: readonly string[]): readonly (Span | undefined)[] {
  const out: (Span | undefined)[] = lines.map(() => undefined);
  const behindSign = (span: Span | undefined): Span | undefined =>
    span === undefined ? undefined : [span[0] + 1, span[1] + 1];
  let gone: number[] = [];
  let come: number[] = [];
  const settle = (): void => {
    const isShort = gone.length <= FEW_LINES && come.length <= FEW_LINES;
    let next = 0;
    gone.forEach((from, at) => {
      // Each line that goes after this one keeps a line to be compared with, if there are enough.
      const candidates = isShort
        ? come.slice(next, Math.max(next + 1, come.length - (gone.length - 1 - at)))
        : come.slice(at, at + 1);
      let best: (Difference & { readonly to: number }) | undefined;
      for (const to of candidates) {
        const found = difference(lines[from]!.slice(1), lines[to]!.slice(1));
        if (found !== undefined && found.share > (best?.share ?? 0)) best = { ...found, to };
      }
      if (best === undefined) return;
      out[from] = behindSign(best.old);
      out[best.to] = behindSign(best.fresh);
      next = come.indexOf(best.to) + 1;
    });
    gone = [];
    come = [];
  };
  lines.forEach((line, at) => {
    if (line.startsWith("\\")) return; // "No newline at end of file" stands between the two
    if (line.startsWith("-")) {
      if (come.length > 0) settle();
      gone.push(at);
    } else if (line.startsWith("+")) come.push(at);
    else settle();
  });
  settle();
  return out;
}

/** The part of a span that lies in the piece of the line that begins at `from`. */
export function spanInPiece(
  span: Span | undefined,
  from: number,
  length: number,
): Span | undefined {
  if (span === undefined) return undefined;
  const [start, end] = [Math.max(0, span[0] - from), Math.min(length, span[1] - from)];
  return start < end ? [start, end] : undefined;
}
