/**
 * A text file for a person who looks at it, also one of 2 GB: only the part that stands on the screen is read.
 *
 * It is opened once and looked at a second time then: a plain file, the same one that was named, and none that is protected here. A
 * place in it is a byte, never a line, because the lines of a long file are counted beside the drawing. A small file is held whole, so
 * that its text stays while somebody writes to it.
 *
 * Nothing here waits for the disk where Omega draws: the disk of another computer can stop answering. Who needs a part of the file that is
 * not read yet stops with {@link NotHere}, and {@link FilePieces.reads} begins it again when that part has come.
 */
import { isUtf8 } from "node:buffer";
import { close, constants, fstat, lstat, open, read, realpath, stat, type Stats } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { CHAT_FORBIDDEN_NAMES, chatForbiddenPaths } from "../../sandbox-policy.js";
import { pause } from "./after.js";
import { Disk } from "./disk.js";

const readSome = promisify(read);
const statOf = promisify(stat);
const lstatOf = promisify(lstat);
const statOfOpen = promisify(fstat);
const openOf = promisify(open);
const closeOf = promisify(close);
/** Where a path leads, behind every link. */
const wayOf = promisify(realpath);
/** The same, with every name as the disk itself writes it. Some disks take large and small letters for the same, and others that are alike. */
const nameOnDisk = promisify(realpath.native);

/** A line, or a part of a very long one, without its line end. */
export interface Piece {
  /** Its first byte, and the one after its last: there the next piece begins. */
  readonly at: number;
  readonly end: number;
  readonly text: string;
  /** False for the rest of a long line. */
  readonly beginsLine: boolean;
}

/** Why there is nothing to read. `other`: it is no text. */
export interface NotRead {
  readonly why: "gone" | "closed" | "other" | "not readable";
  readonly bytes?: number;
}

/** What became of the file since it was opened. */
export type Fate = "same" | "grew" | "changed" | "gone";

/** A line is read in pieces of so many bytes, at most twice as many: a file can be one single line. */
export const PIECE_BYTES = 16 * 1024;
/** Up to this size a file is held whole. */
export const HELD_BYTES = 2 * 1024 * 1024;
/** Windows writes some logs with two bytes for each letter. They are turned into the usual letters, so they are held whole. */
const WIDE_BYTES = 32 * 1024 * 1024;
const SAMPLE_BYTES = 64 * 1024;
const BLOCK_BYTES = 256 * 1024;
const BLOCKS_KEPT = 32;
/** One step of a way through the whole file. The screen is drawn between two of them. */
const STEP_BYTES = 1024 * 1024;
/** Behind each of these many bytes the number of lines is remembered. */
const COUNT_BYTES = 256 * 1024;
/** So many bytes before its end say later whether a file only grew. */
const TAIL_BYTES = 64;
/** Of a long file the last lines are read when it opens or grows, before anybody asks for them. */
const END_BYTES = 64 * 1024;
/** A program that writes sets the time of the file first, and its length a moment later. */
const WRITES_MS = 30;
/** A short text with a few control signs in it is still one. */
const ODD_SIGNS = 16;
const LINE_FEED = 0x0a;
/** So much text of the pieces is kept; one of a very long line is long, too. */
const SIGNS_KEPT = 4_000_000;
/** What Windows wrote with one byte where others have nothing: quotation marks, dashes and the euro. */
const WINDOWS_SIGNS =
  "\u20ac\u0081\u201a\u0192\u201e\u2026\u2020\u2021\u02c6\u2030\u0160\u2039\u0152\u008d\u017d\u008f" +
  "\u0090\u2018\u2019\u201c\u201d\u2022\u2013\u2014\u02dc\u2122\u0161\u203a\u0153\u009d\u017e\u0178";

/** A part of the file that is not read yet. */
export class NotHere extends Error {
  constructor(readonly begin: number) {
    super("This part of the file is not read yet.");
  }
}

