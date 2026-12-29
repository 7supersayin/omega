/**
 * The searches with `grep` and `rg` in a line that runs anyway, and where Omega can put its own exclusions into each. This reader decides
 * nothing about a question: it takes more lines than yes-kinds.ts, and only has to be sure where the options of a search end.
 */
import { regExpExec, regExpReplace, regExpTest } from "../own-fields.js";
import { readPlainCommandLine, type PlainCommand, type PlainWord } from "./plain-command-line.js";

export interface Search {
  readonly name: "grep" | "rg";
  /** Behind its last option: later exclusions count more than what stands before them. */
  readonly end: number;
  /** Words that run in another form, so that no link is followed: `-R` as `-r`. */
  readonly links: readonly {
    readonly start: number;
    readonly end: number;
    readonly text: string;
  }[];
  /** `rg --hidden`: names with a dot in front are searched too. */
  readonly takesHidden: boolean;
  /** It has `--iglob`, which counts more than every `-g`. */
  readonly hasIglob: boolean;
  /** Filename prefixes were explicitly turned off (`-h`/`--no-filename` for grep, `-I`/`--no-filename` for rg). */
  readonly noFilename: boolean;
  /** Filename prefixes were explicitly requested (`-H`/`--with-filename`). */
  readonly withFilename: boolean;
  /** The endings that it asks for, `.ts` of `--include='*.ts'`; none means all. */
  readonly endings: readonly string[];
  /** The files and folders it names; undefined where one of them is known only to the shell. */
  readonly places: readonly string[] | undefined;
  /** It looks only at the files that the shell finds for a pattern such as `*`, not into folders. */
  readonly isShallow: boolean;
  /** The operand places as written (quotes removed), including globs or variable references. */
  readonly rawPlaces: readonly string[];
  /** Source spans for each operand in `rawPlaces`. */
  readonly placeSpans: readonly { readonly start: number; readonly end: number }[];
  /** Values passed to file or glob filter options (`--include`, `--exclude`, `-g`, `--glob`, `--iglob`). */
  readonly optionValues: readonly string[];
  readonly command: PlainCommand;
}

/** Remove shell quotes and backslash escapes from a raw word slice without losing `$VAR` names. */
function unquoteWord(raw: string): string {
  let out = "";
  let quote = "";
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]!;
    if (quote === "") {
      if (ch === "'" || ch === '"') {
        quote = ch;
        continue;
      }
      if (ch === "\\" && i + 1 < raw.length) {
        i += 1;
        out += raw[i]!;
        continue;
      }
    } else if (ch === quote) {
      quote = "";
      continue;
    } else if (
      quote === '"' &&
      ch === "\\" &&
      i + 1 < raw.length &&
      regExpTest(/["\\$`]/u, raw[i + 1]!)
    ) {
      i += 1;
      out += raw[i]!;
      continue;
    }
    out += ch;
  }
  return out;
}

/** Options that take the next word when no value stands with them. */
const TAKES = {
  grep: {
    letters: "efmABCdD",
    words:
      "regexp file max-count after-context before-context context directories devices include exclude exclude-from exclude-dir label binary-files group-separator",
  },
  rg: {
    letters: "efEmjgdtTABCMr",
    words:
      "regexp file pre pre-glob dfa-size-limit encoding engine max-count regex-size-limit threads glob iglob ignore-file max-depth maxdepth max-filesize type type-not type-add type-clear after-context before-context color colors context context-separator field-context-separator field-match-separator hostname-bin hyperlink-format max-columns path-separator replace sort sortr",
  },
} as const;
/** Options that stand alone. Every other one ends the reading: its value could be taken for a place. */
const ALONE = {
  grep: {
    letters: "EFGPivwxycnobHhLlsqzZTUaIrR",
    words:
      "extended-regexp fixed-strings basic-regexp perl-regexp ignore-case no-ignore-case invert-match word-regexp line-regexp count color colour files-without-match files-with-matches only-matching quiet silent no-messages byte-offset with-filename no-filename line-number initial-tab null text recursive dereference-recursive line-buffered binary null-data no-group-separator",
  },
  rg: {
    letters: "acFHhIilLnNoPpqSsUuvwxz0.",
    words:
      "auto-hybrid-regex no-auto-hybrid-regex block-buffered line-buffered byte-offset case-sensitive column no-column count count-matches crlf no-crlf debug fixed-strings no-fixed-strings files-with-matches files-without-match follow no-follow glob-case-insensitive heading no-heading hidden no-hidden ignore-case ignore-file-case-insensitive include-zero invert-match json no-json line-number no-line-number line-regexp max-columns-preview mmap no-mmap multiline no-multiline multiline-dotall no-config no-ignore no-ignore-dot no-ignore-exclude no-ignore-files no-ignore-global no-ignore-messages no-ignore-parent no-ignore-vcs ignore no-messages no-require-git null null-data one-file-system only-matching passthru passthrough pcre2 no-pcre2 pretty quiet search-zip no-search-zip smart-case sort-files stats no-stats stop-on-nonmatch text no-text trace trim no-trim unicode no-unicode unrestricted vimgrep with-filename no-filename word-regexp binary no-binary",
  },
} as const;
const wordsOf = (all: { readonly words: string }): ReadonlySet<string> =>
  new Set(all.words.split(" "));
