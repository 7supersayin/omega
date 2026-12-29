/**
 * The whole output of a command, for the person: masked as everything on the screen is, on the card as far as a card
 * holds it, and all of it in the file beside the chat (tool-output-artifacts.ts). A long one is masked piece by piece
 * while the chat goes on, so that neither the screen nor the memory has to wait for it.
 */
import { redactFindings, scanSecretsAndPii } from "@omega/memory";
import type { OutputListener, PrintedOutput } from "../printed-output.js";
import { lastReasonIn, reasonIn } from "./failure-reason.js";
import { commandPrinted } from "./keys-at-once.js";
import { apart } from "./less-memory.js";
import { failureLines, lastLines, linesOf, plural } from "./step-words.js";

/** What the rows say about an output without reading it again. */
export interface OutputFacts {
  readonly lines: number;
  /** So many of them can be opened, when the middle of a very long output was not kept. */
  readonly kept?: number;
  /** Its last lines; of a command that failed, the one that says why with those behind it. */
  readonly end: readonly string[];
  readonly why?: string;
  /** Of a command that failed: the last line that says why, when several of its commands said something wrong. */
  readonly lastWhy?: string;
  /** What stood on stderr of a command that failed: the line there that says why, or an empty text when none does. */
  readonly errors?: string;
}

/** Where the output is kept. It can be long: it comes in pieces. */
export interface OutputFile {
  readonly outputPath: string;
  /** False when nothing more can be written. */
  readonly append: (text: string) => boolean;
  readonly end: () => void;
  /** Takes the file away again and gives its room back. */
  readonly remove?: () => void;
}

export interface WholeOutputOptions {
  /** Hides keys and paths in a text and keeps its lines. Throws when it cannot know the keys. */
  readonly mask: (text: string) => string;
  /** The characters a card holds. A longer output goes to a file. */
  readonly cardChars: number;
  readonly failed: boolean;
  /** `chars`: so long will the file be, about. */
  readonly open: (first: string, chars: number) => OutputFile | undefined;
  /** Characters that a file may still hold. */
  readonly room: () => number;
}

export interface WholeOutput {
  readonly output: string;
  readonly outputPath?: string;
  readonly facts: OutputFacts;
  /** The file has all of it. */
  readonly saved: Promise<void>;
}

/** What the files of one chat may hold of whole outputs. */
export const OUTPUT_CHARS_KEPT = 512 * 1024 * 1024;
/** Longer than a private key, the longest secret there is. */
const REACH = 8_192;
const PIECE = 64 * 1024;
/** A line of this length is cut between two pieces. */
const LONG_LINE = 4 * PIECE;
/** So much is masked in one go. */
const AT_ONCE = 2 * PIECE;
/** What is masked while the chat goes on comes in smaller pieces: a key waits for one of them at most. */
const SMALL_PIECE = 24 * 1024;
/** So much of it stays in the memory beside the file. */
const SHOWN = 64_000;
/** Characters at the beginning and at the end in which the reason of a failure is looked for. */
const LOOKED_AT = 4 * 1024 * 1024;

/** A long output takes some steps, and the keys have their turn in between: then it is a promise. */
export function wholeOutput(
  printed: PrintedOutput,
  options: WholeOutputOptions,
): WholeOutput | undefined | Promise<WholeOutput | undefined> {
  const plain = (text: string): string => (printed.lines === undefined ? text : withPlainGap(text));
  const mask = (text: string): string =>
    options.mask(withoutSecrets(withoutOldFrames(plain(text))));
  if (printed.stdout.length + printed.stderr.length <= AT_ONCE)
    return shortOutput(joined(printed), printed.stderr, mask, options);
  return longOutput(printed, mask, options);
}

const joined = ({ stdout, stderr }: Pick<PrintedOutput, "stdout" | "stderr">): string =>
  [stdout, stderr]
    .map((text) => text.trimEnd())
    .filter((text) => text !== "")
    .join("\n");

