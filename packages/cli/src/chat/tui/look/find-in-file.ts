/**
 * Finds words in a file while a person types them, also in one of 2 GB. It looks from the place that is read downwards and then upwards from
 * it, so that the nearest one is there first and the number of all of them follows. Capital letters do not matter.
 */
import type { FilePieces } from "./file-pieces.js";

/** So many places are kept. Somebody who looks for "e" in a long log does not need to know more. */
export const MOST_HITS = 100_000;
/** One step upwards. */
const STEP_BYTES = 1024 * 1024;
/** How many there are so far is said so often at the most: drawing it takes longer than a step. */
const SAID_EVERY_MS = 200;
const LINE_FEED = 0x0a;

/** Where the words begin in these bytes. */
export function hitsIn(bytes: Buffer, words: string, letters: "utf8" | "latin1"): number[] {
  if (/^[\x20-\x7e]*$/u.test(words)) {
    const wanted = words.toLowerCase();
    // In one byte for each sign a place in the text is a place in the file.
    const text =
      wanted === words.toUpperCase() ? undefined : bytes.toString("latin1").toLowerCase();
    const hits: number[] = [];
    const next = (from: number): number =>
      text === undefined ? bytes.indexOf(wanted, from, "latin1") : text.indexOf(wanted, from);
    for (let at = next(0); at >= 0; at = next(at + wanted.length)) hits.push(at);
    return hits;
  }
  const wanted = words.toLowerCase();
  if (!bytes.toString(letters).toLowerCase().includes(wanted)) return [];
  const hits: number[] = [];
  for (let from = 0; from < bytes.length; ) {
    const feed = bytes.indexOf(LINE_FEED, from);
    const until = feed < 0 ? bytes.length : feed;
    const line = bytes.subarray(from, until).toString(letters);
    const low = line.toLowerCase();
    for (let at = low.indexOf(wanted); at >= 0; at = low.indexOf(wanted, at + wanted.length))
      hits.push(from + Buffer.byteLength(line.slice(0, at), letters));
    from = until + 1;
  }
  return hits;
}

export class FindInFile {
  /** Both in the order of the file. */
  private below: number[] = [];
  /** From the nearest one upwards. */
  private above: number[] = [];
  private readonly stopped = new AbortController();
  private seen = 0;
  private readonly wantedBytes: number;
  private isGrowing = false;
  /** What was written while this looked elsewhere begins here. */
  private grewAt: number | undefined;
  private isBelowDone = false;
  private saidAt = Number.NEGATIVE_INFINITY;
  private hasSaidOne = false;
  /** They stand only in words that are hidden here: they do not count. */
  private readonly hidden = new Set<number>();
  /** Everything was looked through. */
  isDone = false;
  /** There are more than are kept. */
  isCut = false;
  /** It did not come to its end. */
  hasFailed = false;

  constructor(
    private readonly pieces: FilePieces,
    readonly words: string,
    /** The first byte on the screen. */
    private readonly from: number,
    private readonly changed: () => void,
  ) {
    this.wantedBytes = Buffer.byteLength(words, pieces.letters);
  }

  stop(): void {
    this.stopped.abort();
  }

  get count(): number {
    return this.below.length + this.above.length - this.hidden.size;
  }

  /** The share of the file that was looked through. */
  get share(): number {
    return this.isDone || this.pieces.size === 0 ? 1 : Math.min(1, this.seen / this.pieces.size);
  }

  start(): Promise<void> {
    return this.orSaysSo(this.lookThrough());
  }

  /** Nobody waits for the end of a search, so what goes wrong in it is said in its own row. */
  private async orSaysSo(looking: Promise<void>): Promise<void> {
    try {
      await looking;
    } catch {
      this.stop();
      this.hasFailed = true;
      this.isDone = true;
      this.changed();
    }
  }

  private async lookThrough(): Promise<void> {
    if (this.pieces.isHeld) return this.atOnce();
    await this.pieces.first(this.stopped.signal, async () => {
      await this.downwards(this.from);
      this.isBelowDone = true;
      await this.upwards();
    });
    if (this.stopped.signal.aborted) return;
    this.isDone = true;
    this.changed();
    if (this.grewAt !== undefined) await this.goOnFrom(this.grewAt);
  }

  /** A small file is looked through before the next letter comes, so no number is ever half. */
  private atOnce(): void {
    if (this.stopped.signal.aborted) return;
    const hits = hitsIn(this.pieces.bytes(0, this.pieces.size), this.words, this.pieces.letters);
    const first = hits.findIndex((hit) => hit >= this.from);
    this.below = first < 0 ? [] : hits.slice(first);
    this.above = hits.slice(0, first < 0 ? hits.length : first).reverse();
    this.isBelowDone = true;
    this.isDone = true;
    this.goesOn(this.below.length > 0 ? this.below : this.above);
  }

  /** The file grew: what was added from this byte on is looked through, too. */
  grewFrom(at: number): Promise<void> {
    return this.orSaysSo(this.goOnFrom(at));
  }

  private async goOnFrom(at: number): Promise<void> {
    this.grewAt = Math.min(at, this.grewAt ?? at);
    if (!this.isDone || this.isGrowing) return;
    this.isGrowing = true;
    while (this.grewAt !== undefined && !this.stopped.signal.aborted) {
      const from: number = this.grewAt;
      this.grewAt = undefined;
      await this.downwards(Math.max(0, from - this.wantedBytes + 1));
    }
    this.isGrowing = false;
    this.changed();
  }

