/**
 * What `omega <command>` writes for a person at a terminal, in one form: the star and the result in the first row, then rows of a thing,
 * its words and the command that helps, a bright heading over each group, and at the end what one can do next. A pipe, a script and
 * `--json` never get this; each command keeps its old rows for them.
 */
import { cellWidth, headOf } from "./chat/cell-width.js";
import { chatStyleFor } from "./chat/theme.js";
import { chatOutputColumns, isChatOutputTty } from "./chat/terminal-io.js";
import type { ChatCommandIo, ChatOutputStream } from "./chat/types.js";

/** Longer rows are hard to follow, also in a wide window. */
const WIDEST = 100;
const GAP = 3;
const STAR = "◆";

export type SaidTone = "plain" | "good" | "waits" | "bad";
/** The thing, what is to say about it, and the command that helps. */
export type SaidRow = readonly [thing: string, words: string, command?: string | undefined];

export interface ShellVoice {
  /** The first row: what came out. `more` stands after it in quiet words. */
  first(result: string, tone?: SaidTone, more?: string): string;
  /** The heading of a table. */
  head(words: string): string;
  /** `least` keeps one column in several tables. */
  table(rows: readonly SaidRow[], least?: number): string;
  /** One more sentence below the result. */
  also(words: string): string;
  /** What one can do next; `commands` in it are blue. */
  last(words: string, commands?: readonly string[]): string;
}

/** The cells of the first column, for {@link ShellVoice.table}. */
export const widestThing = (...tables: readonly (readonly SaidRow[])[]): number =>
  Math.max(0, ...tables.flat().map(([thing]) => cellWidth(thing)));

/** A sentence in rows of at most `cells`, broken between its words; a word that is longer than a row is broken where it must. */
function inRows(text: string, cells: number): readonly string[] {
  const rows: string[] = [];
  let rest = text.trim();
  while (cellWidth(rest) > cells) {
    const head = headOf(rest, cells);
    const at = rest[head.length] === " " ? head.length : head.lastIndexOf(" ");
    const cut = at > 0 ? at : Math.max(1, head.length);
    rows.push(rest.slice(0, cut));
    rest = rest.slice(cut).trimStart();
  }
  return [...rows, rest];
}

export function shellVoice(io: ChatCommandIo): ShellVoice {
  const style = chatStyleFor(io);
  const columns = Math.min(WIDEST, Math.max(20, chatOutputColumns(io) ?? 80));
  // Bold and the star say it also without a colour.
  const bold = (text: string): string =>
    style.enabled ? style.bold(text) : isChatOutputTty(io) ? `\x1b[1m${text}\x1b[0m` : text;
  const pad = (text: string, cells: number): string =>
    text + " ".repeat(Math.max(0, cells - cellWidth(text)));
  const tint = {
    plain: (text: string) => text,
    good: style.success,
    waits: style.warn,
    bad: style.danger,
  } as const;
  const folded = (text: string, at: number): readonly string[] =>
    inRows(text, Math.max(10, columns - at));
  const rows = (lines: readonly string[]): string => lines.map((line) => `${line}\n`).join("");
  const blue = (text: string, commands: readonly string[]): string =>
    commands.reduce((all, command) => all.replace(command, () => style.accent(command)), text);
  const below = (
    words: string,
    colour: (text: string) => string,
    commands: readonly string[] = [],
  ): string =>
    rows(
      folded(words, 2).map((row) => {
        const parts = commands.reduce<readonly string[]>(
          (all, command) =>
            all.flatMap((part) =>
              commands.includes(part)
                ? [part]
                : part
                    .split(command)
                    .flatMap((piece, index) => (index === 0 ? [piece] : [command, piece])),
            ),
          [row],
        );
        return `  ${parts.map((part) => (commands.includes(part) ? blue(part, [part]) : part === "" ? "" : colour(part))).join("")}`;
      }),
    );
  return {
    first(result, tone = "plain", more = "") {
      const [first = "", ...rest] = folded(more === "" ? result : `${result} ${more}`, 2);
      const isWhole = more !== "" && first.startsWith(`${result} `);
      const head = isWhole
        ? `${bold(tint[tone](result))}${style.muted(first.slice(result.length))}`
        : bold(tint[tone](first));
      return rows([
        `${style.accent(STAR)} ${head}`,
        ...rest.map((row) => `  ${isWhole ? style.muted(row) : bold(tint[tone](row))}`),
      ]);
    },
    head: (words) => rows([`  ${bold(style.accentBright(words))}`]),
    table(table, least = 0) {
      const wide = [
        Math.max(least, widestThing(table)),
        Math.max(0, ...table.map(([, words]) => cellWidth(words))),
      ] as const;
      const wordsAt = 4 + wide[0] + GAP;
      const commandAt = wordsAt + wide[1] + GAP;
      const isBelow = table.some(([, , command = ""]) => commandAt + cellWidth(command) > columns);
      return rows(
        table.flatMap(([thing, words, command = ""]) => {
          const [first = "", ...more] = folded(words, wordsAt);
          const beside = command !== "" && !isBelow;
          return [
            `    ${pad(thing, wide[0] + GAP)}${beside ? pad(first, wide[1] + GAP) + style.accent(command) : first}`,
            ...more.map((row) => " ".repeat(wordsAt) + row),
            ...(command !== "" && isBelow ? [" ".repeat(wordsAt) + style.accent(command)] : []),
          ];
        }),
      );
    },
    also: (words) => below(words, (text) => text),
    last: (words, commands = []) => below(words, style.muted, commands),
  };
}

const SIGNS = { "✓": "success", "✗": "danger", "!": "warn", "▲": "warn" } as const;

/** One row of a command that still writes `omega update — ✓ …`, in the form above: the words stay, the star and the colours come. */
export function dressedRow(row: string, io: ChatCommandIo): string {
  const style = chatStyleFor(io);
  const commands = (words: string): string =>
    words.replace(/`([^`\n]+)`/gu, (_, command: string) => style.accent(command));
  const [, title] = /^omega [a-z]+ — (.+)$/u.exec(row) ?? [];
  if (title !== undefined) {
    const said = title
      .replace(/^[✓✗!▲] /u, "")
      .replaceAll("`", "")
      .replace(/^\p{Ll}/u, (letter) => letter.toUpperCase());
    return `${style.accent(STAR)} ${style.enabled ? style.bold(title.startsWith("✗") ? style.danger(said) : said) : said}`;
  }
  const [, blanks = "", sign, words = ""] = /^( *)([✓✗!▲]) (.*)$/u.exec(row) ?? [];
  if (sign !== undefined)
    return `${blanks}${style[SIGNS[sign as keyof typeof SIGNS]](sign)} ${commands(words)}`;
  const [, before, command] = /^( *\$ )(.+)$/u.exec(row) ?? [];
  if (before !== undefined) return `${style.muted(before)}${style.accent(command!)}`;
  return commands(row);
}

/** `out` for a command whose rows are dressed at a terminal; a pipe, `--json` and a run in the background get them as they are. */
export function dressedOutput(out: ChatOutputStream, args: readonly string[]): ChatOutputStream {
  if (out.isTTY !== true || args.includes("--json") || args.includes("--background")) return out;
  const io: ChatCommandIo = { stdout: out };
  return {
    isTTY: true,
    ...(out.columns === undefined ? {} : { columns: out.columns }),
    write: (text: string | Uint8Array) =>
      out.write(
        typeof text === "string"
          ? text
              .split("\n")
              .map((row) => dressedRow(row, io))
              .join("\n")
          : text,
      ),
  };
}
