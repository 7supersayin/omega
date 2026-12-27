/**
 * What a person looks at in a file: which part of it stands on the screen, what they look for, and what is marked. The page (FileLook.tsx)
 * draws it and is taken away whenever Omega asks something; this stays, so the same line stands there afterwards.
 *
 * A place is a byte of the file and a sign in its line, never a row of the window: a window that gets wider, lines that are counted later and
 * a log that grows leave it where it is. Nothing here goes to the model, and nothing is written.
 *
 * The disk can take its time, or not answer at all. What somebody does here is done at once when the part of the file is there, else as soon
 * as it comes, one after the other; until then the last screen stands.
 */
import path from "node:path";
import { regExpReplace } from "../../../own-fields.js";
import { cellWidth, lettersOf } from "../../cell-width.js";
import { redactApprovalVisibleText } from "../../sensitive-text-redaction.js";
import { printableLine } from "../../terminal-text-sanitizer.js";
import {
  addressesOfFile,
  type FileLines,
  type FileOfChat,
  fileNow,
  placeInFolder,
} from "../answer-files.js";
import { codeWithoutMark } from "../page.js";
import { count } from "../step-words.js";
import { guessLanguage, highlightLines, type LanguageId } from "../syntax-highlight.js";
import { after } from "./after.js";
import { untilItAnswers } from "./disk.js";
import {
  feedsIn,
  type FilePieces,
  NotHere,
  type NotRead,
  openPieces,
  type OpenOptions,
  type Piece,
} from "./file-pieces.js";
import { FindInFile } from "./find-in-file.js";
import {
  isLog,
  LogErrors,
  type LookKind,
  type LookWord,
  logWords,
  type SameErrors,
} from "./log-parts.js";
import { SEEN_OUTSIDE } from "./seen-outside.js";

/** A part of a row. `hit`: it was looked for; `this` is the one that Up and Down go on from. */
export interface LookPart extends LookWord {
  readonly hit?: "this" | "other";
}
export interface LookRow {
  readonly id: string;
  /** The number of the line; empty where a long line goes on, undefined where lines have none. */
  readonly number: string | undefined;
  readonly parts: readonly LookPart[];
  /** This is the line that was named, or gone to. */
  readonly isNamed: boolean;
}
export interface LookScreen {
  readonly rows: readonly LookRow[];
  /** Cells of the numbers at the left; 0 without them. */
  readonly numberCells: number;
  /** The first and the last line on the screen, when they are counted. */
  readonly lines: readonly [number, number] | undefined;
  /** The number of the line that was named or found, when it stands on the screen. */
  readonly marked: number | undefined;
  /** How far the end of the screen is in the file, in percent; undefined when all of it stands there. */
  readonly percent: number | undefined;
  /** Something on this screen is hidden, as keys are everywhere. */
  readonly hidesKeys: boolean;
  readonly isAtEnd: boolean;
}

/** Where the first row of the screen begins: a piece of the file, and a sign in its text. */
interface Place {
  readonly at: number;
  readonly into: number;
}

interface ShownPiece {
  readonly end: number;
  readonly text: string;
  readonly hidesKey: boolean;
  readonly words: readonly LookWord[];
  /** Where each row begins in the text. */
  readonly rows: readonly number[];
}

/** A named line stands so far down the screen. */
const ONE_THIRD = 1 / 3;
const TAB_CELLS = 4;
/** The colours of a piece of code depend on what stands before it: so many lines are looked at at the most. */
const LINES_BEFORE = 400;
/** Without a place that is known, so many. */
const LINES_GUESSED = 60;
const LINES_AT_ONCE = 200;
/** A comment or a text that is longer than this is taken for a sign that was not closed. */
const LONGEST_COMMENT_LINES = 2_000;
/** A key in several lines is looked for so many lines up. */
const KEY_LINES = 120;
/** So much text is kept as it was drawn. */
const SIGNS_KEPT = 2_000_000;
/** Colours of code cost more than they are worth in a line that nobody wrote by hand. */
const LONG_LINE = 5_000;

