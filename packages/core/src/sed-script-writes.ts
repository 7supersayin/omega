/**
 * Which files a script of `sed` writes: `w FILE`, `W FILE`, and the flag `w` of `s`, which takes the rest of its line for a name.
 * The script is read as sed reads it, so that a `w` in a pattern, a replacement or a text is none: `s/new file/w out/`, `/now w /p`.
 */
import { regExpExec, regExpReplace, regExpTest } from "./own-fields.js";

/** A name that stands for more than one place, or for one that cannot be told. */
const SOMEWHERE = ".";
const BLANKS = /[\s;{}]*/y;
const SPACES = /[ \t]*/y;
/** `1`, `$`, `0~4`, `+3`, `~4`. */
const PLACE = /(?:\d+|\$|[+~]\d+)(?:~\d+)?/y;
const CASE = /[IM]*/y;
const NOT = /[\s!]*/y;
const FLAGS = /[gpiIemM\d]*/y;
/** The text of `a`, `i` and `c` goes on over a line that ends in a backslash. */
const TEXT = /(?:\\[\s\S]|[^\\\n])*/y;
const LABEL = /[^\n;}]*/y;
const NUMBER = /[ \t]*\d*/y;
/** What a script that is not understood can still hold. */
const MAY_WRITE = /[wW][ \t]*[^\s;}]/;

export function sedScriptWrites(script: string): readonly string[] {
  if (!/w/i.test(script)) return [];
  // The shell puts text of its own into `"$(grep -n a b.txt | cut -d: -f1),+5p"`. That is mostly a number, and counts as one.
  const filled = withoutCommands(script);
  for (const text of [script, filled, regExpReplace(filled, /\$[A-Za-z_]\w*/g, "1")]) {
    // Some versions read a `/` in brackets as text, others as the end of the part.
    const readings = [readScript(text, true), readScript(text, false)].filter(
      (files) => files !== undefined,
    );
    if (readings.length > 0) return [...new Set(readings.flat())];
  }
  return regExpTest(MAY_WRITE, filled) ? [SOMEWHERE] : [];
}

/** `script` with `1` in the place of each `$(…)`, `${…}` and `…` in backticks. */
function withoutCommands(script: string): string {
  let out = "";
  for (let at = 0; at < script.length; at += 1) {
    const two = script.slice(at, at + 2);
    if (two !== "$(" && two !== "${" && script[at] !== "`") {
      out += script[at];
      continue;
    }
    out += "1";
    if (script[at] === "`") {
      const end = script.indexOf("`", at + 1);
      at = end < 0 ? script.length : end;
      continue;
    }
    const [open, close] = two === "$(" ? "()" : "{}";
    let depth = 0;
    for (at += 1; at < script.length; at += 1) {
      if (script[at] === open) depth += 1;
      if (script[at] === close && (depth -= 1) === 0) break;
    }
  }
  return out;
}

/** The files that it writes, or undefined where it is not understood. */
function readScript(script: string, bracketsHold: boolean): readonly string[] | undefined {
  const files: string[] = [];
  let at = 0;
  const pass = (pattern: RegExp): boolean => {
    pattern.lastIndex = at;
    const length = regExpExec(pattern, script)?.[0].length ?? 0;
    at += length;
    return length > 0;
  };
  const toLineEnd = (): string => {
    const end = script.indexOf("\n", at);
    const from = at;
    at = end < 0 ? script.length : end;
    return script.slice(from, at).trim();
  };
  /** To the next `sign` and over it. */
  const passPart = (sign: string | undefined, isPattern: boolean): boolean => {
    if (sign === undefined || sign === "\n" || sign === "\\") return false;
    let isOpen = false;
    for (; at < script.length; at += 1) {
      const here = script[at];
      if (here === "\\") at += 1;
      else if (isOpen) isOpen = here !== "]";
      else if (here === sign) {
        at += 1;
        return true;
      } else if (isPattern && bracketsHold && here === "[") {
        isOpen = true;
        // `[]a]` and `[^]a]`: a `]` in front is one of the signs.
        if (script[at + 1] === "^") at += 1;
        if (script[at + 1] === "]") at += 1;
      }
    }
    return false;
  };
  const passAddress = (): boolean | undefined => {
    if (script[at] !== "/" && script[at] !== "\\") return pass(PLACE);
    at += script[at] === "/" ? 1 : 2;
    if (!passPart(script[at - 1], true)) return undefined;
    pass(CASE);
    return true;
  };
  for (;;) {
    pass(BLANKS);
    if (at >= script.length) return files;
    for (let addresses = 0; addresses < 2; addresses += 1) {
      const isOne = passAddress();
      if (isOne === undefined) return undefined;
      if (!isOne) break;
      pass(SPACES);
      if (script[at] !== ",") break;
      at += 1;
      pass(SPACES);
    }
    pass(NOT);
    const command = script[at];
    at += 1;
    if (command === "s" || command === "y") {
      const sign = script[at];
      at += 1;
      if (!passPart(sign, command === "s") || !passPart(sign, false)) return undefined;
      if (command === "s") pass(FLAGS);
      if (command === "y" || script[at] !== "w") continue;
      at += 1;
      files.push(toLineEnd());
    } else if (command === "w" || command === "W") files.push(toLineEnd());
    else if (command === "a" || command === "i" || command === "c") pass(TEXT);
    else if (command === "r" || command === "R" || command === "e" || command === "#") toLineEnd();
    else if (command === "b" || command === "t" || command === "T" || command === ":") pass(LABEL);
    else if (command !== undefined && "=dDgGhHnNpPxzFlLqQ".includes(command)) pass(NUMBER);
    else if (command !== "{" && command !== "}") return undefined;
  }
}

/** The script that these arguments of `sed` give in the line itself: each behind `-e`, or else the first word that is no option. */
export function sedScriptOf(args: readonly string[]): string {
  const given: string[] = [];
  const words: string[] = [];
  let hasFile = false;
  for (let at = 0; at < args.length; at += 1) {
    const arg = args[at]!;
    if (arg === "--") {
      words.push(...args.slice(at + 1));
      break;
    }
    const long = /^--([a-z-]+)(?:=([\s\S]*))?$/.exec(arg);
    const short = long === null ? /^-[nErsuz]*([efl])([\s\S]*)$/.exec(arg) : null;
    const option =
      long?.[1]![0] === "f" && long[1]!.startsWith("fo")
        ? undefined
        : (long?.[1]![0] ?? short?.[1]);
    if (option !== "e" && option !== "f" && option !== "l") {
      if (long === null && (arg === "-" || !arg.startsWith("-"))) words.push(arg);
      continue;
    }
    const own = long === null ? short![2] || undefined : long[2];
    const value = own ?? args[(at += 1)] ?? "";
    if (option === "e") given.push(value);
    if (option === "f") hasFile = true;
  }
  return given.length > 0 || hasFile ? given.join("\n") : (words[0] ?? "");
}