function shortOutput(
  raw: string,
  stderr: string,
  mask: (text: string) => string,
  options: WholeOutputOptions,
): WholeOutput | undefined {
  if (raw === "") return undefined;
  const text = mask(raw);
  const facts = keptFacts({
    ...factsOf(text, options.failed, linesOf(text).all),
    ...lastReason(text, options.failed),
    ...errorsOf(stderr, reasonIn(stderr), options.failed, mask),
  });
  if (text.length <= options.cardChars) return { output: text, facts, saved: Promise.resolve() };
  const file = options.open(text, text.length);
  file?.end();
  return {
    output: beginning(text),
    ...(file === undefined ? {} : { outputPath: file.outputPath }),
    facts,
    saved: Promise.resolve(),
  };
}

async function longOutput(
  printed: PrintedOutput,
  mask: (text: string) => string,
  options: WholeOutputOptions,
): Promise<WholeOutput | undefined> {
  await pause();
  const raw = joined(printed);
  await pause();
  if (raw.length <= AT_ONCE) return shortOutput(raw, printed.stderr, mask, options);
  const pieces = piecesOf(raw, mask, SMALL_PIECE);
  let first = "";
  while (first.length <= SHOWN) {
    const next = pieces.next();
    if (next.done === true) break;
    first += next.value;
    await pause();
  }
  const found = keptFacts({
    ...(await longFacts(raw, mask, options.failed)),
    ...errorsOf(printed.stderr, await reasonAt(printed.stderr), options.failed, mask),
  });
  const facts =
    printed.lines === undefined || printed.lines <= found.lines
      ? found
      : { ...found, lines: printed.lines, kept: found.lines };
  const file = options.open(first, raw.length);
  return {
    output: beginning(first),
    ...(file === undefined ? {} : { outputPath: file.outputPath }),
    facts,
    saved: file === undefined ? Promise.resolve() : write(file, pieces, options.room),
  };
}

/** The first and the last lines of a long output of the person's own `! command`, masked. */
export interface OutputEnds {
  readonly top: readonly string[];
  readonly end: readonly string[];
  /** What stands between the two. An output of very long lines can miss characters and no line. */
  readonly lines: number;
  readonly chars: number;
  /** All lines of the output. */
  readonly all: number;
  /** The row that says so. */
  readonly gap: string;
  /** The file has all of it, or will have soon. */
  readonly outputPath?: string;
  /** A part of it is out of a file with passwords. Its name can stand in the middle, and the end below it is of that file. */
  readonly holdsPasswords?: boolean;
}

/** `… 4,812 more lines`: what stands between two parts of an output. */
export const moreOfIt = (lines: number, chars: number): string =>
  `… ${lines > 0 ? plural(lines, "more line") : plural(chars, "more character")}`;

/** An output up to this length is masked and drawn whole; each of its rows holds a few characters more. */
const SHORT = 32 * 1024;
const TOP = 4 * 1024;
const END = 8 * 1024;
/** Many very short lines take longer to draw than to read. */
const TOP_LINES = 200;
const END_LINES = 800;
const COUNTED_AT_ONCE = 1024 * 1024;

const isShort = (text: string): boolean =>
  text.length <= SHORT && text.length + 4 * countLineEnds(text, 0, text.length) <= SHORT;

/** The keys and the clock of the chat come first. */
export const pause = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/**
 * Undefined when the output is short. Of a long one only the ends are masked before the chat says how the command ended; the file
 * gets all of it afterwards. No step of this takes long, however much was printed.
 */