const LONG = {
  grep: { takes: wordsOf(TAKES.grep), alone: wordsOf(ALONE.grep) },
  rg: { takes: wordsOf(TAKES.rg), alone: wordsOf(ALONE.rg) },
};
/** Where the programs of a system lie. A `grep` in a folder of the project can be anything. */
const OF_THE_SYSTEM = /^(?:\/usr(?:\/local)?|\/opt\/homebrew)?\/bin\//u;

/**
 * `line` with a plain sign for each sign that the plain reader does not know, where it cannot change which words there are: `$NAME`,
 * `{a,b}`, `\ `, `~` and a comment. Every sign stays in its place. Undefined with `$(…)` and the like.
 */
function plainly(line: string): string | undefined {
  const out = [...Array(line.length).keys()].map((at) => line[at]!);
  const cover = (from: number, to: number, sign = "_"): void => {
    for (let at = from; at < to; at += 1) out[at] = sign;
  };
  let quote = "";
  for (let at = 0; at < line.length; at += 1) {
    const sign = line[at]!;
    if (quote === "'") {
      if (sign === "'") quote = "";
      continue;
    }
    if (sign === "`") return undefined;
    if (sign === "$") {
      const name = regExpExec(/^\$(?:\w+|\{\w+\}|[?#@*])/u, line.slice(at, at + 80))?.[0];
      if (name !== undefined) {
        cover(at, at + name.length);
        at += name.length - 1;
      } else if (regExpTest(/^\$[({'"]/u, line.slice(at, at + 2))) return undefined;
      else cover(at, at + 1);
      continue;
    }
    if (sign === "\\") {
      if (line[at + 1] === "\n") cover(at, at + 2, " ");
      else cover(at, Math.min(at + 2, line.length));
      at += 1;
      continue;
    }
    if (sign === '"') {
      quote = quote === '"' ? "" : '"';
      continue;
    }
    if (quote !== "") continue;
    if (sign === "<") {
      // Input from nowhere changes nothing: `rg price < /dev/null` searches the folder.
      const nowhere = regExpExec(/^<\s*\/dev\/null(?![^\s;|&])/u, line.slice(at, at + 40))?.[0];
      if (nowhere === undefined) return undefined;
      cover(at, at + nowhere.length, " ");
      at += nowhere.length - 1;
    } else if (sign === "'") quote = "'";
    else if (sign === "~") cover(at, at + 1);
    else if (sign === "#" && (at === 0 || regExpTest(/[\s;&|]/u, line[at - 1]!))) {
      const end = line.indexOf("\n", at);
      cover(at, end < 0 ? line.length : end, " ");
      at = (end < 0 ? line.length : end) - 1;
    } else if (sign === "{") {
      const choice = regExpExec(
        /^\{[^\s{}'"\\$`;|&<>()]*,[^\s{}'"\\$`;|&<>()]*\}/u,
        line.slice(at, at + 400),
      );
      if (choice !== null) {
        cover(at, at + choice[0].length);
        at += choice[0].length - 1;
      }
    }
  }
  // `x=price; grep -rn "$x" .`: a command that only names a value is one more word here.
  return regExpReplace(
    out.join(""),
    /(?<=(?:^|[;\n]|&&)[ \t]*[A-Za-z_]\w{0,80})=(?=(?:[^\s;&|'"]|'[^']*'|"[^"]*")*[ \t]*(?:[;\n]|&&|$))/gu,
    () => "_",
  );
}

/** Options of `sudo` that say nothing about the program, and those that take the next word. */
const SUDO_ALONE = /^-[AbEHknPS]+$/u;
const SUDO_TAKES = /^-[ugp]$/u;

/** `command` without what only stands in front of its program: `time`, `nice -n 5`, `timeout 9`, `env A=b`, `sudo -u me`. */
export function programOf(words: readonly PlainWord[]): readonly PlainWord[] {
  let at = 0;
  for (;;) {
    const name = words[at]?.text;
    let next = at + 1;
    if (name === "command" || name === "nohup") {
      if (words[next]?.text.startsWith("-") === true) return [];
    } else if (name === "time") {
      if (words[next]?.text === "-p") next += 1;
    } else if (name === "nice") {
      if (words[next]?.text === "-n") next += 2;
      else if (regExpTest(/^-(?:n?-?\d+)$/u, words[next]?.text ?? "")) next += 1;
    } else if (name === "timeout") {
      if (!regExpTest(/^\d+(?:\.\d+)?[smh]?$/u, words[next]?.text ?? "")) return [];
      next += 1;
    } else if (name === "sudo") {
      for (; words[next]?.text.startsWith("-") === true; next += 1)
        if (regExpTest(SUDO_TAKES, words[next]!.text)) next += 1;
        else if (!regExpTest(SUDO_ALONE, words[next]!.text)) return [];
    } else if (name === "env") {
      while (regExpTest(/^[A-Za-z_]\w*=/u, words[next]?.text ?? "")) next += 1;
    } else return words.slice(at);
    if (words[next] === undefined || words[next]!.text.startsWith("-")) return [];
    at = next;
  }
}

function searchOf(command: PlainCommand, masked: string, line: string): Search | undefined {
  if (command.variables.some((one) => one.startsWith("POSIXLY_CORRECT"))) return undefined;
  const [program, ...rest] = programOf(command.words);
  if (program === undefined) return undefined;
  const written = regExpReplace(line.slice(program.start, program.end), /^\\/u, "");
  const bare = regExpTest(OF_THE_SYSTEM, written)
    ? written.slice(written.lastIndexOf("/") + 1)
    : written;
  const name = regExpTest(/^[ef]?grep$/u, bare) ? "grep" : bare === "rg" ? "rg" : undefined;
  if (name === undefined) return undefined;

  let end = program.end;
  let hasPattern = false;
  let recurses = name === "rg";
  let takesHidden = false;
  let hasIglob = false;
  let noFilename = false;
  let withFilename = false;
  let unrestricted = 0;
  const links: { start: number; end: number; text: string }[] = [];
  const endings: string[] = [];
  const optionValues: string[] = [];
  const operands: PlainWord[] = [];
  const FILTER_OPTIONS = new Set(["include", "exclude", "exclude-dir", "g", "glob", "iglob"]);
  /** What an option means here; false for one that this reader does not know. */
  const note = (option: string, value: string | undefined, rawValue?: string): void => {
    if (["e", "regexp", "f", "file"].includes(option)) hasPattern = true;
    if (FILTER_OPTIONS.has(option) && (rawValue ?? value) !== undefined)
      optionValues.push(rawValue ?? value!);
    if (name === "grep") {
      if (option === "h" || option === "no-filename") {
        noFilename = true;
        withFilename = false;
      }
      if (option === "H" || option === "with-filename") {
        noFilename = false;
        withFilename = true;
      }
      if (["r", "R", "recursive", "dereference-recursive"].includes(option)) recurses = true;
      if ((option === "d" || option === "directories") && value === "recurse") recurses = true;
      if (option === "include") endings.push(regExpExec(/^\*(\.\w+)$/u, value ?? "")?.[1] ?? "");
      return;
    }
    if (option === "I" || option === "no-filename") {
      noFilename = true;
      withFilename = false;
    }
    if (option === "H" || option === "with-filename") {
      noFilename = false;
      withFilename = true;
    }
    if (option === "hidden" || option === ".") takesHidden = true;
    if (option === "no-hidden") takesHidden = false;
    if (option === "u" || option === "unrestricted") unrestricted += 1;
    if (option === "iglob") hasIglob = true;
    if (option === "g" || option === "glob" || option === "iglob")
      if (value?.startsWith("!") !== true)
        endings.push(regExpExec(/^\*(\.\w+)$/u, value ?? "")?.[1] ?? "");
  };
  for (let at = 0; at < rest.length; at += 1) {
    const word = rest[at]!;
    const text = word.text;
    if (text === "--") {
      operands.push(...rest.slice(at + 1));
      break;
    }
    if (!text.startsWith("-") || text === "-") {
      operands.push(word);
      continue;
    }
    // What the shell puts in the place of a sign could be another option.
    const isOpen = masked.slice(word.start, word.end) !== line.slice(word.start, word.end);
    if (isOpen && !regExpTest(/^--[a-z-]+=/u, text)) return undefined;
    end = word.end;
    const takeNext = (): { readonly text: string; readonly raw: string } | undefined => {
      at += 1;
      const nextWord = rest[at];
      if (nextWord === undefined) return undefined;
      end = nextWord.end;
      return { text: nextWord.text, raw: unquoteWord(line.slice(nextWord.start, nextWord.end)) };
    };
    if (text.startsWith("--")) {
      const [, option, , value] = regExpExec(/^--([a-z0-9-]+)(=(.*))?$/su, text) ?? [];
      if (option === undefined) return undefined;
      const rawOption = unquoteWord(line.slice(word.start, word.end));
      const eqAt = rawOption.indexOf("=");
      const rawInline = eqAt >= 0 ? rawOption.slice(eqAt + 1) : undefined;
      if (LONG[name].takes.has(option)) {
        const taken = value === undefined ? takeNext() : undefined;
        note(option, value ?? taken?.text, rawInline ?? taken?.raw);
      } else if (LONG[name].alone.has(option)) note(option, value, rawInline);
      else return undefined;
      if (option === "dereference-recursive")
        links.push({ start: word.start, end: word.end, text: "--recursive" });
      if (name === "rg" && option === "follow")
        links.push({ start: word.start, end: word.end, text: "--no-follow" });
      continue;
    }
    if (name === "grep" && regExpTest(/^-\d+$/u, text)) continue;
    for (let i = 1; i < text.length; i += 1) {
      const letter = text[i]!;
      if (TAKES[name].letters.includes(letter)) {
        const joined = text.slice(i + 1);
        if (joined === "") {
          const taken = takeNext();
          note(letter, taken?.text, taken?.raw);
        } else {
          const rawWord = unquoteWord(line.slice(word.start, word.end));
          note(
            letter,
            regExpReplace(joined, /^=/u, ""),
            regExpReplace(rawWord.slice(i + 1), /^=/u, ""),
          );
        }
        break;
      }
      if (!ALONE[name].letters.includes(letter)) return undefined;
      note(letter, undefined);
      const follows = name === "grep" ? letter === "R" : letter === "L";
      if (follows && !links.some(({ start }) => start === word.start)) {
        const flags = regExpExec(name === "grep" ? /^-[A-Za-z]*/u : /^-[A-Za-z0.]*/u, text)![0];
        // Only where the whole word is letters: behind a value nothing is touched.
        if (flags === text && !word.quoted) {
          const without = text.replaceAll(name === "grep" ? "R" : "L", name === "grep" ? "r" : "");
          links.push({
            start: word.start,
            end: word.end,
            text: without === "-" ? "--no-follow" : without,
          });
        }
      }
    }
  }
  const places = hasPattern ? operands : operands.slice(1);
  // Behind a pipe `rg` reads what comes through it.
  if (name === "rg" && command.afterPipe && places.length === 0) return undefined;
  const isWritten = ({ start, end: last }: PlainWord): boolean =>
    masked.slice(start, last) === line.slice(start, last);
  const patterns = places.filter(({ pattern }) => pattern);
  // `rg` searches each file that is named to it, whatever its options leave out, and the shell names them all for `*`.
  if (name === "rg" && patterns.length > 0) return undefined;
  // `grep price *`: without `-r` too every file of the folder is named.
  if (!recurses && patterns.length === 0) return undefined;
  if (!recurses) {
    const plain = patterns.flatMap((one) => {
      const [, folder = "", ending] =
        regExpExec(/^((?:[^*?[]*\/)?)\*(\.\w+)?$/u, isWritten(one) ? one.text : "?") ?? [];
      return ending === undefined && !one.text.endsWith("*")
        ? []
        : [{ folder: folder || ".", ending }];
    });
    return {
      name,
      end,
      links,
      takesHidden: false,
      hasIglob,
      noFilename,
      withFilename,
      endings: plain.some(({ ending }) => ending === undefined)
        ? []
        : plain.flatMap(({ ending }) => ending ?? []),
      isShallow: true,
      places: plain.map(({ folder }) => folder),
      rawPlaces: places.map((one) => unquoteWord(line.slice(one.start, one.end))),
      placeSpans: places.map(({ start, end: stop }) => ({ start, end: stop })),
      optionValues,
      command,
    };
  }
  const isKnown = places.every((one) => !one.pattern && isWritten(one));
  return {
    name,
    end,
    links,
    takesHidden: takesHidden || unrestricted > 1,
    hasIglob,
    noFilename,
    withFilename,
    endings: endings.includes("") ? [] : endings,
    isShallow: false,
    places: isKnown ? places.map(({ text }) => text) : undefined,
    rawPlaces: places.map((one) => unquoteWord(line.slice(one.start, one.end))),
    placeSpans: places.map(({ start, end: stop }) => ({ start, end: stop })),
    optionValues,
    command,
  };
}

/** The searches through folders in `line`, and each command of it as far as it can be read. None in a line that cannot be read to its end. */
export function searchesOf(line: string): {
  readonly commands: readonly PlainCommand[];
  readonly searches: readonly Search[];
} {
  const masked = plainly(line);
  const commands = masked === undefined ? undefined : readPlainCommandLine(masked);
  if (masked === undefined || commands === undefined) return { commands: [], searches: [] };
  return {
    commands,
    searches: commands.flatMap((command) => searchOf(command, masked, line) ?? []),
  };
}