/** The places that the chat keeps closed: the same list that its own tools for files follow, as they are named and as they are on the disk. */
export async function protectedPlaces(folders: readonly string[]): Promise<readonly string[]> {
  const real = async (file: string): Promise<string> => nameOnDisk(file).catch(() => file);
  const both: string[] = [];
  for (const folder of folders) both.push(folder, await real(folder));
  // The keys in the person's home are closed wherever the chat is open.
  const entries = chatForbiddenPaths(folders[0]);
  const places = new Set([
    ...entries.filter((entry) => path.isAbsolute(entry)),
    ...both.flatMap((folder) =>
      entries.filter((entry) => !path.isAbsolute(entry)).map((entry) => path.join(folder, entry)),
    ),
  ]);
  for (const place of [...places]) places.add(await real(place));
  return [...places];
}

/** Letters that a disk can take for the same ones: large and small, and those that only look different. */
const folded = (name: string): string => name.normalize("NFC").toUpperCase().toLowerCase();

/** Whether the chat keeps this file closed. The names are compared without their case, because some disks do not know one. */
export function isProtected(file: string, places: readonly string[]): boolean {
  const low = folded(file);
  if (low.split(/[\\/]/u).some((part) => CHAT_FORBIDDEN_NAMES.includes(part))) return true;
  return places.some((place) => {
    const below = path.relative(folded(place), low);
    return (
      below === "" ||
      (below !== ".." && !below.startsWith(`..${path.sep}`) && !path.isAbsolute(below))
    );
  });
}

export interface OpenOptions {
  /** The folders of the chat. */
  readonly folders: readonly string[];
  /** Never held whole, however small it is: a log is written on. */
  readonly growsOn?: (sample: string) => boolean;
  /** The path was found behind every link: when it is one by now, somebody has put it there, and it is not followed. */
  readonly isReal?: boolean;
}

/** Opens a file to read in it. Nothing of it is run, and nothing is written. */
export async function openPieces(
  file: string,
  options: OpenOptions,
): Promise<FilePieces | NotRead> {
  const disk = new Disk();
  const ask = <T>(question: () => Promise<T>): Promise<T> => disk.ask(question, true);
  let fd: number | undefined;
  const not = (why: NotRead): NotRead => {
    const opened = fd;
    if (opened !== undefined) void ask(() => closeOf(opened).catch(() => undefined));
    return why;
  };
  try {
    const places = await ask(() => protectedPlaces(options.folders));
    if (isProtected(file, places)) return not({ why: "closed" });
    const real = await ask(() => wayOf(file));
    if (options.isReal === true && real !== file) return not({ why: "closed" });
    if (
      isProtected(real, places) ||
      // Not every disk of Windows can say it.
      isProtected(await ask(() => nameOnDisk(real).catch(() => real)), places)
    )
      return not({ why: "closed" });
    // Asked before it is opened, too: opening a device can already do something. A pipe without a writer would never open.
    if (!(await ask(() => statOf(real))).isFile()) return not({ why: "other" });
    const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
    const opened = await ask(() => openOf(real, flags));
    fd = opened;
    const found = await ask(() => statOfOpen(opened));
    const now = await ask(() => statOf(real));
    // Between the look and the opening a folder on the way can have become a link to another place.
    const isSame =
      found.dev === now.dev && found.ino === now.ino && (await ask(() => wayOf(real))) === real;
    if (!found.isFile() || !isSame) return not({ why: "other" });
    const read = (bytes: number): Promise<Buffer> => ask(() => readAt(opened, 0, bytes));
    const sample = await read(Math.min(SAMPLE_BYTES, found.size));
    const wide = wideLetters(sample);
    if ((wide !== undefined && found.size > WIDE_BYTES) || (wide === undefined && !isText(sample)))
      return not({ why: "other", bytes: found.size });
    const growsOn = options.growsOn?.(sample.toString("latin1")) === true;
    const isHeld = wide !== undefined || (found.size <= HELD_BYTES && !growsOn);
    const whole = isHeld ? await read(found.size) : undefined;
    const pieces = new FilePieces(real, opened, found, {
      letters: wide !== undefined || isUtf8(whole ?? withoutTornLetter(sample)) ? "utf8" : "latin1",
      held: wide === undefined ? whole : fromWide(whole!, wide),
      growsOn,
      disk,
    });
    await pieces.begin();
    return pieces;
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    return not({ why: code === "ENOENT" || code === "ENOTDIR" ? "gone" : "not readable" });
  }
}