  private async downwards(from: number): Promise<void> {
    // The end of a step and the beginning of the next one are looked at together: the words can lie across.
    let rest = Buffer.alloc(0);
    await this.pieces.walk(from, this.stopped.signal, (bytes, at) => {
      const joined = rest.length === 0 ? bytes : Buffer.concat([rest, bytes]);
      const begin = at - rest.length;
      const last = this.below.at(-1) ?? -1;
      for (const hit of hitsIn(joined, this.words, this.pieces.letters))
        if (begin + hit > last) this.below.push(begin + hit);
      rest = Buffer.from(joined.subarray(joined.length - restAfter(joined, this.wantedBytes - 1)));
      this.seen += bytes.length;
      return this.goesOn(this.below);
    });
  }

  private async upwards(): Promise<void> {
    // Read downwards in steps, one step after the other upwards.
    for (let until = this.from; until > 0 && !this.stopped.signal.aborted; ) {
      let begin = Math.max(0, until - STEP_BYTES);
      // Not in the middle of a letter; words that lie across the end of this step count here.
      if (begin > 0) {
        const wanted = begin;
        begin = (await this.pieces.reads(() => this.pieces.beginOf(wanted))) ?? 0;
      }
      const parts: Buffer[] = [];
      const end = until;
      await this.pieces.walk(
        begin,
        this.stopped.signal,
        (bytes) => void parts.push(Buffer.from(bytes)),
        () => Math.min(this.pieces.size, end + this.wantedBytes - 1),
      );
      if (this.stopped.signal.aborted) return;
      const hits = hitsIn(Buffer.concat(parts), this.words, this.pieces.letters);
      // One after the other: a step can hold a million of them.
      for (let at = hits.length - 1; at >= 0 && this.above.length <= MOST_HITS; at -= 1) {
        const hit = begin + hits[at]!;
        if (hit < end) this.above.push(hit);
      }
      this.seen += end - begin;
      if (begin >= until) return;
      until = begin;
      if (!this.goesOn(this.above)) return;
    }
  }

  private goesOn(hits: number[]): boolean {
    if (hits.length > MOST_HITS) {
      hits.length = MOST_HITS;
      this.isCut = true;
    }
    const now = performance.now();
    const isFirst = !this.hasSaidOne && this.count > 0;
    if (isFirst || this.isCut || now - this.saidAt >= SAID_EVERY_MS) {
      this.hasSaidOne ||= this.count > 0;
      this.saidAt = now;
      this.changed();
    }
    return !this.isCut;
  }

  // ── going from one to the next ──────────────────────────────────────────────────────────────────────────────────────

  /** The number of the hit at this byte, from 0, among all that are kept. */
  private rankOf(at: number): number {
    const isBelow = at >= this.from;
    const hits = isBelow ? this.below : this.above;
    let low = 0;
    let high = hits.length - 1;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (isBelow ? hits[middle]! >= at : hits[middle]! <= at) high = middle;
      else low = middle + 1;
    }
    return isBelow ? this.above.length + low : this.above.length - 1 - low;
  }

  private hit(rank: number): number | undefined {
    return rank < this.above.length
      ? this.above[this.above.length - 1 - rank]
      : this.below[rank - this.above.length];
  }

  /** `3` for the third one; undefined while it is not known. */
  numberOf(at: number): number | undefined {
    if (!this.isDone || this.isCut) return undefined;
    let before = 0;
    for (const hit of this.hidden) if (hit < at) before += 1;
    return this.rankOf(at) + 1 - before;
  }

  /** The nearest one: at or below the place that was read, else above it. At the end of a log it is the newest. */
  nearest(isAtEnd: boolean): number | undefined {
    const isSeen = (hit: number): boolean => !this.hidden.has(hit);
    if (!isAtEnd) return this.below.find(isSeen) ?? this.above.find(isSeen);
    if (!this.isBelowDone) return undefined;
    let last = this.below.length - 1;
    while (last >= 0 && !isSeen(this.below[last]!)) last -= 1;
    return this.below[last] ?? this.above.find(isSeen);
  }

  /** The next one downwards, or upwards; behind the last one comes the first. */
  beside(at: number, by: 1 | -1): number | undefined {
    const many = this.below.length + this.above.length;
    if (many === 0) return undefined;
    let rank = this.rankOf(at);
    for (let gone = 0; gone < many; gone += 1) {
      rank += by;
      if (rank < 0 || rank >= many) {
        // Before everything is looked through nobody knows which one is the last.
        if (!this.isDone) return at;
        rank = rank < 0 ? many - 1 : 0;
      }
      const hit = this.hit(rank)!;
      if (!this.hidden.has(hit)) return hit;
    }
    return at;
  }

  /** It stands only in words that are hidden here: it does not count. */
  leaveOut(at: number): void {
    this.hidden.add(at);
  }
}

/** How many bytes at the end of a step are looked at again: too few for the words, and no part of a letter. */
function restAfter(bytes: Buffer, wanted: number): number {
  const most = Math.min(bytes.length, wanted + 3);
  let many = Math.min(bytes.length, wanted);
  while (many < most && (bytes[bytes.length - many]! & 0xc0) === 0x80) many += 1;
  return many;
}