const HIDDEN = "[redacted]";
const HIDDEN_KEY = "[redacted private key]";
const LINE_FEED = 0x0a;
const COLOURS = /\u001b\[[\d;:]*m/gu;

/** Endings of code whose comments and texts are written as the colouring knows them. */
const LIKE_C = new Set([
  "scss",
  "less",
  "php",
  "lua",
  "sql",
  "proto",
  "gradle",
  "groovy",
  "r",
  "pl",
  "rb",
  "ex",
  "zig",
  "vue",
  "svelte",
  "astro",
  "tf",
  "hcl",
]);
/** Here only texts, numbers and yes or no get a colour, and a line that begins with "#". */
const QUIET = new Set([
  "yaml",
  "yml",
  "toml",
  "ini",
  "cfg",
  "conf",
  "env",
  "properties",
  "html",
  "htm",
  "xml",
  "svg",
  "css",
  "graphql",
]);
const NAMES: Readonly<Record<string, LanguageId>> = {
  makefile: "shell",
  dockerfile: "shell",
  ".bashrc": "shell",
  ".zshrc": "shell",
  ".gitignore": "json",
  ".npmrc": "json",
};

export function languageOf(
  file: string,
): { readonly id: LanguageId; readonly isQuiet: boolean } | undefined {
  const name = path.basename(file).toLowerCase();
  const own = NAMES[name];
  if (own !== undefined) return { id: own, isQuiet: own === "json" };
  const ending = path.extname(name).slice(1);
  if (QUIET.has(ending) || name.startsWith(".env")) return { id: "json", isQuiet: true };
  if (LIKE_C.has(ending)) return { id: "generic", isQuiet: false };
  const known = ending === "" ? "generic" : guessLanguage(ending);
  return known === "generic" ? undefined : { id: known, isQuiet: false };
}

/** A file of a chat with the line that somebody wants to see. */
export type FileAtLine = FileOfChat & { readonly line?: number | undefined };

export interface LookedAt {
  /** As the chat names it. */
  readonly name: string;
  /** The real path. */
  readonly path: string;
  readonly line?: number | undefined;
}

/** Where a file lies at this moment, for opening it. Undefined when it may not be looked at any more, or is another one. */
type WhereNow = { readonly path: string; readonly folders: readonly string[] } | "gone" | undefined;

/**
 * The file of a chat, looked at once more and opened: at the line that an answer named with it, else at the first one that Omega changed.
 * Without a look it has only its card.
 */
export async function lookAtFile(
  file: FileAtLine,
  isAsText = false,
): Promise<{ readonly look?: Looking; readonly lines: FileLines | undefined }> {
  await untilItAnswers(file.path);
  const now = SEEN_OUTSIDE.test(file.path) && !isAsText ? undefined : fileNow(file);
  if (now === undefined) return { lines: file.lines?.() };
  const folders = (): readonly string[] => {
    const root = placeInFolder(now.path)?.root;
    return root === undefined ? [] : [root];
  };
  // The path is a real one. When it leads elsewhere by now, somebody has put another file in its place.
  const again = async (): Promise<WhereNow> => {
    if (!(await untilItAnswers(now.path))) return "gone";
    return fileNow({ ...file, path: now.path })?.path === now.path
      ? { path: now.path, folders: folders() }
      : undefined;
  };
  const options = optionsFor(now.path, folders());
  const pieces = await openPieces(now.path, options);
  const lines = file.lines?.();
  if ("why" in pieces) return { lines };
  const line = file.line ?? lineOfChange(lines);
  // On this page the mouse is the terminal's, so the name carries the address that the terminal opens.
  const { href } = addressesOfFile(line === undefined ? now.path : `${now.path}:${line}`);
  const looked = { name: file.name, path: now.path, line };
  return { look: new Looking(looked, pieces, options, again, href), lines };
}

/** The first line that is changed, when the numbers are those of the file as it is now. */
function lineOfChange(lines: FileLines | undefined): number | undefined {
  if (lines?.hasNumbers !== true) return undefined;
  const [, first, rest] =
    /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@[^\n]*\n((?:.*\n?)*)/mu.exec(lines.diff) ?? [];
  if (first === undefined || rest === undefined) return undefined;
  const same = rest.split("\n").findIndex((line) => !line.startsWith(" "));
  // The whole file is new: then its beginning is the place.
  return Number(first) <= 1 && same <= 0 ? undefined : Number(first) + Math.max(0, same);
}

const optionsFor = (file: string, folders: readonly string[]): OpenOptions => ({
  folders,
  growsOn: (sample) => isLog(file, sample),
  isReal: true,
});

/** Opens a file to look at it. When it is no text, or none that may be looked at, it says why. */
export async function lookInto(
  file: LookedAt,
  folders: readonly string[],
): Promise<Looking | NotRead> {
  const options = optionsFor(file.path, folders);
  const pieces = await openPieces(file.path, options);
  return "why" in pieces
    ? pieces
    : new Looking(file, pieces, options, async () => ({ path: file.path, folders }));
}

/** A disk that takes longer for an answer: then the page says that it reads. */
const SLOW_MS = 300;
/** Keys that wait for the disk. More of them would only run past what somebody wanted to see. */
const MOST_WAITING = 8;
/** So long the keys wait at the most while hidden words are left out. */
const AT_A_TIME_MS = 10;

export class Looking {
  private readonly listeners = new Set<() => void>();
  private drawn = 0;
  private width = 80;
  private height = 20;
  private place: Place = { at: 0, into: 0 };
  /** This byte comes to stand one third down as soon as the size of the screen is known. */
  private aim: number | undefined;
  private isDrawn = false;
  private isHeld = false;
  /** The screen stays at the end while more is written. */
  private follows: boolean;
  /** Lines that came since the end was left. */
  newLines = 0;
  private named: number | undefined;
  /** A line that is not counted yet: the screen goes there when it is. */
  private waitsFor: number | undefined;
  /** Somebody asked for a line that is not there. It was not known then. */
  isLineMissing = false;
  private readonly shown = new Map<number, ShownPiece>();
  private readonly coloured = new Set<number>();
  private signsShown = 0;
  /** Places in code where no comment and no text is open. */
  private plainPlaces: number[] = [0];
  private areColoursDone = false;
  private passes = new AbortController();
  private isLooking = false;
  private isClosed = false;
  /** What somebody did that waits for a part of the file, in its order. */
  private doing: (() => void)[] = [];
  private isFetching = false;
  /** Every opening has a number: one that comes later than the next is not used any more. */
  private openings = 0;
  /** So many wait for the disk. */
  private waits = 0;
  /** The disk has not answered for a while. */
  isSlow = false;
  /** Something beside the drawing did not come to its end. */
  hasFailed = false;
  /** Omega was seen at work while this file stood there: its end is said, too. */
  sawWork = false;
  readonly isLog: boolean;
  private readonly language: ReturnType<typeof languageOf>;
  private numberCells: number;

  /** The words that somebody types. */
  words = "";
  /** The row for them is open, also before the first letter. */
  isTyping = false;
  private search: FindInFile | undefined;
  private hit: number | undefined;
  /** Only hidden words had it. */
  private hitsHidden = 0;
  /** The next one that is not hidden is looked for. */
  private isTaking = false;

  private errors: LogErrors;
  /** Above this byte nobody has looked for errors yet, and below the other one. */
  private errorsTo = Number.POSITIVE_INFINITY;
  private errorsFrom = 0;
  /** The list of what went wrong stands there instead of the log: its marked line. */
  marked: string | undefined;
  showsErrors = false;
  /** Esc leads back to that list. */
  private isFromErrors = false;
  /** Where somebody was when they opened that list. */
  private beforeErrors: { readonly place: Place; readonly follows: boolean } | undefined;
  /** The rows of that list keep their places while it is open: what comes meanwhile stands below them. */
  private order: readonly string[] = [];

  /** What somebody did with the file meanwhile. The text on the screen is still the one from before. */
  fate: "changed" | "gone" | undefined;

  constructor(
    readonly file: LookedAt,
    private pieces: FilePieces,
    private readonly options: OpenOptions,
    private readonly again: () => Promise<WhereNow>,
    /** What the terminal opens when somebody clicks on the name. */
    private readonly opens: string | undefined = undefined,
  ) {
    this.isLog = isLog(file.path, this.sample());
    this.errors = new LogErrors(pieces.letters);
    this.language = this.isLog ? undefined : languageOf(file.path);
    this.numberCells = this.cellsForNumbers();
    this.follows = this.isLog && file.line === undefined;
    if (file.line !== undefined) this.goToLine(file.line);
    this.beside(this.passThrough());
  }

  // ── for the page ────────────────────────────────────────────────────────────────────────────────────────────────────

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };
  readonly version = (): number => this.drawn;
  private changed = (): void => {
    this.drawn += 1;
    for (const listener of this.listeners) listener();
  };

  /** For work that nobody waits for: what goes wrong in it is said on the page. */
  private beside(work: Promise<unknown>): void {
    work.catch(() => {
      this.hasFailed = true;
      this.changed();
    });
  }

  /** The disk is asked for something that somebody waits for. */
  private async slowly<T>(work: Promise<T>): Promise<T> {
    this.waits += 1;
    const forgets = after(SLOW_MS, () => {
      this.isSlow = true;
      this.changed();
    });
    try {
      return await work;
    } finally {
      forgets();
      this.waits -= 1;
      if (this.waits === 0 && this.isSlow) {
        this.isSlow = false;
        this.changed();
      }
    }
  }

  /** Does what somebody wants, at once or as soon as the part of the file is there. It changes nothing before its last look into the file. */
  private act(work: () => void): void {
    if (this.isClosed && !this.pieces.isHeld) return;
    if (this.doing.length === 0) {
      try {
        return work();
      } catch (error) {
        if (!(error instanceof NotHere)) throw error;
      }
    }
    if (this.doing.length >= MOST_WAITING) return;
    this.doing.push(work);
    if (this.doing.length === 1) this.beside(this.slowly(this.doTheRest()));
  }

  private async doTheRest(): Promise<void> {
    const { doing } = this;
    for (let work = doing[0]; work !== undefined; work = doing[0]) {
      const next = work;
      await this.pieces.reads(() => {
        if (doing === this.doing) next();
      });
      doing.shift();
    }
    this.changed();
  }

  /** Somebody wants something else: what waits for the disk is not done any more. */
  private forgetWaiting(): void {
    this.doing = [];
  }

  /** Everything that reads beside the drawing ends. {@link wake} goes on. */
  close(): void {
    // Whoever left while they chose what to do comes back to a log that goes on.
    this.follows ||= this.isHeld;
    this.isHeld = false;
    this.isClosed = true;
    this.openings += 1;
    this.forgetWaiting();
    this.passes.abort();
    this.search?.stop();
    this.pieces.close();
  }

  /** Somebody comes back to a page that was left, such as from the changed lines. The last screen stands there until the file is open again. */
  wake(): void {
    if (!this.isClosed) return;
    const { follows, place, named } = this;
    const opened = this.openAgain((pieces) => {
      if (place.at > pieces.size) return { place: { at: 0, into: 0 }, follows };
      return { place: { ...place, at: pieces.beginOf(place.at) }, follows, named };
    });
    this.beside(this.slowly(opened));
  }

  /** What the terminal opens when somebody clicks on the name; nothing for a file that is another one by now. */
  get address(): string | undefined {
    return this.fate === undefined ? this.opens : undefined;
  }

  get bytes(): number {
    return this.pieces.bytesOnDisk;
  }

  get isEmpty(): boolean {
    return this.pieces.size === 0;
  }

  /** All lines, when they are counted. */
  get lineCount(): number | undefined {
    return this.pieces.lines;
  }

  get countedShare(): number {
    return this.pieces.countedShare;
  }

  /** The way through all errors has come to the beginning of the log. */
  get areErrorsCounted(): boolean {
    return this.errorsTo === 0;
  }

  get isFollowing(): boolean {
    return this.follows;
  }

  // ── what stands on the screen ───────────────────────────────────────────────────────────────────────────────────────

  /** What was drawn last, for who asks about "these lines". */
  lastScreen: LookScreen = {
    rows: [],
    numberCells: 0,
    lines: undefined,
    marked: undefined,
    percent: undefined,
    hidesKeys: false,
    isAtEnd: false,
  };

  /** The rows for a window of this size. While a part of the file is on its way, the last ones stand there. */
  screen(width: number, height: number): LookScreen {
    if (this.isClosed && !this.pieces.isHeld) return this.lastScreen;
    try {
      this.draw(width, height);
      this.pieces.trim();
    } catch (error) {
      if (!(error instanceof NotHere)) throw error;
      if (!this.isFetching) this.beside(this.slowly(this.fetch()));
    }
    return this.lastScreen;
  }

  private async fetch(): Promise<void> {
    this.isFetching = true;
    try {
      await this.pieces.reads(() => this.draw(this.width, this.height));
    } finally {
      this.isFetching = false;
    }
    this.changed();
  }

  private draw(width: number, height: number): void {
    if (width !== this.width) this.forgetShown();
    this.width = width;
    this.height = Math.max(1, height);
    this.isDrawn = true;
    if (this.aim !== undefined) this.place = this.placeFor(this.aim);
    this.aim = undefined;
    const end = this.lastTop();
    if (!this.follows && isAfter(this.place, end)) this.place = end;
    // The place itself stays as it is: a window that gets narrow and wide again shows the same row.
    const top = this.follows ? end : this.onRow(this.place);
    const pieces: Piece[] = [];
    let many = 0;
    for (
      let piece = this.pieces.pieceAt(top.at);
      piece !== undefined;
      piece = this.pieces.pieceAt(piece.end)
    ) {
      pieces.push(piece);
      many +=
        this.rowsOf(piece).length -
        (piece.at === top.at ? this.rowsOf(piece).indexOf(top.into) : 0);
      if (many >= this.height) break;
    }
    this.colour(pieces);
    const rows: LookRow[] = [];
    let line =
      pieces[0] === undefined || !this.hasNumbers ? undefined : this.pieces.lineAt(pieces[0].at);
    let hidesKeys = false;
    const first = this.pieces.lineAt(top.at);
    let last = first;
    for (const [index, piece] of pieces.entries()) {
      if (index > 0 && piece.beginsLine) {
        if (line !== undefined) line += 1;
        if (last !== undefined && rows.length < this.height) last += 1;
      }
      const shown = this.shownOf(piece);
      if (shown.hidesKey) hidesKeys = true;
      const hits = this.hitsOn(piece, shown.text);
      for (const [row, from] of shown.rows.entries()) {
        if (index === 0 && from < top.into) continue;
        if (rows.length >= this.height) break;
        const until = shown.rows[row + 1] ?? shown.text.length;
        rows.push({
          id: `${piece.at}:${from}`,
          number: !this.hasNumbers
            ? undefined
            : row === 0 && piece.beginsLine && line !== undefined
              ? count(line)
              : "",
          parts: partsOf(shown.words, hits, from, until),
          isNamed: piece.at === this.named,
        });
      }
    }
    const isWhole = top.at === 0 && top.into === 0 && end.at === 0 && end.into === 0;
    const isAtEnd = top.at === end.at && top.into === end.into;
    const until = pieces.at(-1)?.end ?? 0;
    const markedAt = this.hit ?? this.named;
    const marked =
      markedAt === undefined
        ? undefined
        : pieces.find(({ at, end }) => at <= markedAt && markedAt < end);
    this.lastScreen = {
      rows,
      numberCells: this.hasNumbers ? this.numberCells : 0,
      lines: first === undefined || last === undefined ? undefined : [first, last],
      marked: marked === undefined ? undefined : this.pieces.lineAt(marked.at),
      percent: isWhole
        ? undefined
        : isAtEnd
          ? 100
          : Math.min(99, Math.floor((until / this.pieces.size) * 100)),
      hidesKeys,
      isAtEnd,
    };
  }

  /** The lines of a log are found by their time. */
  private get hasNumbers(): boolean {
    return !this.isLog;
  }

  private get textCells(): number {
    return Math.max(4, this.width - (this.hasNumbers ? this.numberCells + NUMBER_GAP : 0));
  }

  private sample(): string {
    return this.pieces.bytes(0, 16 * 1024).toString("latin1");
  }

  /** Room for the numbers of all lines, before they are counted: it never changes, or the text would move. */
  private cellsForNumbers(): number {
    const lines = this.pieces.lines;
    if (lines !== undefined) return Math.max(3, count(lines).length);
    const sample = this.pieces.bytes(0, 256 * 1024);
    const each = sample.length / Math.max(1, feedsIn(sample, 0, sample.length));
    return Math.max(5, count((this.pieces.size / each) * 1.5).length);
  }

  /** The row that holds this place in a window of this width. */
  private onRow({ at, into }: Place): Place {
    const piece = this.pieces.pieceAt(at);
    if (piece === undefined) return this.lastTop();
    const rows = this.rowsOf(piece);
    return { at, into: rows[rowAt(rows, into)] ?? 0 };
  }

  /** The first row when the end of the file stands at the end of the screen. */
  private lastTop(): Place {
    return this.upFrom({ at: this.pieces.size, into: 0 }, this.height);
  }

  private upFrom(place: Place, rows: number): Place {
    let left = rows;
    const here = this.pieces.pieceAt(place.at);
    if (here !== undefined) {
      const all = this.rowsOf(here);
      const row = all.indexOf(place.into);
      if (row >= left) return { at: here.at, into: all[row - left]! };
      left -= Math.max(0, row);
    }
    let at = place.at;
    while (left > 0) {
      const piece = this.pieces.pieceBefore(at);
      if (piece === undefined) return { at: 0, into: 0 };
      const all = this.rowsOf(piece);
      if (all.length >= left) return { at: piece.at, into: all[all.length - left]! };
      left -= all.length;
      at = piece.at;
    }
    return { at, into: 0 };
  }

  private downFrom(place: Place, rows: number): Place {
    let left = rows;
    let piece = this.pieces.pieceAt(place.at);
    let row = piece === undefined ? 0 : Math.max(0, this.rowsOf(piece).indexOf(place.into));
    while (piece !== undefined) {
      const all = this.rowsOf(piece);
      if (row + left < all.length) return { at: piece.at, into: all[row + left]! };
      left -= all.length - row;
      row = 0;
      const next = this.pieces.pieceAt(piece.end);
      if (next === undefined) return this.lastTop();
      piece = next;
    }
    return this.lastTop();
  }

  private rowsOf(piece: Piece): readonly number[] {
    return this.shownOf(piece).rows;
  }

  private shownOf(piece: Piece): ShownPiece {
    const known = this.shown.get(piece.at);
    // The last line of a log can still get longer.
    if (known !== undefined && known.end === piece.end) return known;
    const { text, hidesKey } = this.readable(piece);
    const words: readonly LookWord[] = this.isLog ? logWords(text) : [{ text, kind: "plain" }];
    const shown = { end: piece.end, text, hidesKey, words, rows: rowStarts(text, this.textCells) };
    if (this.signsShown > SIGNS_KEPT) this.forgetShown();
    this.signsShown += text.length + 200;
    this.shown.set(piece.at, shown);
    return shown;
  }

  private forgetShown(): void {
    this.shown.clear();
    this.coloured.clear();
    this.signsShown = 0;
  }

  /** A line as it may stand on a screen: no sign in it moves the cursor, turns the text, or is there without being seen. */
  private readable(piece: Piece): { readonly text: string; readonly hidesKey: boolean } {
    let text = piece.at === 0 ? piece.text.replace(/^\ufeff/u, "") : piece.text;
    if (this.isLog) {
      text = text.replace(COLOURS, "");
      // A program that writes its progress over itself: the last state is what a terminal would show.
      if (text.includes("\r")) {
        const states = text.split("\r").filter((part) => part.trim() !== "");
        text = states.at(-1) ?? "";
      }
    }
    const open = this.isInKey(piece)
      ? HIDDEN_KEY
      : this.withoutTornKeys(piece, redactApprovalVisibleText(text));
    return { text: onScreen(open), hidesKey: open !== text };
  }

  /** Where a very long line is cut, each part alone can hold half a key that no rule knows. */
  private withoutTornKeys(piece: Piece, text: string): string {
    let open = text;
    const before = piece.beginsLine ? undefined : this.pieces.pieceBefore(piece.at);
    if (before !== undefined && isKeyAcross(before.text, piece.text)) {
      const end = open.search(/\s/u);
      open = HIDDEN + (end < 0 ? "" : open.slice(end));
    }
    const next = this.pieces.pieceAt(piece.end);
    if (next?.beginsLine === false && isKeyAcross(piece.text, next.text)) {
      let begin = open.length;
      while (begin > 0 && /\S/u.test(open[begin - 1]!)) begin -= 1;
      open = open.slice(0, begin) + HIDDEN;
    }
    return open;
  }

  /** A line of a private key: the rule for keys needs all of it, and here only some lines are read. */
  private isInKey(piece: Piece): boolean {
    if (!/^[A-Za-z0-9+/=]+$/u.test(piece.text.trim())) return false;
    let before = this.pieces.pieceBefore(piece.at);
    for (let lines = 0; before !== undefined && lines < KEY_LINES; lines += 1) {
      if (/-----END /u.test(before.text)) return false;
      if (/-----BEGIN [A-Z ]*PRIVATE KEY/u.test(before.text)) return true;
      // Between its first line and the key itself an older kind of key has two lines about its lock.
      if (!/^(?:[A-Za-z0-9+/=]*|[A-Za-z-]+: .*)$/u.test(before.text.trim())) return false;
      before = this.pieces.pieceBefore(before.at);
    }
    return false;
  }

  // ── colours ─────────────────────────────────────────────────────────────────────────────────────────────────────────

  /** Gives the pieces on the screen their colours. What stands before them says whether a comment is open there. */
  private colour(pieces: readonly Piece[]): void {
    const { language } = this;
    const [first] = pieces;
    if (language === undefined || first === undefined) return;
    const isLong = ({ text }: Piece): boolean => text.length > LONG_LINE;
    if (pieces.every((piece) => this.coloured.has(piece.at) || isLong(piece))) return;
    const before: string[] = [];
    let place = 0;
    for (const plain of this.plainPlaces) if (plain <= first.at) place = plain;
    const most = this.areColoursDone ? LONGEST_COMMENT_LINES + LINES_AT_ONCE : LINES_BEFORE;
    const known = this.linesFrom(place, first.at, most);
    if (known !== undefined) before.push(...known);
    else {
      let piece = this.pieces.pieceBefore(first.at);
      for (let lines = 0; piece !== undefined && lines < LINES_GUESSED; lines += 1) {
        before.unshift(piece.text);
        piece = this.pieces.pieceBefore(piece.at);
      }
    }
    const texts = pieces.map((piece) => this.shownOf(piece).text);
    const colours = highlightLines(
      [...before, ...texts].map((text) => (text.length > LONG_LINE ? "" : text)),
      language.id,
    ).slice(before.length);
    for (const [index, piece] of pieces.entries()) {
      const shown = this.shownOf(piece);
      if (shown.text.length > LONG_LINE) continue;
      const words: readonly LookWord[] =
        language.isQuiet && /^\s*[#;]/u.test(shown.text)
          ? [{ text: shown.text, kind: "comment" }]
          : colours[index]!;
      this.shown.set(piece.at, { ...shown, words });
      this.coloured.add(piece.at);
    }
  }

  /** The lines from `from` up to `until`; undefined when they are too many. */
  private linesFrom(from: number, until: number, most: number): string[] | undefined {
    const lines: string[] = [];
    for (let at = from; at < until; ) {
      const piece = this.pieces.pieceAt(at);
      if (piece === undefined) break;
      lines.push(piece.text);
      if (lines.length > most) return undefined;
      at = piece.end;
    }
    return lines;
  }

  /** Finds the places where no comment and no text is open, so that the colours of a later part are right. */
  private async findPlainPlaces(signal: AbortSignal): Promise<void> {
    const { language } = this;
    if (language === undefined || language.id === "json" || !this.pieces.isHeld) return;
    let from = 0;
    let most = LINES_AT_ONCE;
    while (from < this.pieces.size) {
      await new Promise((resolve) => setImmediate(resolve));
      if (signal.aborted) return;
      const lines: string[] = [];
      let at = from;
      while (lines.length < most) {
        const piece = this.pieces.pieceAt(at);
        if (piece === undefined) break;
        lines.push(piece.text.length > LONG_LINE ? "" : piece.text);
        at = piece.end;
      }
      // One letter more: when it has no colour, nothing is open before it.
      const last = highlightLines([...lines, "x"], language.id).at(-1);
      const isPlain = last?.[0]?.kind === "plain";
      if (!isPlain && most < LONGEST_COMMENT_LINES && at < this.pieces.size) {
        most *= 2;
        continue;
      }
      this.plainPlaces.push(at);
      from = at;
      most = LINES_AT_ONCE;
    }
    this.areColoursDone = true;
    if (this.coloured.size > 0) {
      this.coloured.clear();
      this.changed();
    }
  }

  // ── reading on ──────────────────────────────────────────────────────────────────────────────────────────────────────

  scroll(rows: number): void {
    this.act(() => {
      const from = this.follows ? this.lastTop() : this.onRow(this.place);
      this.goTo(rows < 0 ? this.upFrom(from, -rows) : this.downFrom(from, rows));
    });
  }

  page(by: 1 | -1): void {
    this.scroll(by * Math.max(1, this.height - 2));
  }

  toBeginning(): void {
    this.act(() => this.goTo({ at: 0, into: 0 }));
  }

  toEnd(): void {
    this.act(() => this.goTo(this.lastTop()));
  }

  private goTo(place: Place): void {
    const end = this.lastTop();
    const isEnd = !isAfter(end, place);
    this.place = isEnd ? end : place;
    this.follows = this.isLog && isEnd;
    if (this.follows) this.newLines = 0;
    this.changed();
  }

  private stand(): void {
    if (this.follows) this.place = this.lastTop();
    this.follows = false;
  }

  /** While somebody chooses what to do, the lines that they choose it for do not run away. */
  hold(isHeld: boolean): void {
    this.act(() => {
      const { follows } = this;
      if (isHeld) this.stand();
      else if (this.isHeld) this.goTo(this.lastTop());
      this.isHeld = isHeld && follows;
    });
  }

  /** The line at this byte, one third down the screen; where it is when it stands there already. */
  private show(at: number, isAlways = false): void {
    if (!this.isDrawn) {
      this.aim = at;
      return;
    }
    const piece = this.pieces.pieceAt(this.pieces.beginOf(at));
    if (piece === undefined) return;
    if (!isAlways && this.isOnScreen(piece, this.rowOfByte(piece, at))) return;
    this.goTo(this.placeFor(at));
  }

  private placeFor(at: number): Place {
    const piece = this.pieces.pieceAt(this.pieces.beginOf(at));
    if (piece === undefined) return this.lastTop();
    const into = this.rowsOf(piece)[this.rowOfByte(piece, at)] ?? 0;
    return this.upFrom({ at: piece.at, into }, Math.floor(this.height * ONE_THIRD));
  }

  private isOnScreen(piece: Piece, row = 0): boolean {
    const top = this.follows ? this.lastTop() : this.onRow(this.place);
    if (piece.at < top.at) return false;
    let one = this.pieces.pieceAt(top.at);
    let above = one === undefined ? 0 : -this.rowsOf(one).indexOf(top.into);
    while (one !== undefined && above < this.height) {
      if (one.at === piece.at) return above + row >= 0 && above + row < this.height;
      above += this.rowsOf(one).length;
      one = this.pieces.pieceAt(one.end);
    }
    return false;
  }

  /** In a long line: about the row that holds this byte. */
  private rowOfByte(piece: Piece, at: number): number {
    const rows = this.rowsOf(piece);
    const signs = this.pieces.bytes(piece.at, at).toString(this.pieces.letters).length;
    return rowAt(rows, signs);
  }

  /** Goes to a line and marks it. False: the file has no such line; undefined: its lines are not counted yet, and it goes there then. */
  goToLine(line: number): boolean | undefined {
    this.waitsFor = undefined;
    this.isLineMissing = false;
    const { lines } = this.pieces;
    if (line < 1 || (lines !== undefined && line > lines)) return false;
    if (!this.pieces.hasCounted(line)) {
      this.waitsFor = line;
      return undefined;
    }
    this.act(() => {
      const at = this.pieces.beginOfLine(line);
      if (at === undefined) return;
      this.follows = false;
      this.named = at;
      this.show(at, true);
    });
    return true;
  }

  /** The number of the line that was named or found, when it stands on the screen. */
  get markedLine(): number | undefined {
    return this.lastScreen.marked;
  }

  // ── looking for words ───────────────────────────────────────────────────────────────────────────────────────────────

  /** Only digits: the number of a line. */
  get wantedLine(): number | undefined {
    return /^\d{1,12}$/u.test(this.words) && this.search === undefined
      ? Number(this.words)
      : undefined;
  }

  type(text: string): void {
    this.setWords(this.words + text);
  }

  erase(): void {
    this.setWords(lettersOf(this.words).slice(0, -1).join(""));
  }

  /** Opens the row for the words, or closes it: then nothing is looked for. */
  setTyping(isTyping: boolean): void {
    this.isTyping = isTyping;
    this.setWords("");
  }

  setWords(words: string): void {
    this.words = words;
    if (words !== "") this.isTyping = true;
    this.search?.stop();
    this.search = undefined;
    this.hit = undefined;
    this.hitsHidden = 0;
    this.isTaking = false;
    this.showsErrors = false;
    if (words !== "" && !/^\d+$/u.test(words)) this.beginSearch();
    this.changed();
  }

  /** Looks for these signs in the text, digits too. */
  beginSearch(): void {
    const { words } = this;
    if (words.trim() === "") return;
    this.act(() => {
      if (words !== this.words) return;
      // What was found stands still, also while more is written.
      const isAtEnd = this.follows || this.isHeld;
      this.stand();
      this.isHeld = false;
      const search: FindInFile = new FindInFile(this.pieces, words, this.place.at, () => {
        if (search !== this.search) return;
        if (this.hit === undefined && !this.isTaking)
          this.take(search.nearest(isAtEnd), isAtEnd ? -1 : 1);
        this.changed();
      });
      this.search?.stop();
      this.search = search;
      void search.start();
      this.changed();
    });
  }

  get isSearching(): boolean {
    return this.search !== undefined;
  }

  nextHit(by: 1 | -1): void {
    const { search, hit } = this;
    if (search === undefined || hit === undefined || this.isTaking) return;
    this.take(search.beside(hit, by), by);
    this.changed();
  }

  /**
   * Marks this one. One that stands only in hidden words is left out, and the next one is taken. There can be very many of them, so the keys
   * have their turn in between.
   */
  private take(hit: number | undefined, by: 1 | -1): void {
    const { search } = this;
    if (search === undefined) return;
    const until = performance.now() + AT_A_TIME_MS;
    let at = hit;
    const { pieces } = this;
    const goesOn = async (after: Promise<unknown>): Promise<void> => {
      await after;
      if (search === this.search && pieces === this.pieces && !this.isClosed) this.take(at, by);
    };
    this.isTaking = true;
    try {
      while (at !== undefined && !this.isSeen(at)) {
        const next = search.beside(at, by);
        search.leaveOut(at);
        this.hitsHidden += 1;
        at = next === at ? undefined : next;
        if (performance.now() > until)
          return this.beside(goesOn(new Promise((resolve) => setImmediate(resolve))));
      }
      if (at !== undefined) this.show(at);
    } catch (error) {
      if (!(error instanceof NotHere)) throw error;
      const there = pieces.reads(() => void pieces.bytes(error.begin, error.begin + 1));
      return this.beside(goesOn(this.slowly(there)));
    }
    this.hit = at;
    this.isTaking = false;
    this.changed();
  }

  private isSeen(at: number): boolean {
    const piece = this.pieces.pieceAt(this.pieces.beginOf(at));
    return piece !== undefined && placesOf(this.shownOf(piece).text, this.words).length > 0;
  }

  /** What the search says: which one of how many. */
  get found():
    | {
        readonly number: number | undefined;
        readonly count: number;
        readonly share: number;
        readonly isCut: boolean;
        readonly isDone: boolean;
        readonly hasFailed: boolean;
        readonly hidden: number;
      }
    | undefined {
    const { search, hit } = this;
    if (search === undefined) return undefined;
    return {
      number: hit === undefined ? undefined : search.numberOf(hit),
      count: search.count,
      share: search.share,
      isCut: search.isCut,
      isDone: !this.isTaking && (search.isDone || search.isCut),
      hasFailed: search.hasFailed,
      hidden: this.hitsHidden,
    };
  }

  private hitsOn(
    piece: Piece,
    text: string,
  ): readonly { readonly from: number; readonly until: number; readonly isThis: boolean }[] {
    if (this.search === undefined) return [];
    const places = placesOf(text, this.words);
    if (places.length === 0) return [];
    let current = -1;
    const { hit } = this;
    if (hit !== undefined && hit >= piece.at && hit < piece.end) {
      // The same one of those in the line: a tab or a hidden key before it moves it to the side.
      const before = this.pieces.bytes(piece.at, hit).toString(this.pieces.letters);
      current = Math.min(placesOf(before, this.words).length, places.length - 1);
    }
    return places.map((from, index) => ({
      from,
      until: from + this.words.length,
      isThis: index === current,
    }));
  }

  // ── what went wrong ─────────────────────────────────────────────────────────────────────────────────────────────────

  openErrors(): void {
    if (!this.isFromErrors) {
      this.beforeErrors = { place: this.place, follows: this.follows };
      this.order = this.errors.all().map(({ key }) => key);
    }
    this.showsErrors = true;
    this.isFromErrors = false;
    this.marked ??= this.order[0];
    this.changed();
  }

  closeErrors(): void {
    this.showsErrors = false;
    const { beforeErrors } = this;
    if (beforeErrors !== undefined) {
      this.place = beforeErrors.place;
      this.follows = beforeErrors.follows;
      if (this.follows) this.newLines = 0;
    }
    this.named = undefined;
    this.changed();
  }

  moveMark(by: number): void {
    const all = this.inOrder();
    const at = Math.max(
      0,
      all.findIndex(({ key }) => key === this.marked),
    );
    this.marked = all[Math.min(Math.max(0, at + by), all.length - 1)]?.key;
    this.changed();
  }

  /** Shows the marked error among its neighbours. */
  openError(): void {
    const error = this.errors.all().find(({ key }) => key === this.marked);
    if (error === undefined) return;
    this.act(() => {
      const named = this.pieces.beginOf(error.at);
      this.follows = false;
      this.show(error.at, true);
      this.showsErrors = false;
      this.isFromErrors = true;
      this.follows = false;
      this.named = named;
      this.changed();
    });
  }

  /** One step back. False: there is none here, and the page closes. */
  back(): boolean {
    this.forgetWaiting();
    if (this.isTyping) {
      this.setTyping(false);
      return true;
    }
    if (this.showsErrors) {
      this.closeErrors();
      return true;
    }
    if (this.isFromErrors) {
      this.openErrors();
      return true;
    }
    return false;
  }

  private inOrder(): readonly SameErrors[] {
    const all = this.errors.all();
    if (!this.showsErrors) return all;
    const places = new Map(this.order.map((key, place) => [key, place]));
    const placeOf = ({ key }: SameErrors): number => places.get(key) ?? places.size;
    return [...all].sort((a, b) => placeOf(a) - placeOf(b));
  }

  get errorCount(): number {
    return this.errors.count;
  }

  /** The newest first, as they may stand on the screen. */
  allErrors(): readonly SameErrors[] {
    return this.inOrder().map((one) => ({
      ...one,
      text: onScreen(redactApprovalVisibleText(one.text.replace(COLOURS, ""))),
    }));
  }

  // ── beside the drawing ──────────────────────────────────────────────────────────────────────────────────────────────

  /** Counts the lines, looks for what went wrong, and finds where colours begin. */
  private async passThrough(): Promise<void> {
    const { signal } = this.passes;
    const { pieces } = this;
    this.beside(this.findPlainPlaces(signal));
    if (this.isLog) this.beside(this.findErrors(signal));
    let said = performance.now();
    await pieces.walk(pieces.countedTo, signal, (bytes, at) => {
      pieces.countIn(bytes, at);
      this.goToAwaited();
      if (performance.now() - said < SAID_EVERY_MS) return;
      said = performance.now();
      this.changed();
    });
    if (!signal.aborted) this.changed();
  }

  /** Somebody asked for a line before it was counted. */
  private goToAwaited(): void {
    const { waitsFor } = this;
    if (waitsFor !== undefined && this.goToLine(waitsFor) === false) this.isLineMissing = true;
  }

  /** From the end upwards: the newest is what a person asks for. */
  private async findErrors(signal: AbortSignal): Promise<void> {
    let said = performance.now();
    const { pieces } = this;
    // A last line that is not whole yet is looked at when the rest of it comes.
    const whole = await pieces.reads(() =>
      pieces.isEnded ? pieces.size : (pieces.pieceBefore(pieces.size)?.at ?? pieces.size),
    );
    if (whole === undefined || signal.aborted) return;
    this.errorsFrom = whole;
    for (let until = whole; until > 0; ) {
      const end = until;
      const begin = await pieces.reads(() =>
        end <= ERRORS_STEP ? 0 : pieces.beginOf(end - ERRORS_STEP),
      );
      if (begin === undefined || signal.aborted) return;
      const parts: Buffer[] = [];
      await pieces.walk(
        begin,
        signal,
        (bytes) => void parts.push(Buffer.from(bytes)),
        () => end,
      );
      if (signal.aborted) return;
      this.errors.lookThrough(Buffer.concat(parts), begin);
      this.errorsTo = begin;
      until = begin < until ? begin : 0;
      if (performance.now() - said < SAID_EVERY_MS && until > 0) continue;
      said = performance.now();
      this.changed();
    }
    this.errorsTo = 0;
  }

  /** Looks whether somebody wrote to the file, some times in a second while the page is there. */
  async tick(): Promise<void> {
    if (this.isLooking || this.isClosed) return;
    this.isLooking = true;
    const { pieces } = this;
    const before = pieces.size;
    const { signal } = this.passes;
    try {
      const fate = await pieces.look();
      if (signal.aborted || pieces !== this.pieces) return;
      if (fate === "same") return;
      if (fate === "grew") return await this.grewFrom(before, signal);
      // A log that begins anew, as many do each night, is followed on.
      if (fate === "changed" && this.follows)
        return void (await this.openAgain(() => ({ place: this.place, follows: true })));
      if (this.fate === fate) return;
      this.fate = fate;
      this.changed();
    } catch {
      this.hasFailed = true;
      this.changed();
    } finally {
      this.isLooking = false;
    }
  }

  private async grewFrom(before: number, signal: AbortSignal): Promise<void> {
    const { pieces } = this;
    let rest = Buffer.alloc(0);
    await pieces.walk(this.isLog ? this.errorsFrom : before, signal, (bytes, at) => {
      if (!this.follows) this.newLines += feedsIn(bytes, Math.max(0, before - at), bytes.length);
      pieces.countIn(bytes, at);
      if (!this.isLog) return;
      const joined = Buffer.concat([rest, bytes]);
      const feed = joined.lastIndexOf(LINE_FEED) + 1;
      if (feed > 0) this.errors.lookThrough(joined.subarray(0, feed), at - rest.length);
      rest = Buffer.from(joined.subarray(feed));
      this.errorsFrom = at + bytes.length - rest.length;
    });
    if (signal.aborted) return;
    this.goToAwaited();
    void this.search?.grewFrom(before);
    if (this.follows) this.newLines = 0;
    this.changed();
  }

  /** Reads the file as it is now, at the same line. */
  async showNow(): Promise<Opened> {
    const line = await this.pieces.reads(() => this.pieces.lineAt(this.place.at));
    return this.slowly(
      this.openAgain((pieces) => {
        const { follows, place } = this;
        const at =
          line === undefined || follows
            ? undefined
            : pieces.beginOfLine(Math.min(line, pieces.lines ?? line));
        return {
          follows,
          place: at === undefined ? { ...place, at: pieces.beginOf(place.at) } : { at, into: 0 },
        };
      }),
    );
  }

  /** Opens it again after the same look as the first time. Nothing of the old one goes before the new one is there. */
  private async openAgain(
    standsAt: (pieces: FilePieces) => {
      readonly place: Place;
      readonly follows: boolean;
      readonly named?: number | undefined;
    },
  ): Promise<Opened> {
    this.openings += 1;
    const opening = this.openings;
    const isLast = (): boolean => opening === this.openings;
    const now = await this.again();
    const pieces =
      now === undefined || now === "gone"
        ? { why: now }
        : await openPieces(now.path, { ...this.options, folders: now.folders });
    if ("why" in pieces) {
      if (!isLast()) return "there";
      const isGone = pieces.why === "gone";
      this.fate = isGone ? "gone" : "changed";
      this.changed();
      return isGone ? "gone" : "another";
    }
    const stands = await pieces.reads(() => standsAt(pieces));
    if (!isLast() || stands === undefined) {
      pieces.close();
      return "there";
    }
    this.passes.abort();
    this.pieces.close();
    this.pieces = pieces;
    this.passes = new AbortController();
    this.isClosed = false;
    this.fate = undefined;
    this.hasFailed = false;
    this.place = stands.place;
    this.follows = stands.follows;
    this.named = stands.named;
    this.newLines = 0;
    this.forgetShown();
    this.plainPlaces = [0];
    this.areColoursDone = false;
    this.errors = new LogErrors(pieces.letters);
    this.errorsTo = Number.POSITIVE_INFINITY;
    this.numberCells = Math.max(this.numberCells, this.cellsForNumbers());
    const { words } = this;
    if (words !== "") this.setWords(words);
    this.beside(this.passThrough());
    this.changed();
    return "there";
  }
}

/** `another`: something stands in its place that is not looked at. The old text stays then. */
export type Opened = "there" | "gone" | "another";

/** Between the numbers and the text. */
export const NUMBER_GAP = 2;
/** The page is drawn so often at the most while something is counted. */
const SAID_EVERY_MS = 100;
const ERRORS_STEP = 1024 * 1024;

/** The row that holds this sign. */
function rowAt(rows: readonly number[], sign: number): number {
  let row = 0;
  while (row + 1 < rows.length && rows[row + 1]! <= sign) row += 1;
  return row;
}

/** Words are kept whole when that leaves less than a third of the row empty. */
const NEAR_THE_EDGE = 2 / 3;

const isAfter = (a: Place, b: Place): boolean => a.at > b.at || (a.at === b.at && a.into > b.into);

/** Where the words stand in a text, one behind the other. Capital letters do not matter. */
function placesOf(text: string, words: string): number[] {
  const low = text.toLowerCase();
  const wanted = words.toLowerCase();
  const places: number[] = [];
  for (let at = low.indexOf(wanted); at >= 0; at = low.indexOf(wanted, at + wanted.length))
    places.push(at);
  return places;
}

/**
 * Where each row begins when a text is broken at the edge of the window: behind a blank when one is near, else between any two letters.
 * Nothing is left out, so a place in the row is a place in the text.
 */
function rowStarts(text: string, cells: number): number[] {
  const starts = [0];
  if (/^[\x20-\x7e]*$/u.test(text)) {
    for (let from = 0; from + cells < text.length; ) {
      const blank = text.lastIndexOf(" ", from + cells - 1);
      from = blank >= from + cells * NEAR_THE_EDGE ? blank + 1 : from + cells;
      starts.push(from);
    }
    return starts;
  }
  let used = 0;
  let at = 0;
  for (const letter of lettersOf(text)) {
    const wide = cellWidth(letter);
    if (used + wide > cells && used > 0) {
      starts.push(at);
      used = 0;
    }
    used += wide;
    at += letter.length;
  }
  return starts;
}

const onScreen = (text: string): string => codeWithoutMark(printableLine(withoutTabs(text)));

/** So many signs on both sides of a cut hold a key and the word before it. */
const ACROSS = 300;
function isKeyAcross(before: string, after: string): boolean {
  const [end, begin] = [before.slice(-ACROSS), after.slice(0, ACROSS)];
  return (
    redactApprovalVisibleText(end + begin) !==
    redactApprovalVisibleText(end) + redactApprovalVisibleText(begin)
  );
}

function withoutTabs(text: string): string {
  if (!text.includes("\t")) return text;
  let cells = 0;
  let out = "";
  for (const [index, part] of text.split("\t").entries()) {
    if (index > 0) {
      const wide = TAB_CELLS - (cells % TAB_CELLS);
      out += " ".repeat(wide);
      cells += wide;
    }
    out += part;
    cells += cellWidth(part);
  }
  return regExpReplace(out, /\t/gu, " ");
}

/** The words of a row with their colours, and among them what was looked for. */
function partsOf(
  words: readonly LookWord[],
  hits: readonly { readonly from: number; readonly until: number; readonly isThis: boolean }[],
  from: number,
  until: number,
): readonly LookPart[] {
  const parts: LookPart[] = [];
  let at = 0;
  for (const { text, kind } of words) {
    const end = at + text.length;
    let begin = Math.max(at, from);
    const last = Math.min(end, until);
    while (begin < last) {
      const hit = hits.find((one) => one.until > begin && one.from < last);
      const isIn = hit !== undefined && hit.from <= begin;
      const stop = hit === undefined ? last : Math.min(last, isIn ? hit.until : hit.from);
      parts.push({
        text: text.slice(begin - at, stop - at),
        kind,
        ...(isIn ? { hit: hit.isThis ? ("this" as const) : ("other" as const) } : {}),
      });
      begin = stop;
    }
    at = end;
    if (at >= until) break;
  }
  return parts;
}

export type { LookKind };