export async function outputEnds(
  { stdout, stderr }: Pick<PrintedOutput, "stdout" | "stderr">,
  options: Pick<WholeOutputOptions, "mask" | "open" | "room">,
): Promise<OutputEnds | undefined> {
  if (isShort(stdout) && isShort(stderr) && isShort(stdout + stderr)) return undefined;
  await pause();
  const raw = joined({ stdout, stderr });
  const mask = (text: string): string =>
    options.mask(withoutSecrets(withoutOldFrames(withPlainGap(text))));
  const firstLines = raw.lastIndexOf("\n", TOP) + 1;
  const topTo =
    firstLines === 0
      ? (placeToCut(raw, TOP, mask) ?? 0)
      : Math.min(firstLines, behindLines(raw, TOP_LINES));
  await pause();
  const lastLines = Math.max(lineEnd(raw, raw.length - END), beforeLines(raw, END_LINES));
  const endFrom = Math.max(
    topTo,
    lastLines < raw.length ? lastLines : (placeToCut(raw, raw.length - END, mask) ?? raw.length),
  );
  await pause();
  const top = partOf(raw, 0, topTo, mask).replace(/\n$/u, "");
  await pause();
  const end = partOf(raw, endFrom, raw.length, mask);
  let lines = 0;
  for (let from = topTo; from < endFrom; from += COUNTED_AT_ONCE) {
    await pause();
    lines += countLineEnds(raw, from, Math.min(endFrom, from + COUNTED_AT_ONCE));
  }
  const pieces = piecesOf(raw, mask, SMALL_PIECE);
  const file = options.open(pieces.next().value!, raw.length);
  if (file !== undefined) void write(file, pieces, options.room);
  const chars = endFrom - topTo;
  const where = file === undefined ? ", not kept" : " · /steps opens all";
  return {
    top: `${top}${raw[topTo - 1] === "\n" ? "" : "…"}`.split("\n"),
    end: `${raw[endFrom - 1] === "\n" ? "" : "…"}${end}`.split("\n"),
    lines,
    chars,
    all: countLineEnds(raw, 0, topTo) + lines + countLineEnds(raw, endFrom, raw.length) + 1,
    gap: `${moreOfIt(lines, chars)}${where}`,
    ...(file === undefined ? {} : { outputPath: file.outputPath }),
  };
}

/** The sentence of the sandbox at the place where it dropped the middle of an output, for the person. */
function withPlainGap(text: string): string {
  if (!text.includes("[omega sandbox: ")) return text;
  return text.replace(
    /^\[omega sandbox: (\d+) bytes of std(?:out|err) omitted here; .*\]$/mu,
    (_, bytes: string) =>
      `… ${Math.max(1, Math.round(Number(bytes) / 1_048_576))} MB that were printed here are not kept, only what is before and behind them.`,
  );
}

function beginning(text: string): string {
  return text.length <= SHOWN ? text : `${text.slice(0, SHOWN)}\n…(truncated)`;
}

/** When a command has ended, the chat has its row to draw and the model to ask. The file can wait so long. */
const SAVED_AFTER_MS = 200;

/** Leaves the chat a third of the time meanwhile. */
async function write(
  file: OutputFile,
  pieces: Iterator<string, void>,
  room: () => number,
): Promise<void> {
  let wait = SAVED_AFTER_MS;
  try {
    for (;;) {
      await new Promise((resolve) => setTimeout(resolve, wait));
      const began = performance.now();
      if (room() <= 0) {
        file.append("\n… The rest is not kept: the outputs of this chat take too much room.\n");
        return;
      }
      const next = pieces.next();
      if (next.done === true) return;
      if (!file.append(next.value)) {
        // The disk is full. A half output helps nobody, and the chat needs the room to be saved.
        file.remove?.();
        return;
      }
      wait = Math.ceil((performance.now() - began) / 2);
    }
  } catch {
    file.append("\n… The rest is not kept: Omega could not hide the keys in it.\n");
  } finally {
    file.end();
  }
}

function lastReason(text: string, failed: boolean): Pick<OutputFacts, "lastWhy"> {
  const at = failed ? lastReasonIn(text) : undefined;
  return at === undefined || at === reasonIn(text)
    ? {}
    : { lastWhy: text.slice(at, lineEnd(text, at)).trim() };
}

/** The outputs come joined to the card, and only here it is known which of them is which. */
function errorsOf(
  stderr: string,
  /** Where the line stands that says why. */
  at: number | undefined,
  failed: boolean,
  mask: (text: string) => string,
): Pick<OutputFacts, "errors"> {
  if (!failed || stderr.trim() === "") return {};
  return {
    errors: at === undefined ? "" : maskedLines(stderr, at, lineEnd(stderr, at), mask).trim(),
  };
}

/** `at`: where the reason of the failure begins in `text`, when that is known already. */
function factsOf(text: string, failed: boolean, lines: number, at?: number): OutputFacts {
  if (!failed) return { lines, end: lastLines(text, 3) };
  const { lines: end, why } = failureLines(text, at);
  return { lines, end, ...(why === undefined ? {} : { why }) };
}