/** The bytes from `begin` on; fewer when the file is shorter, or when its disk is gone. */
async function readAt(fd: number, begin: number, many: number): Promise<Buffer> {
  const bytes = Buffer.alloc(many);
  let have = 0;
  while (have < many) {
    const more = await readSome(fd, bytes, have, many - have, begin + have).then(
      ({ bytesRead }) => bytesRead,
      () => 0,
    );
    if (more === 0) break;
    have += more;
  }
  return bytes.subarray(0, have);
}

function wideLetters(sample: Buffer): "utf16le" | "utf16be" | undefined {
  if (sample[0] === 0xff && sample[1] === 0xfe) return "utf16le";
  return sample[0] === 0xfe && sample[1] === 0xff ? "utf16be" : undefined;
}

function fromWide(whole: Buffer, letters: "utf16le" | "utf16be"): Buffer {
  const even = whole.subarray(2, whole.length - (whole.length % 2));
  const text = letters === "utf16le" ? even : Buffer.from(even).swap16();
  return Buffer.from(text.toString("utf16le"), "utf8");
}

/** No zero in its beginning, hardly a control sign, and no document that begins like a text. */
function isText(sample: Buffer): boolean {
  if (sample.includes(0) || sample.subarray(0, 5).toString("latin1") === "%PDF-") return false;
  let odd = 0;
  for (const byte of sample)
    if (byte < 0x20 && (byte < 0x08 || byte > 0x0d) && byte !== 0x1b) odd += 1;
  return odd <= ODD_SIGNS || odd * 50 <= sample.length;
}

/** A sample ends in the middle of a letter now and then. */
function withoutTornLetter(sample: Buffer): Buffer {
  let end = sample.length;
  for (let back = 0; back < 3 && end > 0 && isRestOfLetter(sample[end - 1]!); back += 1) end -= 1;
  return end > 0 && sample[end - 1]! >= 0xc0 ? sample.subarray(0, end - 1) : sample;
}

const isRestOfLetter = (byte: number): boolean => (byte & 0xc0) === 0x80;

interface Opened {
  /** How its letters are written. A text of old computers has one byte for each. */
  readonly letters: "utf8" | "latin1";
  readonly held: Buffer | undefined;
  readonly growsOn: boolean;
  readonly disk: Disk;
}

export class FilePieces {
  readonly letters: "utf8" | "latin1";
  private readonly held: Buffer | undefined;
  private readonly growsOn: boolean;
  private readonly disk: Disk;
  private bytesNow: number;
  private mark: Stats;
  private tail: Buffer = Buffer.alloc(0);
  private isOpen = true;
  /** What a person waits for: every other way through the file rests until it is done. */
  private urgent: { readonly signal: AbortSignal; readonly done: Promise<void> } | undefined;
  /** Those that were used last stand at the end. */
  private readonly blocks = new Map<number, Buffer>();
  private newest = -1;
  /** Those that were needed since the last time that some went. */
  private readonly needed = new Set<number>();
  private readonly coming = new Map<number, Promise<void>>();
  /** So many wait for a block: until they are done none of the others goes, or two of them could take them from each other for ever. */
  private waiting = 0;
  private readonly pieces = new Map<number, Piece>();
  private signsKept = 0;
  /** The line ends before each {@link COUNT_BYTES}, as far as they are counted. */
  private readonly endsBefore: number[] = [0];
  private counted = 0;
  private ends = 0;

  constructor(
    readonly path: string,
    private readonly fd: number,
    found: Stats,
    { letters, held, growsOn, disk }: Opened,
  ) {
    this.letters = letters;
    this.held = held;
    this.growsOn = growsOn;
    this.disk = disk;
    this.bytesNow = held?.length ?? found.size;
    this.mark = found;
    if (held !== undefined) this.countIn(held, 0);
  }

