/**
 * A log for a person: which file is one, which of its lines say that something went wrong, and lines that say the same put together.
 */
import path from "node:path";
import { regExpTest } from "../../../own-fields.js";
import type { SyntaxKind } from "../syntax-highlight.js";

/** What a word is, for its colour. The first ones are those of code. */
export type LookKind = SyntaxKind | "time" | "error" | "warning";
export interface LookWord {
  readonly text: string;
  readonly kind: LookKind;
}

const LOG_NAME =
  /(?:\.(?:log|out|err)(?:[.-]\d[\d.-]*)?|(?:^|[\\/])(?:syslog|messages|nohup\.out))$/iu;
/** A text without a kind of its own, and lines of JSON, can be a log: then its lines say so. */
const MAY_BE_LOG = /^(?:|\.txt|\.text|\.jsonl|\.ndjson)$/iu;
/** `2026-12-27T14:02:11.123Z`, `[27/Dec/2026:14:02:11 +0000]`, `Dec 27 14:02:11`, `14:02:11,123` */
const TIME =
  /^[[(]?(?:(?:\d{4}[-/.]\d\d[-/.]\d\d|\d\d[-/.](?:\d\d|[A-Z][a-z]{2})[-/.]\d{4}|(?:[A-Z][a-z]{2} )?[A-Z][a-z]{2} [ \d]\d)[T :]{1,2})?\d\d:\d\d:\d\d(?:[.,]\d+)?(?: ?(?:Z|UTC|[+-]\d\d:?\d\d))?[\])]?/u;
const LEVEL =
  "(?:ERROR|FATAL|CRITICAL|SEVERE|PANIC|EMERG|ALERT|WARN(?:ING)?|INFO|NOTICE|DEBUG|TRACE)";