/** They stand with their row as long as the chat is open, and the output does not. */
const keptFacts = ({ end, why, lastWhy, errors, ...facts }: OutputFacts): OutputFacts => ({
  ...facts,
  end: end.map(apart),
  ...(why === undefined ? {} : { why: apart(why) }),
  ...(lastWhy === undefined ? {} : { lastWhy: apart(lastWhy) }),
  ...(errors === undefined ? {} : { errors: apart(errors) }),
});

async function longFacts(
  raw: string,
  mask: (text: string) => string,
  failed: boolean,
): Promise<OutputFacts> {
  let lines = 1;
  for (let from = 0; from < raw.length; from += COUNTED_AT_ONCE) {
    lines += countLineEnds(raw, from, Math.min(raw.length, from + COUNTED_AT_ONCE));
    if (from % LOOKED_AT === 0) await pause();
  }
  const endFrom = lineStart(raw, raw.length - REACH);
  const at = failed ? await reasonAt(raw) : undefined;
  const from = at === undefined || at >= endFrom ? endFrom : at;
  const text = maskedLines(raw, from, lineEnd(raw, from + REACH), mask);
  return factsOf(text, failed, lines, from === at ? 0 : undefined);
}

/** The line that says why the command failed, near the beginning or the end. */
async function reasonAt(raw: string): Promise<number | undefined> {
  const early = reasonIn(raw, 0, Math.min(LOOKED_AT, raw.length));
  await pause();
  return early ?? reasonIn(raw, lineStart(raw, raw.length - LOOKED_AT), raw.length);
}

/** `raw`, masked, in pieces of about `size` that end at a line, or inside a very long one where no secret is cut. */
export function* piecesOf(
  raw: string,
  mask: (text: string) => string,
  size = PIECE,
): Generator<string, void> {
  const keyAt = openKeysIn(raw);
  for (let from = 0; from < raw.length; ) {
    let to = raw.lastIndexOf("\n", from + size) + 1;
    if (raw.length - from <= size) to = raw.length;
    else if (to <= from) to = lineEnd(raw, from + size);
    if (to - from > LONG_LINE * (size / PIECE)) {
      const cut = placeToCut(raw, from + size, mask, size / 2);
      if (cut === undefined) throw new Error("no place to cut");
      to = cut;
    }
    yield partOf(raw, from, to, mask, keyAt);
    from = to;
  }
}

type KeyAt = (at: number) => string | undefined;

function partOf(
  raw: string,
  from: number,
  to: number,
  mask: (text: string) => string,
  keyAt?: KeyAt,
): string {
  const whole = (at: number): boolean => at === 0 || at === raw.length || raw[at - 1] === "\n";
  return whole(from) && whole(to)
    ? maskedLines(raw, from, to, mask, keyAt)
    : mask(raw.slice(from, to));
}

/** A place in a line, at `at` or a little before it, where both sides masked alone are the same as masked together. */
function placeToCut(
  raw: string,
  at: number,
  mask: (text: string) => string,
  back = TOP,
): number | undefined {
  for (let cut = at; cut > Math.max(0, at - back); cut -= 509) {
    const left = raw.slice(Math.max(0, cut - REACH), cut);
    const right = raw.slice(cut, cut + REACH);
    if (mask(left + right) === mask(left) + mask(right)) return cut;
  }
  return undefined;
}

/**
 * The lines from `from` to `to` as they are when the lines around them are masked with them: the name of a value can stand
 * one line above it, and the lines of a private key say nothing alone.
 */
function maskedLines(
  raw: string,
  from: number,
  to: number,
  mask: (text: string) => string,
  keyAt: KeyAt = (at) => openKey(raw, at),
): string {
  const start = lineStart(raw, from - REACH);
  const end = lineEnd(raw, to + REACH);
  // The first line keeps the text from being read as one JSON value, whose lines would be drawn anew.
  const head = keyAt(start) ?? "·";
  const lines = mask(`${head}\n${raw.slice(start, end)}`).split("\n");
  const expected = countLineEnds(raw, start, end) + 2;
  // A key of several lines that became one word: the lines behind it move up, and nothing unmasked comes in.
  const missing = Math.max(0, expected - lines.length);
  const before = Math.max(1, countLineEnds(raw, start, from) + 1 - missing);
  const behind = countLineEnds(raw, to, end) + (raw[to - 1] === "\n" ? 1 : 0);
  const text = lines.slice(before, Math.max(before, lines.length - behind)).join("\n");
  return raw[to - 1] === "\n" ? `${text}\n` : text;
}

