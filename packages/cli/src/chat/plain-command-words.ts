/**
 * What a person reads about a command itself: that it did not run, that there is none of that name, what it does. This file
 * takes in nothing of the commands' own files, because their list (command-palette.ts) takes it in.
 */
import type { ChatCommandPaletteRecord } from "./command-palette.js";
import { slashMenuSentence } from "./tui/slash-menu-words.js";

/** An answer as every surface writes one: a blank row, then its rows with two spaces in front. */
export const block = (rows: readonly string[]): string =>
  `\n${rows.map((row) => `  ${row}`).join("\n")}\n`;
const upper = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);
/** How many examples a refused command names: more is a manual, and `/help <name>` has that. */
const MOST_EXAMPLES = 3;

/**
 * `Command not run: ...` with its rows `Extra arguments`, `Valid`, `Try`, `Safe next` and `Search`, as a person reads it: what
 * was wrong, how it is typed, where more stands. Any other text comes back as it is. Many surfaces write that form, for scripts
 * too, so it is read here once and not written twice in each of them.
 */
export function refusalForPerson(text: string): string {
  const rows = text
    .split("\n")
    .map((row) => row.trim())
    .filter((row) => row !== "");
  const [, token, why] = /^Command not run: (\/[\w:-]+) (.+?)\.?$/u.exec(rows[0] ?? "") ?? [];
  if (token === undefined || why === undefined) return text;
  // A row of another kind belongs to this refusal alone, so nothing of it may go.
  const known = /^(?:Extra arguments|Arguments|Valid|Try|Safe next|Search): /u;
  if (rows.slice(1).some((row) => !known.test(row))) return text;
  const valueOf = (name: string): string | undefined =>
    rows
      .find((row) => row.startsWith(`${name}: `))
      ?.slice(name.length + 2)
      .trim();
  const isAboutFlags = why.includes("--json");
  const extra = valueOf("Extra arguments") ?? (isAboutFlags ? valueOf("Arguments") : undefined);
  const said =
    extra !== undefined && extra !== "none"
      ? `${token} does not take “${extra}”.`
      : isAboutFlags
        ? `${token} does not take that.`
        : `${token} ${why}.`;
  const examples = (valueOf("Try") ?? "")
    .split(/ \| | · /u)
    .map((example) => example.replaceAll(" --json", "").trim());
  const tries = [...new Set(examples)].filter((example) => example !== "").slice(0, MOST_EXAMPLES);
  const search = valueOf("Search");
  return block([
    said,
    ...(tries.length > 0 ? [`Try: ${tries.join(" · ")}`] : []),
    ...(search === undefined ? [] : [`${search} says more.`]),
  ]);
}

/** Names that people know from other tools, and what has the same here. */
const ELSEWHERE: ReadonlyMap<
  string,
  readonly { readonly name: string; readonly summary: string }[]
> = new Map([
  ["/version", [{ name: "/status", summary: "what is in use, with the version of Omega" }]],
  ["/shortcuts", [{ name: "/keys", summary: "keyboard shortcuts" }]],
]);

/** A `/name` that is none, in the words of the menu: what it may have been, or where all of them stand. */
export function unknownCommandForPerson(
  token: string,
  found: readonly { readonly name: string; readonly summary: string }[],
): string {
  const near = found.length > 0 ? found : (ELSEWHERE.get(token) ?? []);
  if (near.length === 0) {
    return block([
      `There is no ${token}.`,
      "Type / to see every command, or say what you want in your own words.",
    ]);
  }
  const width = Math.max(...near.map(({ name }) => name.length));
  return block([
    `There is no ${token}. Did you mean:`,
    ...near.map(
      ({ name, summary }) =>
        `  ${name.padEnd(width)}  ${upper(slashMenuSentence(name) ?? summary)}`,
    ),
  ]);
}

/** What the menu says about a command, else its own summary without the typed forms at its end. */
export const commandSentence = ({
  name,
  summary,
}: Pick<ChatCommandPaletteRecord, "name" | "summary">): string =>
  upper(slashMenuSentence(name) ?? summary.split(" — ")[0]!);
const withoutFlags = (typed: string): string => typed.replaceAll(" [--json]", "").trim();

/** `/help <name>`: what it does, how it is typed where it takes something, one example, its other names. */
export function commandHelpForPerson(entry: ChatCommandPaletteRecord): string {
  const { coach } = entry.learning;
  const typed = withoutFlags(coach.usage);
  const example = coach.example?.replaceAll(" --json", "").trim();
  const more = entry.summary.includes(" — ")
    ? entry.summary.slice(entry.summary.indexOf(" — ") + 3)
    : undefined;
  const isNew = (text: string | undefined): text is string =>
    text !== undefined && text !== entry.name && text !== typed;
  return block([
    `${entry.name}: ${commandSentence(entry)}`,
    ...(typed === entry.name ? [] : [`typed: ${typed}`]),
    ...(isNew(more) ? [`more: ${more}`] : []),
    ...(isNew(example) ? [`example: ${example}`] : []),
    ...(entry.aliases.length > 0 ? [`the same: ${entry.aliases.join(", ")}`] : []),
    ...(entry.notes ?? []),
    ...(coach.next === undefined
      ? []
      : [`goes well with: ${withoutFlags(coach.next.replaceAll(" --json", ""))}`]),
    ...(entry.turnEffect === "command-only" ? [] : ["It sends a message to the model."]),
  ]);
}

/** `/help <word>`: the commands it finds, a name and a sentence each. */
export function commandMatchesForPerson(
  query: string,
  found: readonly ChatCommandPaletteRecord[],
): string {
  if (found.length === 0) {
    return block([
      `No command for “${query}”.`,
      "Type / to see every command, or say what you want in your own words.",
    ]);
  }
  const width = Math.max(...found.map(({ name }) => name.length));
  return block([
    `Commands for “${query}”:`,
    ...found.map((entry) => `  ${entry.name.padEnd(width)}  ${commandSentence(entry)}`),
  ]);
}