const BEGINS_WITH_LEVEL = new RegExp(`^[[(]?${LEVEL}\\b`, "u");
const HAS_LEVEL = /^\{.*"(?:level|severity|lvl)"\s*:/u;
/** Lines at its beginning that are looked at. */
const FIRST_LINES = 40;

/** Whether a file is written on line by line: it opens at its end then, and new lines come by themselves. */
export function isLog(file: string, sample: string): boolean {
  if (regExpTest(LOG_NAME, file)) return true;
  if (!MAY_BE_LOG.test(path.extname(file))) return false;
  const lines = sample
    .split("\n", FIRST_LINES + 1)
    .slice(0, FIRST_LINES)
    .filter((line) => line.trim() !== "");
  const dated = lines.filter(
    (line) => TIME.test(line) || BEGINS_WITH_LEVEL.test(line) || HAS_LEVEL.test(line),
  );
  return lines.length >= 3 && dated.length * 10 >= lines.length * 7;
}

/**
 * What says that something went wrong: a level in capital letters, a field with the level, and the sentence of a program that failed.
 * `0 errors` and `errorCount=0` are none.
 */
const WRONG = [
  "(?<![\\w./$-])(?:ERROR|FATAL|CRITICAL|SEVERE|PANIC|EMERG|EMERGENCY|ALERT)(?![\\w/=-])",
  '(?<![A-Za-z])(?:level|lvl|severity|levelname)"?\\s{0,3}[:=]\\s{0,3}"?(?:error|err|fatal|critical|crit|panic|alert|emerg|ERROR|50\\b|60\\b)',
  "\\[(?:error|err|fatal|crit|critical|alert|emerg)\\]",
  "npm (?:ERR!|error)",
  "Traceback \\(most recent call last\\)",
  "(?<![A-Za-z])(?:[A-Z][A-Za-z]{0,60})?(?:Error|Exception)(?: \\[[A-Z_]{1,60}\\])?: ",
  "(?<=^|\\n|\\d |\\] )(?:error|fatal|panic): ",
].join("|");
const WRONG_LINE = new RegExp(WRONG, "u");
const isWrong = (line: string): boolean => WRONG_LINE.test(line);
/** Every line of {@link WRONG} has one of these in it. They are found much sooner than the whole rule. */
const PERHAPS =
  /[Ee]rr|ERR|FATAL|[Ff]atal|CRITICAL|[Cc]rit|SEVERE|PANIC|panic|EMERG|emerg|ALERT|alert|Traceback|Exception|(?:level|lvl|severity)"?\s{0,3}[:=]\s{0,3}"?[56]0\b/gu;

/** Lines that say the same, apart from their times and numbers. */
export interface SameErrors {
  readonly key: string;
  /** The newest of them, without its time. */
  readonly text: string;
  readonly times: number;
  /** `14:02`, when the line says it. */
  readonly last: string | undefined;
  /** Where the newest one begins. */
  readonly at: number;
}

/** So many different ones are kept. */
const KINDS_KEPT = 2_000;
const LONGEST = 400;

export class LogErrors {
  private readonly kinds = new Map<string, SameErrors>();
  private many = 0;

  constructor(private readonly letters: "utf8" | "latin1" = "utf8") {}

  /** All lines that say that something went wrong. */
  get count(): number {
    return this.many;
  }

  /** Looks through whole lines. `at`: the place of the first of these bytes in the file. */
  lookThrough(bytes: Buffer, at: number): void {
    const text = bytes.toString("latin1");
    PERHAPS.lastIndex = 0;
    for (let hit = PERHAPS.exec(text); hit !== null; hit = PERHAPS.exec(text)) {
      const from = text.lastIndexOf("\n", hit.index) + 1;
      const feed = text.indexOf("\n", hit.index);
      const until = feed < 0 ? text.length : feed;
      if (isWrong(text.slice(from, Math.min(until, from + 4_096))))
        this.add(bytes, from, until, at);
      PERHAPS.lastIndex = until + 1;
      if (feed < 0) break;
    }
  }

  private add(bytes: Buffer, from: number, until: number, at: number): void {
    this.many += 1;
    const line = bytes
      .subarray(from, Math.min(until, from + LONGEST * 4))
      .toString(this.letters)
      .slice(0, LONGEST)
      .trimEnd();
    const text = withoutTime(line);
    const key = text
      .replace(/[0-9a-f]{8}-[0-9a-f-]{13,30}|0x[0-9a-f]+/giu, "#")
      // A long number of these letters has a digit in it, a word has none.
      .replace(/[0-9a-f]{12,}/giu, (run) => (/\d/u.test(run) ? "#" : run))
      .replace(/\d+/gu, "#");
    const before = this.kinds.get(key);
    if (before === undefined && this.kinds.size >= KINDS_KEPT) return;
    const isNewer = before === undefined || at + from >= before.at;
    this.kinds.set(key, {
      key,
      times: (before?.times ?? 0) + 1,
      ...(isNewer
        ? { text, last: /(?<!\d)(\d\d:\d\d):\d\d/u.exec(line)?.[1], at: at + from }
        : { text: before.text, last: before.last, at: before.at }),
    });
  }

  /** The newest first. */
  all(): readonly SameErrors[] {
    return [...this.kinds.values()].sort((a, b) => b.at - a.at);
  }
}

/** A line without the time and the level that it begins with; the whole line when nothing else is in it. */
function withoutTime(line: string): string {
  const said = line
    .replace(/^\s+/u, "")
    .replace(TIME, "")
    .replace(new RegExp(`^[\\s|:-]*[[(]?${LEVEL}[\\])]?[\\s|:-]*`, "u"), "")
    .trim();
  return said === "" ? line.trim() : said;
}

/** The words of a line of a log with their colours: its time quiet, and only what went wrong loud. */
export function logWords(line: string): readonly LookWord[] {
  const words: LookWord[] = [];
  const time = TIME.exec(line)?.[0] ?? "";
  if (time !== "") words.push({ text: time, kind: "time" });
  const rest = line.slice(time.length);
  const level =
    /^(\s*(?:[[(|]\s*)?)(ERROR|FATAL|CRITICAL|SEVERE|PANIC|EMERG|ALERT|WARN(?:ING)?|DEBUG|TRACE)\b/u.exec(
      rest,
    );
  if (level !== null) {
    const [all, before, name] = level as unknown as [string, string, string];
    if (before !== "") words.push({ text: before, kind: "plain" });
    words.push({
      text: name,
      kind: name.startsWith("WARN")
        ? "warning"
        : /^(?:DEBUG|TRACE)$/u.test(name)
          ? "time"
          : "error",
    });
    if (all.length < rest.length) words.push({ text: rest.slice(all.length), kind: "plain" });
    return words;
  }
  const wrong = WRONG_LINE.exec(rest);
  if (wrong === null) return rest === "" ? words : [...words, { text: rest, kind: "plain" }];
  const until = wrong.index + wrong[0].length;
  return [
    ...words,
    { text: rest.slice(0, wrong.index), kind: "plain" as const },
    { text: wrong[0], kind: "error" as const },
    { text: rest.slice(until), kind: "plain" as const },
  ].filter(({ text }) => text !== "");
}