/** The newest lines of a command that runs, as many as the opened step shows. */
const LIVE_LINES = 20;
/** They are looked at this often at most. */
const LIVE_MS = 400;
const LIVE_KEPT = 4 * REACH;

/** A line without an end is shown when nothing came for this long: `Proceed? [y/N] ` waits for somebody. */
const QUIET_MS = 1_000;
/** The end of such a line can be the first half of a key. */
const LONG_WORD_AT_END = /(?=\S*[\p{L}\p{N}])\S{12,}$/u;

/** What came on one of the two streams of a command. Each is masked by itself, as in the end. */
interface Heard {
  /** Whole lines, and a row that is written over again and again up to its last `\r`. */
  kept: string;
  /** For each line end in `kept` when it came, counted over both streams. */
  order: number[];
  /** The first line of a private key that began before `kept`. */
  key: string | undefined;
  /** The line that has no end yet. */
  open: string;
  /** That line is too long: nothing of it is shown until it ends, for a part of it could be a part of a key. */
  skips: boolean;
  /** When something came last. */
  at: number;
}

/**
 * The newest lines of a command while it runs, masked with the text in front of them. A line that is still being written
 * is shown only once the command is quiet.
 */
export function liveLines(
  mask: (text: string) => string,
  show: (lines: readonly string[]) => void,
): OutputListener {
  const nothing = (): Heard => ({
    kept: "",
    order: [],
    key: undefined,
    open: "",
    skips: false,
    at: 0,
  });
  const streams = { stdout: nothing(), stderr: nothing() };
  let count = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let quiet: ReturnType<typeof setTimeout> | undefined;
  let shownAt = 0;
  let ended = false;
  let isCut = false;
  const linesOfStream = (
    { kept, order, key, open, at }: Heard,
    withOpenLine: boolean,
  ): readonly { readonly at: number; readonly text: string }[] => {
    const end = withOpenLine ? open.replace(LONG_WORD_AT_END, "…") : "";
    if (kept === "" && end === "") return [];
    const text = withoutOldFrames(`${key ?? "·"}\n${kept}${end}`);
    const lines = mask(withoutSecrets(text)).split("\n");
    // A key of several lines can become one word: what is behind it keeps its place.
    const places = [...order, at];
    return lines
      .slice(1)
      .slice(-places.length)
      .map((line, index, all) => ({ at: places[places.length - all.length + index]!, text: line }));
  };
  const textUntilNow = (withOpenLine: boolean): string => {
    try {
      return [streams.stdout, streams.stderr]
        .flatMap((stream) => linesOfStream(stream, withOpenLine))
        .sort((left, right) => left.at - right.at)
        .map(({ text }) => text)
        .join("\n");
    } catch {
      return ""; // The keys are not known: nothing can be shown.
    }
  };
  const draw = (withOpenLine = false): void => {
    timer = undefined;
    shownAt = Date.now();
    const lines = lastLines(textUntilNow(withOpenLine), LIVE_LINES);
    if (lines.length > 0) show(lines);
  };
  const forget = (stream: Heard): void => {
    const from = lineEnd(stream.kept, stream.kept.length - LIVE_KEPT);
    const before = stream.key === undefined ? "" : `${stream.key}\n`;
    stream.key = openKey(before + stream.kept, before.length + from);
    stream.order = stream.order.slice(countLineEnds(stream.kept, 0, from));
    stream.kept = stream.kept.slice(from);
    isCut = true;
  };
  return {
    hear: (name, chunk) => {
      if (ended || chunk === "") return;
      commandPrinted();
      const stream = streams[name];
      let text = stream.open + chunk;
      if (stream.skips) {
        const newline = chunk.indexOf("\n");
        if (newline === -1) return;
        text = `…${chunk.slice(newline)}`;
        stream.skips = false;
      }
      const end = Math.max(text.lastIndexOf("\n"), text.lastIndexOf("\r")) + 1;
      stream.open = text.slice(end);
      if (stream.open.length > LIVE_KEPT) {
        stream.open = "";
        stream.skips = true;
      }
      const whole = text.slice(0, end);
      for (let at = whole.indexOf("\n"); at !== -1; at = whole.indexOf("\n", at + 1))
        stream.order.push((count += 1));
      stream.at = count += 1;
      stream.kept += whole;
      if (stream.kept.length > 2 * LIVE_KEPT) forget(stream);
      clearTimeout(quiet);
      if (stream.open !== "") {
        quiet = setTimeout(draw, QUIET_MS, true);
        quiet.unref?.();
      }
      if (end === 0) return;
      timer ??= setTimeout(draw, Math.max(0, LIVE_MS - (Date.now() - shownAt)));
      timer.unref?.();
    },
    heard: () => {
      const text = textUntilNow(true).trimEnd();
      if (text === "") return undefined;
      return isCut ? `… The lines before these are not kept.\n${text}` : text;
    },
    end: () => {
      ended = true;
      clearTimeout(timer);
      clearTimeout(quiet);
    },
  };
}