  /** Reads the first part and the last one: one of them is what a person sees first. */
  async begin(): Promise<void> {
    if (this.held !== undefined) return;
    await this.disk.ask(async () => {
      this.blocks.set(0, await this.readBlock(0, this.bytesNow));
      for (const [begin, bytes] of await this.readEnd(this.bytesNow)) this.blocks.set(begin, bytes);
      this.tail = this.tailNow();
    }, true);
  }

  get size(): number {
    return this.bytesNow;
  }

  /** The bytes on the disk when it was opened, for a person. */
  get bytesOnDisk(): number {
    return this.held === undefined ? this.bytesNow : this.mark.size;
  }

  get isHeld(): boolean {
    return this.held !== undefined;
  }

  close(): void {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.blocks.clear();
    this.pieces.clear();
    // Behind a question that the disk has not answered yet: until then the number of this file may not go to another one.
    void this.disk.ask(() => closeOf(this.fd).catch(() => undefined), true);
  }

  /**
   * Does something with the file as soon as every part that it needs is there. It begins again after each part that comes, so it changes
   * nothing before its last look into the file. Undefined when the file is closed meanwhile.
   */
  async reads<T>(work: () => T): Promise<T | undefined> {
    this.waiting += 1;
    try {
      while (this.isOpen || this.held !== undefined) {
        try {
          return work();
        } catch (error) {
          if (!(error instanceof NotHere)) throw error;
          await this.load(error.begin);
        }
      }
      return undefined;
    } finally {
      this.waiting -= 1;
      this.trim();
    }
  }

  private async load(begin: number): Promise<void> {
    let block = this.coming.get(begin);
    if (block === undefined) {
      block = this.disk
        .ask(async () => {
          if (!this.isOpen) return;
          const bytes = await this.readBlock(begin, this.bytesNow);
          if (this.isOpen) this.blocks.set(begin, bytes);
        }, true)
        .finally(() => void this.coming.delete(begin));
      this.coming.set(begin, block);
    }
    await block;
  }

  /** Lets go of the parts that nobody has used for the longest time. What one screen needs stays, or it would be asked for again and again. */
  trim(): void {
    if (this.waiting > 0) return;
    const kept = Math.max(BLOCKS_KEPT, this.needed.size);
    this.needed.clear();
    for (const begin of this.blocks.keys()) {
      if (this.blocks.size <= kept) return;
      this.blocks.delete(begin);
    }
  }

  private readBlock(begin: number, size: number): Promise<Buffer> {
    return readAt(this.fd, begin, Math.min(BLOCK_BYTES, Math.max(0, size - begin)));
  }

  /** The blocks with the last lines of a file of this size. */
  private async readEnd(size: number): Promise<ReadonlyMap<number, Buffer>> {
    const blocks = new Map<number, Buffer>();
    const from = Math.floor(Math.max(0, size - END_BYTES) / BLOCK_BYTES) * BLOCK_BYTES;
    for (let begin = from; begin < size; begin += BLOCK_BYTES)
      blocks.set(begin, await this.readBlock(begin, size));
    return blocks;
  }

  // ── pieces ──────────────────────────────────────────────────────────────────────────────────────────────────────────

  /** The piece that begins at this byte; undefined at the end. */
  pieceAt(at: number): Piece | undefined {
    if (at < 0 || at >= this.bytesNow) return undefined;
    const known = this.pieces.get(at);
    if (known !== undefined) return known;
    const { until, end } = this.endOf(at);
    const bytes = this.bytes(at, until);
    const hasReturn = end > until && bytes.at(-1) === 0x0d;
    const piece = {
      at,
      end,
      text: this.lettersOf(hasReturn ? bytes.subarray(0, -1) : bytes),
      beginsLine: at === 0 || this.byteAt(at - 1) === LINE_FEED,
    };
    // The last line of a file that is written on can still get longer.
    if (end < this.bytesNow || this.held !== undefined) {
      if (this.signsKept > SIGNS_KEPT) {
        this.pieces.clear();
        this.signsKept = 0;
      }
      this.signsKept += piece.text.length + 100;
      this.pieces.set(at, piece);
    }
    return piece;
  }

