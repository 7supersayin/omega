/**
 * How far a running command is, when it says so itself: `[26/60]`, `26 of 60 tests`, `step 7 of 12`. A bar is drawn only for such a
 * number, and nothing is worked out: a program that names no whole gets none.
 */
export interface Amount {
  readonly done: number;
  readonly of: number;
  /** `tests`, `files`; empty when the program does not say what it counts. */
  readonly what: string;
}

const UNITS =
  "tests?|specs?|suites?|files?|steps?|modules?|packages?|pages?|tasks?|targets?|crates?|images?|rows?|records?";
const BRACKET = /[[(](\d{1,7})\s?\/\s?(\d{1,7})[\])]/u;
const COUNTED = new RegExp(`\\b(\\d{1,7})\\s?(?:of|\\/)\\s?(\\d{1,7})\\s(${UNITS})\\b`, "iu");
const NUMBERED = new RegExp(`\\b(${UNITS})\\s(\\d{1,7})\\s?(?:of|\\/)\\s?(\\d{1,7})\\b`, "iu");
/** Tries of one thing are no progress. */
const TRIES = /\b(?:retry|retrying|attempt|try|trying)\b/iu;
/** Playwright's list says the whole once and then numbers its rows. */
const WHOLE = /^Running (\d{1,7}) tests? using \d+ workers?$/u;
const ROW_OF_LIST = /^\s*[✓✔✘✗×x-]\s+(\d{1,7}) \[/u;

const many = (unit: string): string => {
  const word = unit.toLowerCase();
  return word.endsWith("s") ? word : `${word}s`;
};

/** The newest number in these lines, else `before`. */
export function amountIn(lines: readonly string[], before: Amount | undefined): Amount | undefined {
  const all = lines.map((line) => WHOLE.exec(line.trim())?.[1]).find((it) => it !== undefined);
  const whole = all === undefined ? before : { done: 0, of: Number(all), what: "tests" };
  for (let at = lines.length - 1; at >= 0; at -= 1) {
    const line = lines[at]!;
    if (TRIES.test(line)) continue;
    const [counted, numbered, bracket] = [
      COUNTED.exec(line),
      NUMBERED.exec(line),
      BRACKET.exec(line),
    ];
    const found: Amount | undefined =
      counted !== null
        ? { done: Number(counted[1]), of: Number(counted[2]), what: many(counted[3]!) }
        : numbered !== null
          ? { done: Number(numbered[2]), of: Number(numbered[3]), what: many(numbered[1]!) }
          : bracket !== null
            ? {
                done: Number(bracket[1]),
                of: Number(bracket[2]),
                what:
                  before?.of === Number(bracket[2])
                    ? before.what
                    : whole?.of === Number(bracket[2])
                      ? whole.what
                      : "",
              }
            : undefined;
    if (found !== undefined && found.of > 1 && found.done <= found.of) return found;
    const row = ROW_OF_LIST.exec(line)?.[1];
    if (row !== undefined && whole !== undefined && Number(row) <= whole.of)
      return { ...whole, done: Number(row) };
  }
  return whole;
}