const KEY_BEGINS = "-----BEGIN ";

/** The first line of a private key that is still open at `at`. */
export function openKey(raw: string, at: number): string | undefined {
  const begin = at <= 0 ? -1 : raw.lastIndexOf(KEY_BEGINS, at - 1);
  if (begin === -1 || begin >= at) return undefined;
  const head = /^-----BEGIN [A-Z ]*PRIVATE KEY-----/u.exec(raw.slice(begin, begin + 100))?.[0];
  if (head === undefined) return undefined;
  const end = raw.indexOf(head.replace("BEGIN", "END"), begin);
  return end === -1 || end >= at ? head : undefined;
}

/** {@link openKey} for places that come one behind the other: the text is looked through once, not for each of them. */
function openKeysIn(raw: string): KeyAt {
  let next = raw.indexOf(KEY_BEGINS);
  let hasBegun = false;
  return (at) => {
    for (; next !== -1 && next < at; next = raw.indexOf(KEY_BEGINS, next + 1)) hasBegun = true;
    return hasBegun ? openKey(raw, at) : undefined;
  };
}

/** Every secret in `text` hidden, each line of it by itself, so that the lines stay what they are. */
function withoutSecrets(text: string): string {
  const findings = scanSecretsAndPii(text).flatMap((finding) => {
    if (finding.class !== "secret" || finding.span === undefined) return [];
    const parts: (typeof finding)[] = [];
    let { start } = finding.span;
    for (const line of text.slice(start, finding.span.end).split("\n")) {
      if (line !== "") parts.push({ ...finding, span: { start, end: start + line.length } });
      start += line.length + 1;
    }
    return parts;
  });
  return findings.length === 0 ? text : redactFindings(text, findings);
}

/** A row that was written over again and again (`45%`, `50%` …) as it stood at the end. */
export function withoutOldFrames(text: string): string {
  if (!text.includes("\r")) return text;
  return text
    .split("\n")
    .map((line) => {
      const row = line.replace(/\r+$/u, "");
      return row.slice(row.lastIndexOf("\r") + 1);
    })
    .join("\n");
}

function lineStart(text: string, at: number): number {
  return at <= 0 ? 0 : text.lastIndexOf("\n", at - 1) + 1;
}

/** Behind the line break that follows `at`. */
function lineEnd(text: string, at: number): number {
  const newline = at >= text.length ? -1 : text.indexOf("\n", at);
  return newline === -1 ? text.length : newline + 1;
}

/** Behind the first `count` lines. */
function behindLines(text: string, count: number): number {
  let at = 0;
  for (let line = 0; line < count && at < text.length; line += 1) at = lineEnd(text, at);
  return at;
}

/** Where the last `count` lines begin. */
function beforeLines(text: string, count: number): number {
  let at = text.length;
  for (let line = 0; line < count && at > 0; line += 1) at = text.lastIndexOf("\n", at - 1);
  return at <= 0 ? 0 : at + 1;
}

function countLineEnds(text: string, from: number, to: number): number {
  let found = 0;
  for (let at = text.indexOf("\n", from); at !== -1 && at < to; at = text.indexOf("\n", at + 1))
    found += 1;
  return found;
}