  pieceBefore(at: number): Piece | undefined {
    return at <= 0 ? undefined : this.pieceAt(this.beginOf(at - 1));
  }

  /** Where the piece begins that holds this byte. */
  beginOf(at: number): number {
    const place = Math.min(Math.max(0, at), Math.max(0, this.bytesNow - 1));
    const from = Math.max(0, place - 2 * PIECE_BYTES - 4);
    const feed = this.feedBefore(place, from);
    let begin =
      feed !== undefined
        ? feed + 1
        : from === 0
          ? 0
          : this.wholeLetter(Math.floor(place / PIECE_BYTES) * PIECE_BYTES);
    for (;;) {
      const { end } = this.endOf(begin);
      if (end > place || end >= this.bytesNow) return begin;
      begin = end;
    }
  }

  /**
   * Where the text of a piece ends, and where the next one begins. A line is cut at the round places of the file that have no line end in
   * the {@link PIECE_BYTES} before them, so that a way from above and one from below find the same pieces.
   */
  private endOf(at: number): { readonly until: number; readonly end: number } {
    const limit = Math.min((Math.ceil(at / PIECE_BYTES) + 1) * PIECE_BYTES, this.bytesNow);
    const feed = this.feedFrom(at, limit);
    if (feed !== undefined) return { until: feed, end: feed + 1 };
    if (limit === this.bytesNow) return { until: limit, end: limit };
    const end = this.wholeLetter(limit);
    return { until: end, end };
  }

  /** The place itself, or the beginning of the letter that it would cut. */
  private wholeLetter(at: number): number {
    if (this.letters === "latin1") return at;
    let begin = at;
    for (let back = 0; back < 3 && begin > 0 && isRestOfLetter(this.byteAt(begin)); back += 1)
      begin -= 1;
    return isRestOfLetter(this.byteAt(begin)) ? at : begin;
  }

  private feedFrom(from: number, until: number): number | undefined {
    for (let at = from; at < until; ) {
      const { bytes, begin } = this.block(at);
      const found = bytes.indexOf(LINE_FEED, at - begin);
      if (found >= 0) return begin + found < until ? begin + found : undefined;
      if (bytes.length === 0) return undefined;
      at = begin + bytes.length;
      if (bytes.length < BLOCK_BYTES && this.held === undefined) return undefined;
    }
    return undefined;
  }

  /** The last line end before `at`, not before `from`. */
  private feedBefore(at: number, from: number): number | undefined {
    for (let end = at; end > from; ) {
      const { bytes, begin } = this.block(end - 1);
      const found = bytes.lastIndexOf(LINE_FEED, end - 1 - begin);
      if (found >= 0) return begin + found >= from ? begin + found : undefined;
      if (begin === 0) return undefined;
      end = begin;
    }
    return undefined;
  }

  private lettersOf(bytes: Buffer): string {
    const text = bytes.toString(this.letters);
    return this.letters === "utf8"
      ? text
      : text.replace(/[\x80-\x9f]/gu, (sign) => WINDOWS_SIGNS[sign.charCodeAt(0) - 0x80]!);
  }

  // ── bytes ───────────────────────────────────────────────────────────────────────────────────────────────────────────

  private byteAt(at: number): number {
    const { bytes, begin } = this.block(at);
    return bytes[at - begin] ?? LINE_FEED;
  }

  /** The bytes from `from` up to `until`; fewer when the file got shorter. */
  bytes(from: number, until: number): Buffer {
    if (this.held !== undefined) return this.held.subarray(from, until);
    const parts: Buffer[] = [];
    for (let at = from; at < until; ) {
      const { bytes, begin } = this.block(at);
      const part = bytes.subarray(at - begin, until - begin);
      if (part.length === 0) break;
      parts.push(part);
      at += part.length;
    }
    return parts.length === 1 ? parts[0]! : Buffer.concat(parts);
  }

  private block(at: number): { readonly bytes: Buffer; readonly begin: number } {
    if (this.held !== undefined) return { bytes: this.held, begin: 0 };
    const begin = Math.floor(at / BLOCK_BYTES) * BLOCK_BYTES;
    const bytes = this.blocks.get(begin);
    if (bytes === undefined) throw new NotHere(begin);
    this.needed.add(begin);
    if (this.newest !== begin) {
      this.blocks.delete(begin);
      this.blocks.set(begin, bytes);
      this.newest = begin;
    }
    return { bytes, begin };
  }

  /** `work` walks with this signal, and before all others: a person looks at an empty row until it finds something. */
  async first(signal: AbortSignal, work: () => Promise<void>): Promise<void> {
    let end = (): void => undefined;
    const done = new Promise<void>((resolve) => {
      end = resolve;
    });
    const urgent = { signal, done };
    this.urgent = urgent;
    signal.addEventListener("abort", end, { once: true });
    try {
      await work();
    } finally {
      if (this.urgent === urgent) this.urgent = undefined;
      end();
    }
  }

  /**
   * The bytes one after the other, from `from` to the end that the file has by then, read beside the drawing. What `each` gets is only
   * good until it returns. Ends when `each` says `false`.
   */
  async walk(
    from: number,
    signal: AbortSignal,
    each: (bytes: Buffer, at: number) => boolean | void,
    until: () => number = () => this.bytesNow,
  ): Promise<void> {
    const step = this.held === undefined ? Buffer.alloc(STEP_BYTES) : undefined;
    for (let at = from; at < until() && !signal.aborted && this.isOpen; ) {
      const { urgent } = this;
      if (urgent !== undefined && urgent.signal !== signal) {
        await urgent.done;
        if (this.urgent === urgent) this.urgent = undefined;
        continue;
      }
      let bytes: Buffer;
      if (step === undefined) {
        await new Promise((resolve) => setImmediate(resolve));
        bytes = this.held!.subarray(at, Math.min(until(), at + STEP_BYTES));
      } else {
        const wanted = Math.min(step.length, until() - at);
        const have = await this.disk
          .ask(async () =>
            this.isOpen ? (await readSome(this.fd, step, 0, wanted, at)).bytesRead : 0,
          )
          .catch(() => 0);
        bytes = step.subarray(0, have);
      }
      if (signal.aborted || !this.isOpen || bytes.length === 0) return;
      if (each(bytes, at) === false) return;
      at += bytes.length;
    }
  }

  // ── lines ───────────────────────────────────────────────────────────────────────────────────────────────────────────

  /** Counts the lines of the next bytes. Bytes that are counted already are left out. */
  countIn(bytes: Buffer, at: number): void {
    if (at > this.counted) return;
    for (let from = this.counted - at; from < bytes.length; ) {
      const next = this.endsBefore.length * COUNT_BYTES - at;
      const until = Math.min(bytes.length, next);
      this.ends += feedsIn(bytes, from, until);
      from = until;
      if (until === next) this.endsBefore.push(this.ends);
    }
    this.counted = Math.max(this.counted, at + bytes.length);
  }

  /** The share of the file whose lines are counted. */
  get countedShare(): number {
    return this.bytesNow === 0 ? 1 : Math.min(1, this.counted / this.bytesNow);
  }

  get countedTo(): number {
    return this.counted;
  }

  /** All lines; undefined until they are counted. */
  get lines(): number | undefined {
    if (this.counted < this.bytesNow) return undefined;
    return this.ends + (this.isEnded ? 0 : 1);
  }

  /** Nobody is in the middle of its last line. */
  get isEnded(): boolean {
    return this.bytesNow === 0 || (this.held ?? this.tail).at(-1) === LINE_FEED;
  }

  /** The place where this line begins is known, or will never be. */
  hasCounted(line: number): boolean {
    return line - 1 <= this.ends || this.lines !== undefined;
  }

  /** The number of the line that holds this byte, from 1; undefined until the lines before it are counted. */
  lineAt(at: number): number | undefined {
    if (at > this.counted) return undefined;
    const step = Math.min(Math.floor(at / COUNT_BYTES), this.endsBefore.length - 1);
    const from = step * COUNT_BYTES;
    return this.endsBefore[step]! + feedsIn(this.bytes(from, at), 0, at - from) + 1;
  }

  /** Where a line begins; undefined when it is not there, or not counted yet. */
  beginOfLine(line: number): number | undefined {
    if (line <= 1) return line === 1 && this.bytesNow > 0 ? 0 : undefined;
    const wanted = line - 1;
    if (wanted > this.ends) return undefined;
    let low = 0;
    let high = this.endsBefore.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (this.endsBefore[middle]! < wanted) low = middle;
      else high = middle - 1;
    }
    let left = wanted - this.endsBefore[low]!;
    for (let at = low * COUNT_BYTES; at < this.counted; ) {
      const feed = this.feedFrom(at, this.counted);
      if (feed === undefined) return undefined;
      left -= 1;
      if (left === 0) return feed + 1 < this.bytesNow ? feed + 1 : undefined;
      at = feed + 1;
    }
    return undefined;
  }

  // ── what becomes of it ──────────────────────────────────────────────────────────────────────────────────────────────

  private tailNow(): Buffer {
    return Buffer.from(this.bytes(Math.max(0, this.bytesNow - TAIL_BYTES), this.bytesNow));
  }

  /** Looks whether somebody wrote to it. A file that only grew is read on; for every other change the caller opens it again. */
  look(): Promise<Fate> {
    return this.disk.ask(() => this.lookNow());
  }

  private async lookNow(): Promise<Fate> {
    if (!this.isOpen) return "same";
    let there: Stats;
    try {
      // A link that stands there now is not followed.
      there = await lstatOf(this.path);
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      return code === "ENOENT" || code === "ENOTDIR" ? "gone" : "same";
    }
    const { mark } = this;
    if (there.ino !== mark.ino || there.dev !== mark.dev) return "changed";
    if (this.held !== undefined)
      return there.size === mark.size && there.mtimeMs === mark.mtimeMs ? "same" : "changed";
    let now = await statOfOpen(this.fd).catch(() => there);
    if (now.size === this.bytesNow && now.mtimeMs !== mark.mtimeMs) {
      await pause(WRITES_MS);
      now = await statOfOpen(this.fd).catch(() => there);
      if (now.size === this.bytesNow) {
        // Of a log it can be the time alone, that some disks write down later. Everything else was written anew.
        if (!this.growsOn || !(await this.isAsBefore())) return "changed";
        this.mark = now;
        return "same";
      }
    }
    if (now.size === this.bytesNow) return "same";
    if (now.size < this.bytesNow) return "changed";
    // Written anew and longer than before: its old end stands no longer where it stood.
    const before = await readAt(this.fd, this.bytesNow - this.tail.length, this.tail.length);
    if (!before.equals(this.tail)) return "changed";
    // The new end is there before anybody knows of it, so no screen has to wait for it.
    const end = await this.readEnd(now.size);
    if (!this.isOpen) return "same";
    for (const [begin, bytes] of this.blocks)
      if (bytes.length < BLOCK_BYTES) this.blocks.delete(begin);
    for (const [begin, bytes] of end) this.blocks.set(begin, bytes);
    this.bytesNow = now.size;
    this.mark = now;
    this.tail = this.tailNow();
    return "grew";
  }

  /** What was read of it stands there still. */
  private async isAsBefore(): Promise<boolean> {
    for (const [begin, bytes] of [...this.blocks])
      if (!(await readAt(this.fd, begin, bytes.length)).equals(bytes)) return false;
    return true;
  }
}

/** Line ends from `from` up to `until`. */
export function feedsIn(bytes: Buffer, from: number, until: number): number {
  let many = 0;
  const end = Math.min(until, bytes.length);
  for (let at = from; at < end; at += 1) if (bytes[at] === LINE_FEED) many += 1;
  return many;
}
