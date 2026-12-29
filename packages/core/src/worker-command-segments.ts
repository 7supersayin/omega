/**
 * The simple commands of a shell line, as text, for the command-approval rules
 * (`worker-command-approval.ts`).
 *
 * A prefix rule such as `git push` read against the whole line misses `bash -lc 'git push'`,
 * `echo x && git push` and `echo $(git push)`, and an allow rule such as `git status` lets
 * `git status; rm -rf x` through. Grading every simple command closes both: deny and
 * require-approval rules match when ANY command of the line matches, and an allow list must cover
 * EVERY command of the line.
 *
 * It reuses the shell-line guard's lexer and structure parser (`shell-line-lexer.ts`,
 * `shell-line-commands.ts`), which over-approximate: a word that might be a program is treated as
 * one. Pure and synchronous: nothing is expanded against a filesystem or an environment.
 */
import { parseShellEvents, withFilesOfRedirects, type ShellEvent } from "./shell-line-commands.js";
import { EARLY_ENDS, type EarlyEnd, NOT_FOLLOWED, READS_PARTLY, SPLIT, SUBSTITUTION_AS_FILE, isSpent, isSum, joinedLines, lexShellLine, searchOfScripts, type ShellLexResult, type ShellPart, type ShellRedirect, type ShellSearch, type ShellToken, type ShellWord } from "./shell-line-lexer.js";
import { powerShellAsShellLine } from "./shell-line-powershell-text.js";
import { COMMAND_WRAPPERS, isPowerShell, isShellProgram, readsLinesLikeBash, scanShellInvocation, scanWrapper } from "./shell-line-wrappers.js";
import { withPlainProgramNames } from "./program-names.js";

/** The simple commands of a line, split two ways. */
export interface OmegaShellCommandSegments {
  /**
   * Every command text a deny or require-approval rule is matched against: each simple command,
   * the command a wrapper such as `sudo`, `env` or `timeout` starts, and a `bash -c` invocation as
   * well as the commands of its script.
   */
  readonly all: readonly string[];
  /**
   * The commands an allow list must cover: each simple command, with a `bash -c '<literal script>'`
   * replaced by the commands of its script. A `bash -c` whose script is not literal stays as it is,
   * and so does the script of a shell that does not read a line the way bash does (`fish`, `pwsh`;
   * see {@link scriptStandsForLine}), so it must be allowed by name (fail closed).
   */
  readonly leaves: readonly string[];
}

/** One simple command of a line, as {@link omegaShellCommandWords} reads it. */
export interface OmegaShellCommandWords {
  /** The words after quote removal, each kept whole: `':!x -S'` stays one word. */
  readonly words: readonly string[];
  /**
   * Per word, whether the shell passes it on exactly as shown: literal text with no unquoted glob or
   * brace (`*`, `?`, `[`, `{`), on a line that lexed cleanly.
   */
  readonly exact: readonly boolean[];
}

const MAX_DEPTH = 8;

/**
 * Split a shell line into its simple commands.
 *
 * @param line - The command line as a shell would read it.
 * @returns The command texts, in order, deduplicated. Words are shown after quote removal; an
 * expansion is shown as written (`$NAME`, `$(…)`).
 */
export function splitOmegaShellCommandSegments(line: string): OmegaShellCommandSegments {
  const { all, leaves } = readShellSegments(line);
  return { all, leaves };
}

interface ShellSegmentsRead extends OmegaShellCommandSegments {
  /** What a plain `sh` runs of a `$[…]` (`$[ a & b ]` is a sum elsewhere), Bash 3.2 of a here-document, or PowerShell of a text for it, for the deny and ask rules. */
  readonly ruled: readonly string[];
  /** Those of them that PowerShell runs: they count for the risk as well. */
  readonly inPowerShell: readonly string[];
}

/** The same with what only another shell reads in the line. Internal. */
export function readShellSegments(line: string): ShellSegmentsRead {
  return readOnce("segments", line, () => segmentsOf(line));
}

function segmentsOf(line: string): ShellSegmentsRead {
  const into = { all: [] as OmegaShellCommandWords[], leaves: [] as OmegaShellCommandWords[], ruled: [] as OmegaShellCommandWords[], inPowerShell: [] as OmegaShellCommandWords[], outside: [] as OmegaShellCommandWords[], found: { early: false } };
  collect(tokensOf(line, into), 0, into);
  // A line of assignments alone: an allow list covers it by the commands in their values, but not by a part of those.
  if (into.found.early && into.outside.length === 0) notCertain(into);
  const all = unique(into.all.map(joinWords)), known = new Set(all);
  return { all, leaves: unique(into.leaves.map(joinWords)), ruled: unique(into.ruled.map(joinWords)).filter((text) => !known.has(text)), inPowerShell: unique(into.inPowerShell.map(joinWords)).filter((text) => !known.has(text)) };
}

/**
 * The words of each command of {@link OmegaShellCommandSegments.all}, with every word's boundaries
 * kept. A reader that weighs flags must use these: the joined text cannot tell the one argument
 * `':!x -S'` from the two words `:!x` and `-S`. A command with no words (`X=1`, `> f`) is listed
 * too, with none, so the count is every command of the line.
 */
export function omegaShellCommandWords(line: string): readonly OmegaShellCommandWords[] {
  const lexed = lexShellLine(line, false, false, undefined, searchNow());
  const all: OmegaShellCommandWords[] = [];
  collect(lexed.tokens, 0, { all, leaves: [] });
  if (lexed.differs) simplerReading(line, 0, { all, leaves: [] });
  if (lexed.anomalies.length === 0) return all;
  return all.map(({ words }) => ({ words, exact: words.map(() => false) }));
}

/** One redirect of a simple command: its operator and its target as written (expansions shown as `$NAME`, `$(…)`). */
export interface ShellLineRedirect {
  readonly op: string;
  readonly target: string;
}

/** What the rules read of a line besides its commands. Internal: the command approval reads it. */
export interface ShellLineReading {
  /**
   * Every redirect the line's simple commands make, at every depth the segments are read at: in `$(…)`, behind a
   * wrapper, and in the literal script of `bash -c '…'`.
   */
  readonly redirects: ShellLineRedirect[];
  /** Part of the line nests deeper than the segments are read, so commands in it are in neither list. */
  tooDeep: boolean;
  /** The line, or a script in it, may hold more than was read ({@link ShellLexResult.unread}). */
  notCertain?: boolean;
  /**
   * The words of every simple command, at the same depths, after quote removal and with expansions as written: a quoted
   * `a;` or `a)` stays one word of its command, and a substitution's `)` never ends the command that holds it.
   */
  readonly commands: (readonly string[])[];
}

/** Read a line's redirects and depth (see {@link ShellLineReading}). Internal. */
export function readShellLineAtAnyDepth(line: string): ShellLineReading {
  return readOnce("line", line, () => {
    const reading: ShellLineReading = { redirects: [], tooDeep: false, commands: [] };
    const into: Into = { leaves: [], reading };
    collect(tokensOf(line, into), 0, into);
    return reading;
  });
}

/** One simple command of a line, word by word, after bash's brace expansion (`d{e,}ploy` is `deploy`). */
export interface OmegaShellCommandWordDetails {
  /** Each word after quote removal; an expansion is shown as written (`$(…)`), a parameter as `${NAME}` (`$a'b'` is `${a}b`). */
  readonly texts: readonly string[];
  /**
   * Each word's text when it is only literal text (quoted or not), else undefined: a word with an
   * expansion, an unquoted glob character (`*`, `?`, `[`: its files decide the words) or a brace
   * sequence (`{a..z}`).
   */
  readonly literals: readonly (string | undefined)[];
  /** Whether each word holds an unquoted expansion that bash splits into words: `c='omega deploy'; $c` runs two. */
  readonly splits: readonly boolean[];
  /**
   * The command's leading `NAME=value` words, after quote removal (a line's bare `c='…'` is a command of only these). A
   * `for NAME in …` loop is a command of one `NAME=word` per word of its list.
   */
  readonly assignments: readonly string[];
  /** What the words may be that a word with braces makes, by the index of that word: only of one that is not written out. */
  readonly made?: ReadonlyMap<number, MadeNames>;
}

/**
 * The same simple commands as {@link splitOmegaShellCommandSegments}, kept as words, so a rule can
 * read an argument as the program receives it: `a' --help'` is one word, never the word `--help`.
 *
 * @param line - The command line as a shell would read it.
 * @returns Every simple command (including those inside substitutions, `bash -c` scripts and after a
 * wrapper), and whether some part of the line was not read with certainty: the lexer could not, or it nests too deeply.
 */
export function omegaShellCommandWordDetails(line: string): OmegaShellLineWordDetails {
  return readOnce("words", line, () => wordDetailsOf(line));
}

/** What {@link omegaShellCommandWordDetails} gives. */
interface OmegaShellLineWordDetails {
  readonly commands: readonly OmegaShellCommandWordDetails[];
  readonly anomalies: boolean;
}

function wordDetailsOf(line: string): OmegaShellLineWordDetails {
  const details: OmegaShellCommandWordDetails[] = [];
  const others: OmegaShellCommandWordDetails[] = [];
  const reading: ShellLineReading = { redirects: [], tooDeep: false, commands: [] };
  const found = { early: false, anomalies: false };
  let answer: boolean | undefined;
  const names = (): boolean => (answer ??= readOnce("may name", line, () => mayNameDeployment(line)));
  const tokens = tokensOf(line, { leaves: [], reading, details: others, others, found, names });
  collect(tokens, 0, { leaves: [], reading, details, others, names });
  if (others.length === 0) return { commands: details, anomalies: found.anomalies || reading.tooDeep };
  // A variable that the line sets once is set once: what more than one reading finds stands there once.
  const seen = new Set(details.map((command) => JSON.stringify(command)));
  const more = others.filter((command) => seen.size < seen.add(JSON.stringify(command)).size);
  return { commands: [...details, ...more], anomalies: found.anomalies || reading.tooDeep };
}

/** The texts of {@link OmegaShellCommandSegments.all}: every simple command of the line. */
export function omegaShellCommandSegments(line: string): readonly string[] {
  return splitOmegaShellCommandSegments(line).all;
}

/**
 * Join an argv into one line a shell reads back as the same words: each word that is not plainly
 * safe is single-quoted.
 *
 * @param argv - Program first, then its arguments.
 * @returns The line, such as `bash -lc 'git push origin'`.
 */
export function formatOmegaShellArgv(argv: readonly string[]): string {
  return argv.map((word) => (/^[A-Za-z0-9_@%+=:,./-]+$/.test(word) ? word : `'${word.replace(/'/g, "'\\''")}'`)).join(" ");
}

/** Where one reading puts what it finds: the commands for the rules (`all`), the allow list's `leaves`, and the {@link ShellLineReading}. */
interface Into {
  readonly all?: OmegaShellCommandWords[];
  readonly leaves: OmegaShellCommandWords[];
  /** The commands that are made of words with braces ({@link commandsWrittenOut}). */
  readonly writtenOut?: OmegaShellCommandWords[];
  readonly reading?: ShellLineReading;
  /** Each command's words after brace expansion ({@link omegaShellCommandWordDetails}). */
  readonly details?: OmegaShellCommandWordDetails[];
  /** The same of the commands that only another shell reads in the line, as `ruled`. */
  readonly others?: OmegaShellCommandWordDetails[];
  /** Whether the line {@link mayNameDeployment}, for the `details`. */
  readonly names?: () => boolean;
  /** The text is read by the simpler rules of {@link lexShellLine}. */
  readonly simple?: true | "partly";
  /** The text is read as a plain `sh` does. */
  readonly plainSh?: boolean;
  /** The text's here-documents end in this way ({@link EARLY_ENDS}). */
  readonly early?: EarlyEnd;
  /** The commands only a plain `sh` or Bash 3.2 reads in the line ({@link readShellSegments}). */
  readonly ruled?: OmegaShellCommandWords[];
  /** Those of them that PowerShell runs of a text for it. */
  readonly inPowerShell?: OmegaShellCommandWords[];
  /** `early`: set when a here-document of the line ends elsewhere in one of the {@link EARLY_ENDS}. `anomalies`: the lexer could not read some part of the line itself. */
  readonly found?: { early: boolean; anomalies?: boolean };
  /** A process substitution behind a redirect is read as its file, wherever it stands ({@link withFilesOfRedirects}). */
  readonly files?: true;
  /** Those of the `leaves` that stand outside the value of an assignment. */
  readonly outside?: OmegaShellCommandWords[] | undefined;
  /** Each simple command with where its wrappers' commands start ({@link shellCommandChains}). */
  readonly chains?: ShellCommandChain[];
  /** The scripts with expansions in them ({@link readFilledScripts}). */
  readonly filled?: Map<string, string>;
  /** Whether the script of this program goes into `filled`. */
  readonly fills?: (program: string) => boolean;
  /** Those of `filled` that the text itself gives to `eval`, and no script or substitution in it. */
  readonly direct?: Set<string>;
}

const PAST_A_BACKTICK: ReadonlySet<string> = new Set(["unterminated backquote", "unterminated double quote", "unterminated single quote"]);

/** Where the commands go that only another shell reads: to the deny and ask rules, and to the words a deployment is looked for in. */
function ofOthers(into: Into): Into | undefined {
  if (into.ruled === undefined && into.others === undefined) return undefined;
  return { leaves: [], ...(into.ruled === undefined ? {} : { all: into.ruled }), ...(into.others === undefined ? {} : { details: into.others }), ...(into.names === undefined ? {} : { names: into.names }), ...(into.inPowerShell === undefined ? {} : { inPowerShell: into.inPowerShell }), ...(into.filled === undefined ? {} : { filled: into.filled }), ...(into.files === undefined ? {} : { files: into.files }), ...(into.fills === undefined ? {} : { fills: into.fills }) };
}

/** {@link lexShellLine}, read and spent once in a judgement for each way to read `text`. */
function lexOnce(text: string, plainSh = false, simple: true | "partly" | false = false, early?: EarlyEnd): ShellLexResult {
  return readOnce(`tokens ${plainSh} ${simple} ${early}`, text, () => {
    spendShellReading(text.length);
    return lexShellLine(text, plainSh, simple, early, searchNow());
  });
}

/** The tokens of `text`; when they may not hold every command, {@link tooDeep} or {@link notCertain} records it. */
function tokensOf(text: string, into: Into, depth = 0): readonly ShellToken[] {
  const lexed = lexOnce(text, into.plainSh, into.simple, into.early);
  const others = ofOthers(into);
  if (into.found !== undefined && into.simple === undefined && depth === 0) into.found.anomalies ||= lexed.anomalies.some((anomaly) => into.filled === undefined || anomaly !== SUBSTITUTION_AS_FILE);
  if (lexed.anomalies.includes(NOT_FOLLOWED)) tooDeep(into);
  if (lexed.unread) notCertain(into);
  if (lexed.unread || lexed.differs) simplerReading(text, depth, into);
  // The deny and ask rules read the line as the shells do after they have joined its lines, too.
  if (others !== undefined && into.simple === undefined && into.early === undefined && lexed.anomalies.includes(SPLIT)) {
    const own: Into = { ...others, files: true, ...(into.plainSh === undefined ? {} : { plainSh: into.plainSh }) };
    collect(tokensOf(joinedLines(text), own, depth), depth, own);
  }
  // Where the lexer is not sure of an end, a shell may go on: a deployment is looked for at each place where a command may start.
  if (lexed.unread && into.others !== undefined && into.simple === undefined) {
    for (const piece of piecesOf(text)) collect(lexShellLine(piece, false, false, undefined, searchNow()).tokens, depth, { leaves: [], details: into.others, ...(into.names === undefined ? {} : { names: into.names }) });
  }
  // Bash 3.2 ends a here-document of the text before its end word. An allow list does not see that: every other shell takes it as text.
  if (lexed.early && into.early === undefined && others !== undefined) {
    if (into.found !== undefined) into.found.early = true;
    for (const early of into.simple === undefined ? EARLY_ENDS : []) {
      for (const simple of [undefined, true, "partly"] as const) {
        const own: Into = { ...others, early, ...(simple === undefined ? {} : { simple }) };
        collect(tokensOf(text, own, depth), depth, own);
      }
    }
  }
  // No shell runs a line with a quote or a backtick too many, but PowerShell takes a backtick for its escape sign, and commands may follow.
  if (text.includes("`") && into.plainSh !== true && into.early === undefined && lexed.anomalies.some((anomaly) => PAST_A_BACKTICK.has(anomaly)))
    readAsPowerShell(text, depth, into);
  // A plain `sh` knows no `$[…]` and no `((…))`: a `|`, a quote or a line break in one is its own there. The deny and ask rules see the
  // commands it reads. Where the text is no sum, or its `<<` has an end word, more of the line than the sum differs.
  if (into.simple === undefined && into.plainSh !== true && (lexed.lists || text.includes("$["))) {
    const plain = lexOnce(text, true);
    if (!lexed.unread && (!lexed.oldSums.every(isSum) || shiftHasAnEnd(lexed.oldSums, text))) notCertain(into);
    if (others !== undefined) collect(plain.tokens, depth, { ...others, plainSh: true });
    // An allow list also names the commands of a `((…))` that is no sum.
    if (lexed.noSum) collect(plain.tokens, depth, { leaves: into.leaves, plainSh: true });
  }
  return lexed.tokens;
}

/** The commands PowerShell runs of `text`, for the deny and ask rules and the search for a deployment. Of a text with a string open to its end it runs none. */
function readAsPowerShell(text: string, depth: number, into: Into): void {
  const others = ofOthers(into);
  if (into.simple !== undefined || others === undefined) return;
  const budget = activeBudget;
  activeBudget = budget?.aside;
  try {
    const { line, open } = readOnce("powershell", text, () => powerShellAsShellLine(text));
    // Each command stands at the start of a line here, so the names of programs count as the system takes them: `GIT` is `git` on Windows and on a Mac.
    if (open) return;
    const before = into.ruled?.length ?? 0;
    collect(lexOnce(line).tokens, depth, others);
    const plain = namesAsWritten ? line : withPlainProgramNames(line);
    if (plain !== line) collect(lexOnce(plain).tokens, depth, others);
    for (const command of into.ruled?.slice(before) ?? []) into.inPowerShell?.push(command);
  } finally {
    activeBudget = budget;
  }
}

/** Set only inside {@link withStartedLine}. */
let startedLine = false;

/** Run one judgement, which waits for nothing, of a line that Omega writes from the words it starts: a shell in it is named, and none reads the line itself. Internal. */
export function withStartedLine<T>(judge: () => T): T {
  const outer = startedLine;
  startedLine = true;
  try {
    return judge();
  } finally {
    startedLine = outer;
  }
}

/** Set only inside {@link withNamesAsWritten}. */
let namesAsWritten = false;

/** Run one judgement, which waits for nothing, that knows each program only by the name it is written with. Internal. */
export function withNamesAsWritten<T>(judge: () => T): T {
  const outer = namesAsWritten;
  namesAsWritten = true;
  try {
    return judge();
  } finally {
    namesAsWritten = outer;
  }
}

/** What a line for PowerShell holds and one for Bash seldom does: its escape sign, an assignment with a `$`, its calls, blocks and lists. */
const MARK_OF_POWERSHELL =
  /`|\$(?:[\w:.[\]]+|\{[^}\n]{1,100}\})\s*[-+*/]?=|(?:^|[\s;|&(){}])(?:[.&]\s*["'{$(\w]|(?:iex|invoke-\w+|foreach-object|where-object)(?![\w-])|(?:try|catch|finally|do|else)\s*\{|(?:if|elseif|while|for|foreach|switch)\s*\(|return\s)|\|\s*[%?]\s*\{|<#|@["'({]/iu;

/** The commands PowerShell runs of a line that is given on Windows without the shell that gets it: Git Bash and PowerShell both may, so both readings count for the deny and ask rules. Internal. */
export function commandsForPowerShell(line: string): readonly string[] {
  if (startedLine || process.platform !== "win32" || !MARK_OF_POWERSHELL.test(line)) return [];
  const ruled: OmegaShellCommandWords[] = [];
  readAsPowerShell(line, 0, { leaves: [], ruled });
  return unique(ruled.map(joinWords));
}

/** The pieces of `text`, as written and with its {@link joinedLines}, between the signs that end a command, and between these and quotes, brackets and braces. */
function piecesOf(text: string): ReadonlySet<string> {
  const texts = [...new Set([text, joinedLines(text)])];
  spendShellReading(text.length * 2 * texts.length);
  return new Set([/[\n;&|]/, /[\n;&|(){}`"']/].flatMap((signs) => texts.flatMap((one) => one.split(signs))).map((piece) => piece.trim()).filter((piece) => /\S\s+\S/.test(piece) || piece.includes("=")));
}

/**
 * What stands at each place of a line where a shell may start a command, and what that starts behind a setting, a redirect or a program
 * such as `env`: a rule may name one there that the reading did not find. Internal.
 */
export function startsOfCommands(line: string): readonly string[] {
  const texts = new Set([line, joinedLines(line)].flatMap((text) => [text, text.replace(/([<>])[&|]/g, "$1")])); // the `&` of `2>&1` ends no command
  for (const text of [...texts]) texts.add(text.replace(/(\)[^\s;&|(){}`"']+)[ \t]/g, "$1\n")); // a word right behind a `)` may belong to a list
  spendShellReading([...texts].reduce((sum, text) => sum + text.length, 0));
  const pieces = new Set([...texts].flatMap((text) => text.split(/[\n;&|(){}`"']/)).map((piece) => piece.trim().replace(/^(?:(?:!|do|then|else|elif|if|while|until|time(?:\s+-p)?)\s+)+/, "")));
  return unique([...pieces].filter((piece) => piece !== "").flatMap((piece) => {
    if (!/[\s\\]/.test(piece)) return [piece];
    const { all, ruled } = readShellSegments(piece);
    return [piece, ...all, ...ruled];
  }));
}

/** Reads `text` once more by the simpler rules, where its parts may end elsewhere: what counts is the stricter answer. */
function simplerReading(text: string, depth: number, into: Into): void {
  if (into.simple !== undefined) return;
  for (const simple of READS_PARTLY.test(text) ? [true, "partly"] as const : [true] as const) {
    const simpler: Into = { ...into, simple };
    collect(tokensOf(text, simpler, depth), depth, simpler);
  }
}

/** Whether a line of `text` may be the end word of a here-document that a plain `sh` reads in the `<<` of a sum. */
function shiftHasAnEnd(sums: readonly string[], text: string): boolean {
  const shifts = sums.filter((sum) => sum.includes("<<"));
  if (shifts.length === 0) return false;
  const word = (part: string): string => part.replace(/[)\]}`"][^]*$/, "");
  const lines = new Set(`${text}\n${joinedLines(text)}`.split("\n").map((line) => word(line.replace(/^\t+/, ""))));
  return shifts.some((sum) => [...sum.replace(/"/g, "").matchAll(/<<-?\s*([^\s<>|&;()]*)/g)].some(([, end = ""]) => lines.has(word(end))));
}

/** A shell may read the text in another way than the lexer: of all allow rules only `*` covers it, and no policy with other rules allows it. */
function notCertain(into: Into): void {
  into.leaves.push({ words: ["$(…)"], exact: [false] });
  if (into.reading !== undefined) into.reading.notCertain = true;
}

/** Commands nested deeper than the rules are read: no allow rule covers them, and the approval asks about the line. */
function tooDeep(into: Into): void {
  into.leaves.push({ words: ["$(…)"], exact: [false] });
  if (into.reading !== undefined) into.reading.tooDeep = true;
}

/** The words of a `[[`, `case` or `for` have no end, or are no test. A plain `sh` knows no `[[` and runs what follows it: the deny and ask rules see that, also `behind` the operators of a test. */
function openPart(tokens: readonly ShellToken[], depth: number, into: Into, behind?: readonly (readonly ShellWord[])[]): void {
  if (behind !== undefined) {
    into.ruled?.push(...behind.map((words) => ({ words: words.map(renderWord), exact: words.map(isExactWord) })));
    return;
  }
  notCertain(into);
  const others = into.plainSh === true ? undefined : ofOthers(into);
  if (others !== undefined) collect(tokens, depth, { ...others, plainSh: true });
}

function collect(tokens: readonly ShellToken[], depth: number, into: Into): void {
  if (depth > MAX_DEPTH) {
    tooDeep(into);
    return;
  }
  if (into.files === undefined) {
    // The deny and ask rules read a line on the screen as they read one of a script, too.
    const others = ofOthers(into);
    const read = others === undefined ? tokens : withFilesOfRedirects(tokens, true);
    if (others !== undefined && read.length < tokens.length) collect(read, depth, { ...others, files: true });
  }
  for (const event of parseShellEvents(into.filled === undefined && into.files === undefined ? tokens : withFilesOfRedirects(tokens, into.files), into.plainSh === true, (behind) => openPart(tokens, depth, into, behind))) {
    if (event.kind === "arith") {
      for (const body of event.nested) collect(body, depth + 1, into);
      continue;
    }
    if (event.kind === "for") {
      // Each word of the list is a value of the loop's variable.
      const values = into.details === undefined ? [] : commandWords(event.words ?? [], [], into.names).texts;
      if (values.length > 0) into.details?.push({ texts: [], literals: [], splits: [], assignments: values.map((value) => `${event.name}=${value}`) });
    }
    if (event.kind !== "command") {
      collectSubstitutions(event.words ?? [], depth, into);
      continue;
    }
    // A substitution runs wherever it is written: in an assignment, a redirect target or an unquoted here-document body too.
    collectSubstitutions(event.assignments, depth, into.outside === undefined ? into : { ...into, outside: undefined });
    for (const redirect of event.redirects) {
      if (redirect.target !== undefined) {
        into.reading?.redirects.push({ op: redirect.op, target: renderWord(redirect.target) });
        collectSubstitutions([redirect.target], depth, into);
      }
      if (redirect.heredoc !== undefined) collectSubstitutions([{ kind: "word", parts: redirect.heredoc }], depth, into);
    }
    if (event.words.length === 0) {
      // An assignment's value is text a later word may run (`c='omega deploy'; $c`).
      if (event.assignments.length > 0) into.details?.push(commandWords([], event.assignments, into.names));
      into.all?.push({ words: [], exact: [] });
      continue;
    }
    collectSubstitutions(event.words, depth, into);
    const command = { words: event.words.map(renderWord), exact: event.words.map(isExactWord) };
    into.reading?.commands.push(command.words);
    into.all?.push(command);
    into.chains?.push({ words: command.words, starts: [0] });
    into.details?.push(commandWords(event.words, event.assignments, into.names));
    addInputAsScript(event.words, event.redirects, into);
    const scripts = new Set<string>();
    const replaced = collectInvocation(event.words, command, depth, into, scripts);
    if (!collectWrittenOut(event, depth, into, scripts) && !replaced) {
      into.leaves.push(command);
      into.outside?.push(command);
    }
  }
}

/** Builtins that print their words or drop them: however many there are, they start nothing. */
const ONLY_PRINTS: ReadonlySet<string> = new Set(["echo", "printf", ":", "true", "false"]);

/** Reads a command with braces once more, as the words that Bash makes of them: `{git,push}` is `git push`. True when a script stands for it ({@link collectInvocation}). */
function collectWrittenOut(event: Extract<ShellEvent, { kind: "command" }>, depth: number, into: Into, scripts: Set<string>): boolean {
  if (into.details !== undefined) return false; // the details hold the words that braces make
  const made = withBracesWrittenOut(event.words);
  if (made === undefined) return false;
  if (made === "too many" && !ONLY_PRINTS.has(literalText(event.words[0]!) ?? "")) tooManyWords(into);
  if (made === "too many" || made.length === 0) return false;
  const command = { words: made.map(renderWord), exact: made.map(isExactWord) };
  spendShellReading(command.words.length);
  into.reading?.commands.push(command.words);
  into.all?.push(command);
  into.writtenOut?.push(command);
  if (event.redirects.some(({ op }) => op.startsWith("<<"))) into.all?.push({ words: [...command.words, "<<<"], exact: [] });
  into.chains?.push({ words: command.words, starts: [0] });
  addInputAsScript(made, event.redirects, into);
  return collectInvocation(made, command, depth, into, scripts);
}

/** The braces of a command make more words than are read: the judgement asks about the line, or refuses it beside a deny rule. */
function tooManyWords(into: Into): void {
  if (activeBudget !== undefined) throw new ShellReadingTooLarge(true);
  tooDeep(into);
  into.writtenOut?.push(TOO_MANY_WORDS);
}

/** The same for a line that `program` reads in these words: `eval '{git,push}'` is `eval git push`. */
function collectTextWrittenOut(program: string, words: readonly ShellWord[], into: Into): void {
  if (into.all === undefined && into.writtenOut === undefined) return;
  const text = textWrittenOut(words.map(scriptText).join(" "));
  if (text === "too many") tooManyWords(into);
  if (text === undefined || text === "too many") return;
  into.all?.push({ words: [program, text], exact: [] });
  into.writtenOut?.push({ words: [program, text], exact: [] });
}

/** The commands of `text`, their braces written out, as one line; undefined when they have none, "too many" as {@link withBracesWrittenOut} says it. */
function textWrittenOut(text: string, depth = 0): string | "too many" | undefined {
  if (!text.includes("{") || depth > MAX_DEPTH) return undefined;
  let isMade = false;
  const commands: string[] = [];
  for (const event of parseShellEvents(lexOnce(text, false).tokens)) {
    if (event.kind !== "command") continue;
    const made = withBracesWrittenOut(event.words);
    if (made === "too many" && !ONLY_PRINTS.has(literalText(event.words[0]!) ?? "")) return made;
    const written = made === "too many" ? undefined : made;
    const words = (written ?? event.words).map(renderWord);
    isMade ||= written !== undefined;
    const runsText = words.some((word) => word === "eval" || word === "trap" || isShellProgram(baseName(word) ?? ""));
    for (const [index, word] of words.entries()) {
      const inner = runsText ? textWrittenOut(word, depth + 1) : undefined;
      if (inner === "too many") return inner;
      if (inner !== undefined) words[index] = inner;
      isMade ||= inner !== undefined;
    }
    commands.push(words.join(" "));
  }
  return isMade ? commands.join("; ") : undefined;
}

let partsAreRated = false;
/** Whether what is read now lost its quotes, so that data in it may look like a list: one part of a line, or one program of a line that a walk went through. */
const hasNoQuotes = (): boolean => partsAreRated || scriptsAreRead;

/**
 * Rates the commands of a line one by one, or reads a word of it as a line. Those that braces make are among the commands, and each stands
 * there without its quotes, so no brace in one is read as a list again.
 */
export function withPartsRated<T>(rate: () => T): T {
  const before = partsAreRated;
  partsAreRated = true;
  try {
    return rate();
  } finally {
    partsAreRated = before;
  }
}

/** Stands for a command whose braces make too many words to read. */
const TOO_MANY_WORDS: OmegaShellCommandWords = { words: [], exact: [] };

/**
 * The commands of a line that have braces, with the words that Bash makes of these: what they start is not written in the line.
 * Undefined when the words of one are too many to read. `readings`: how often the texts are read.
 */
export function commandsWrittenOut(line: string, readings = 1): readonly string[] | undefined {
  if (hasNoQuotes() || !line.includes("{")) return [];
  if (lastWrittenOut?.line !== line) lastWrittenOut = { line, texts: readWrittenOut(line, readings) };
  return lastWrittenOut.texts;
}

/** The last line {@link commandsWrittenOut} read: outside a judgement, too, its rating asks more than once. */
let lastWrittenOut: { readonly line: string; readonly texts: readonly string[] | undefined } | undefined;

function readWrittenOut(line: string, readings: number): readonly string[] | undefined {
  return readOnce("written out", line, () => withinOwnShellReadBudget(new ShellReadBudget(line.length), () => {
    const into: Into = { leaves: [], writtenOut: [] };
    collect(tokensOf(line, into), 0, into);
    const made = into.writtenOut!;
    if (made.includes(TOO_MANY_WORDS)) return undefined;
    const texts = unique(made.map(joinWords));
    spendShellReading(texts.reduce((sum, text) => sum + text.length * readings, 0));
    return texts;
  }, () => undefined));
}

/**
 * Whether an allow list covers a `-c` line of `shell` by the commands of its script: only when the commands read here
 * are the ones that shell runs. `zsh` counts too: `OMEGA_SHELL` can choose it, and rules name its commands.
 */
function scriptStandsForLine(shell: string): boolean {
  return readsLinesLikeBash(shell) || shell === "zsh";
}

/**
 * Follow a shell or a chain of wrappers from the command's program. Returns true when the shell's literal script
 * replaced the segment for the allow list ({@link scriptStandsForLine}). A chain is followed in one pass
 * (`env env … true` reads each word once); only the texts it hands the rules cost more, and each is spent from the
 * judgement's reading budget. `scripts`: those of the same command that were read already.
 */
function collectInvocation(shellWords: readonly ShellWord[], command: OmegaShellCommandWords, depth: number, into: Into, scripts = new Set<string>()): boolean {
  const literals = shellWords.map(literalText);
  const splits: (readonly [string, OmegaShellCommandWords[]])[] = [];
  const followed = new Set<string>();
  const chain = into.chains?.at(-1);
  // The characters of the words from `start` on, one more for each word: what a text of them costs to read.
  let left = command.words.reduce((sum, word) => sum + word.length + 1, 0);
  let start = 0;
  let replaced = false;
  for (;;) {
    const program = into.filled === undefined ? baseName(literals[start]) : plainName(literals[start]);
    if (program === undefined) break;
    if (isShellProgram(program)) {
      const scan = scanShellInvocation(literals, start + 1);
      const script = scan.inlineCommand ?? (scan.command !== undefined ? literals[scan.command] : undefined);
      if (script !== undefined) {
        replaced = start === 0 && scriptStandsForLine(program);
        const inner = replaced ? into : { ...into, leaves: [] };
        if (scripts.has(`${program} ${script}`)) break;
        scripts.add(`${program} ${script}`);
        collect(tokensOf(script, inner, depth + 1), depth + 1, inner);
        if (isPowerShell(program)) readAsPowerShell(script, depth + 1, inner);
      } else {
        if (into.filled !== undefined && into.fills?.(program) !== false) addFilledScript(shellWords, start, into.filled);
        const { command: at } = scanShellInvocation(shellWords.map(scriptText), start + 1);
        if (at !== undefined) collectTextWrittenOut(program, [shellWords[at]!], into);
      }
      break;
    }
    const operand = start + (literals[start + 1] === "--" ? 2 : 1);
    if (program === "eval" || program === "trap") collectTextWrittenOut(program, shellWords.slice(operand, program === "trap" ? operand + 1 : undefined), into);
    if (program === "eval" && into.filled !== undefined && into.fills?.(program) !== false) addScript(shellWords.slice(operand), into.filled, depth === 0 ? into.direct : undefined);
    if (program === "trap" && into.filled !== undefined && into.fills?.(program) !== false && shellWords.length > operand + 1) addScript([shellWords[operand]!], into.filled);
    const wrapper = COMMAND_WRAPPERS[program];
    if (wrapper === undefined) break;
    followed.add(program);
    const scan = scanWrapper(wrapper, literals, start + 1);
    if (scan.split !== undefined && !scripts.has(`-S ${scan.split}`)) splits.push([scan.split, start === 0 ? into.leaves : []]);
    if (scan.split !== undefined) scripts.add(`-S ${scan.split}`);
    if (scan.program <= start) break;
    for (let word = start; word < scan.program && word < command.words.length; word += 1) left -= command.words[word]!.length + 1;
    if (into.all !== undefined || chain !== undefined) spendShellReading(left);
    chain?.starts.push(scan.program);
    into.all?.push({ words: command.words.slice(scan.program), exact: command.exact.slice(scan.program) });
    // For the words after expansion, the longer command read before holds every word of this one, so a wrapper repeated
    // in the chain adds nothing.
    if (into.details !== undefined && !followed.has(baseName(literals[scan.program]) ?? "")) {
      spendShellReading(left);
      into.details.push(commandWords(shellWords.slice(scan.program), [], into.names));
    }
    start = scan.program;
  }
  // Each wrapper's `-S` string, innermost first, as the wrappers were read before.
  for (const [split, leaves] of splits.reverse()) collect(tokensOf(split, { ...into, leaves }, depth + 1), depth + 1, { ...into, leaves: [] });
  return replaced;
}

function collectSubstitutions(words: readonly ShellWord[], depth: number, into: Into): void {
  for (const word of words) {
    for (const part of word.parts) {
      if (part.kind === "command-sub" || part.kind === "process-sub") collect(part.body, depth + 1, into);
      else if (part.kind === "complex-param" || part.kind === "arith") for (const body of part.nested) collect(body, depth + 1, into);
    }
  }
}

function renderWord(word: ShellWord): string {
  return word.parts.map(renderPart).join("");
}

function renderPart(part: ShellPart): string {
  switch (part.kind) {
    case "text":
      return part.text;
    case "param":
      return `$${part.name}`;
    case "complex-param":
      return `\${${part.text}}`;
    case "command-sub":
      return "$(…)";
    case "arith":
      return `$((${part.body}))`;
    case "process-sub":
      return "<(…)";
  }
}

/** One character of a word's literal text (`special` when unquoted), or an expansion. */
type Atom = { readonly kind: "char"; readonly char: string; readonly special: boolean } | Exclude<ShellPart, { kind: "text" }>;

/**
 * More words than this from one word's braces leaves that word unknown rather than expanded. Past the first number they may make no
 * more characters in all than the last: a list of file names does not, long data does, and each of its words is as long as the data.
 * Where the line {@link mayNameDeployment} only the number of the words counts.
 */
const FEW_BRACE_WORDS = 32, MAX_BRACE_WORDS = 256, MAX_BRACE_CHARACTERS = 65_536;
const BRACE_SEQUENCE = /^(?:-?\d+\.\.-?\d+|[A-Za-z]\.\.[A-Za-z])(?:\.\.-?\d+)?$/;

/** Four letters in a row of `omega` or `deploy`, or the start of `index.js`. */
const PART_OF_A_NAME = /omeg|mega|depl|eplo|ploy|index\./i;
/** The names a line is looked through for, a folder that a runtime starts among them. */
const NAMES_LOOKED_FOR = ["omega", "omega.js", "omega.mjs", "omega.cjs", "index", "index.js", "index.mjs", "index.cjs", "index.ts", "index.mts", "index.cts", "dist", "src", "deploy"];
/** A brace beside a sign of a name, in front of its `{` or behind its `}`. */
const BRACE_IN_A_NAME = /[\w?*\]@/.-]\{|\}(?:[\w?*[{@/-]|\.[a-z?])/i;
/** A parameter such as `$1` or `$@` beside a sign of a name: it may be empty. The price `$5.00` has none. */
const PARAMETER_IN_A_NAME = /[A-Za-z?*\]}]\$[\d@*#?!$-]|\$[\d@*#?!$-]+(?:[A-Za-z?*[{$]|\.[A-Za-z?])/;
/** A runtime, and what it may start by the name of a folder. */
const RUNTIME_NAME = /(?<![\w-])(?:node(?:js)?|bun|deno|tsx|ts-node)(?![\w-])/i;
const RUNTIME_ENTRY = /(?<![\w-])(?:index|dist|src)(?![\w-])/i;

/**
 * Whether the words that a shell makes of `line`, or of a script in it, may name a deployment, or a setting that decides which program
 * a name starts: by their letters, or by an expansion, a pattern, a quote or a brace inside a name. Where none may, a word with braces
 * asks nothing by what it is made to.
 */
function mayNameDeployment(line: string): boolean {
  const joined = joinedLines(line);
  spendShellReading(line.length * 4);
  if (regExpTest(/\$[\\'"A-Za-z_{(]/, joined)) return true;
  const texts = joined.includes("`") ? [joined, joined.replace(/`[^]?/g, ""), joined.replaceAll("`", "")] : [joined];
  return texts.some((text) => {
    const plain = text.replace(/["'\\]/g, "");
    const has = (pattern: RegExp): boolean => regExpTest(pattern, plain);
    return has(PART_OF_A_NAME) || has(BRACE_IN_A_NAME) || has(/PATH/) || has(/\$[A-Za-z_{(]/) || has(PARAMETER_IN_A_NAME)
      || (has(RUNTIME_NAME) && has(RUNTIME_ENTRY) && has(/[*?[$]/)) || hasNamePattern(plain.split(BETWEEN_WORDS)) || hasNamePattern(plain.split(BETWEEN_SCRIPTS)) || hasCommandInWord(plain);
  });
}

/** What ends a word; a script may also start behind a `=` or a `!`. */
const BETWEEN_WORDS = /[\s;|&()<>{},`]+/, BETWEEN_SCRIPTS = /[\s;|&()<>{},`=!]+/;

/** Whether one of these words is a pattern that may be one of the {@link NAMES_LOOKED_FOR}, by more than a `*` alone, or an option with one behind such a `*`. */
function hasNamePattern(words: readonly string[]): boolean {
  let anything = false; // whether the word before may be any name
  for (const each of words) {
    const word = each.toLowerCase();
    const start = word.search(/[[\]]/), end = word.lastIndexOf("]");
    const glob = start < 0 ? word : `${word[start] === "[" ? word.slice(0, start) : ""}*${end >= start ? word.slice(end + 1) : ""}`; // from the first `[`, which may stand in an earlier word, to the last `]`
    if (!/[*?]/.test(glob)) {
      if (word !== "") anything = false;
      continue;
    }
    const named = /[a-z\d]/.test(glob);
    if (named && anything && /^[-*?[]/.test(word)) return true;
    const file = glob.replace(/\/$/, "").split("/").at(-1)!;
    const version = file.indexOf("@", 1);
    const matches = NAMES_LOOKED_FOR.some((name) => mayBe(version > 0 ? file.slice(0, version) : file, name));
    if (matches && named) return true;
    anything = matches;
  }
  return false;
}

/** Whether a command in backticks stands beside a sign of a name: what it prints is a part of that word. */
function hasCommandInWord(text: string): boolean {
  return text.split("`").some((part, index, parts) => index + 1 < parts.length
    && regExpTest(index % 2 === 0 ? /[a-z?*\]}]$/i : /^[a-z?*[{.]/i, index % 2 === 0 ? part : parts[index + 1]!));
}

/** Whether a pattern of signs, `*` and `?` may be `name`. */
function mayBe(glob: string, name: string): boolean {
  let read = 1; // bit `n`: the first `n` signs of the name are read
  for (const sign of glob) {
    if (sign === "*") read = (2 << name.length) - (read & -read);
    else {
      let next = 0;
      for (let at = 0; at < name.length; at += 1) if ((read & (1 << at)) !== 0 && (sign === "?" || sign === name[at])) next |= 2 << at;
      read = next;
    }
    if (read === 0) return false;
  }
  return (read & (1 << name.length)) !== 0;
}

/**
 * The words a command receives once bash has expanded braces: `omega {deploy,}` runs `omega deploy`.
 * A word is literal only when nothing else can change it: no expansion, no unquoted glob character
 * and no brace sequence. `names`: whether the line {@link mayNameDeployment}.
 */
function commandWords(words: readonly ShellWord[], assignments: readonly ShellWord[] = [], names?: () => boolean): OmegaShellCommandWordDetails {
  const texts: string[] = [];
  const literals: (string | undefined)[] = [];
  const splits: boolean[] = [];
  const made = new Map<number, MadeNames>();
  for (const word of words) {
    if (word.parts.length > 0 && word.parts.every((part) => part.kind === "text" && (part.quoted || !/[*?[{]/.test(part.text)))) {
      const text = word.parts.map(renderPart).join("");
      texts.push(text);
      literals.push(text);
      splits.push(false);
      continue;
    }
    const atoms = atomsOf(word);
    const expanded: (readonly Atom[])[] = [];
    const exact = isWrittenOut(bracedSize(atoms), names) && expandBraces(atoms, expanded);
    if (!exact && names?.() !== false) made.set(texts.length, namesOfWord(word, atoms));
    for (const result of exact ? expanded : [atoms]) {
      // An unquoted empty alternative is no word at all: `{omega,} deploy` is `omega deploy`.
      if (result.length === 0) continue;
      texts.push(result.map((atom) => (atom.kind === "char" ? atom.char : bracedPart(atom))).join(""));
      const literal = exact && !isGlob(result) && result.every((atom) => atom.kind === "char");
      literals.push(literal ? result.map((atom) => (atom.kind === "char" ? atom.char : "")).join("") : undefined);
      splits.push(result.some(splitsWord));
    }
  }
  return { texts, literals, splits, assignments: assignments.map((word) => word.parts.map(bracedPart).join("")), ...(made.size > 0 ? { made } : {}) };
}

/** A part as {@link renderPart} shows it, but a parameter keeps its braces: `$a'eploy'` is `${a}eploy`, not `$aeploy`. */
function bracedPart(part: ShellPart): string {
  return part.kind === "param" ? `\${${part.name}}` : renderPart(part);
}

/** An unquoted expansion whose text bash splits into words; `$?`, `$#`, `$$`, `$!`, `$-` and `$((…))` are never more than one. */
function splitsWord(atom: Atom): boolean {
  if (atom.kind === "param") return !atom.quoted && !/^[?#$!-]$/.test(atom.name);
  return (atom.kind === "complex-param" || atom.kind === "command-sub") && !atom.quoted;
}

/** An unquoted `*` or `?`, or an unquoted `[` with a `]` after it: bash matches the word against files. */
function isGlob(atoms: readonly Atom[]): boolean {
  let lastClose = -1;
  for (const [index, atom] of atoms.entries()) if (atom.kind === "char" && atom.char === "]") lastClose = index;
  return atoms.some((atom, index) => atom.kind === "char" && atom.special
    && (atom.char === "*" || atom.char === "?" || (atom.char === "[" && index < lastClose)));
}

/** Words, and the characters of all of them together. Past what is written out both only say that it is more. */
interface BracedSize {
  readonly words: number;
  readonly characters: number;
}

function isWrittenOut({ words, characters }: BracedSize, names?: () => boolean): boolean {
  return words <= FEW_BRACE_WORDS || (words <= MAX_BRACE_WORDS && (characters <= MAX_BRACE_CHARACTERS || names?.() !== false));
}

function sizeOf(words: number, characters: number): BracedSize {
  return { words: Math.min(words, 1e9), characters: Math.min(characters, 1e9) };
}

/** What the braces in `atoms` make, counted in one pass. */
function bracedSize(atoms: readonly Atom[]): BracedSize {
  const text = (characters: number): BracedSize => ({ words: 1, characters });
  const either = (a: BracedSize, b: BracedSize): BracedSize => sizeOf(a.words + b.words, a.characters + b.characters);
  const inARow = (...sizes: readonly BracedSize[]): BracedSize =>
    sizes.reduce((a, b) => sizeOf(a.words * b.words, a.characters * b.words + b.characters * a.words));
  // `ended`: the alternatives before the last comma; `asText`: the same with their braces and commas, should no `}` follow.
  const open: { readonly before: BracedSize; ended?: BracedSize; asText: BracedSize }[] = [];
  let size = text(0); // of the part that is read now
  for (const atom of atoms) {
    const sign = atom.kind === "char" && atom.special ? atom.char : "";
    const group = open.at(-1);
    if (sign === "{") {
      open.push({ before: size, asText: text(1) });
      size = text(0);
    } else if (sign === "," && group !== undefined) {
      group.ended = group.ended === undefined ? size : either(group.ended, size);
      group.asText = inARow(group.asText, size, text(1));
      size = text(0);
    } else if (sign === "}" && group !== undefined) {
      open.pop();
      size = inARow(group.before, group.ended === undefined ? inARow(text(2), size) : either(group.ended, size));
    } else size = sizeOf(size.words, size.characters + size.words);
  }
  // A brace without an end is text, and so are the commas behind it.
  return open.reduceRight((behind, { before, asText }) => inARow(before, asText, behind), size);
}

/**
 * Bash brace expansion of one word into `out`, which gets at most {@link MAX_BRACE_WORDS} words ({@link isWrittenOut}); false when
 * one of them holds a sequence (`{a..z}`), also one that the expansion itself makes (`{a..{y,z}}`).
 */
function expandBraces(atoms: readonly Atom[], out: (readonly Atom[])[]): boolean {
  const { groups, plain } = braceGroups(atoms);
  if (plain && holdsSequence(atoms)) return false;
  for (const word of wordsOfGroups(atoms, groups)) {
    if (plain && holdsSequence(word)) return false;
    out.push(word);
  }
  return true;
}

/** Each word that the choices between commas make of `atoms`, the choice in the last group changing first. */
function wordsOfGroups(atoms: readonly Atom[], groups: ReadonlyMap<number, readonly number[]>): readonly (readonly Atom[])[] {
  const next: number[] = [];
  for (let index = atoms.length, group = index; index >= 0; index -= 1) next[index] = group = groups.has(index) ? index : group;
  const between = (from: number, to: number): readonly (readonly Atom[])[] => {
    let words: readonly (readonly Atom[])[] = [[]];
    for (let at = from; at < to; ) {
      const group = next[at]!, text = atoms.slice(at, Math.min(group, to));
      const bounds = group < to ? groups.get(group)! : [];
      const choices: readonly (readonly Atom[])[] = group < to ? bounds.slice(1).flatMap((end, index) => between(bounds[index]! + 1, end)) : [[]];
      words = words.flatMap((word) => choices.map((choice) => word.concat(text, choice)));
      at = group < to ? bounds.at(-1)! + 1 : to;
    }
    return words;
  };
  const words = between(0, atoms.length);
  spendShellReading(words.reduce((sum, word) => sum + word.length + 1, 0));
  return words;
}

/** The words of a command whose braces are written out may hold so many characters for each that is written, and so many more. */
const WRITTEN_OUT_PER_CHARACTER = 64, WRITTEN_OUT_MORE = 65_536;
/** So many characters are written out in one judgement of a line; no more command with braces is after that. */
const MAX_WRITTEN_OUT = 524_288;
/** How many there are so far, by the count of the judgement or of the check made on its own. */
const writtenOutSoFar = new WeakMap<ShellSearch, number>();
/** Lists of braces in each other, up to this many, are written out. */
const MAX_BRACE_LEVELS = 32;
/** A sequence of more values than this (`{1..500}`) stays as it is written: it makes numbers, no name. */
const MAX_SEQUENCE_VALUES = 64;

/** The words that Bash makes of one word with braces, and their characters. No `words`: there are too many. */
interface WrittenOut {
  readonly words?: readonly ShellWord[];
  readonly characters: number;
}
/** What {@link writtenOut} made of a word: each reading of a line meets the same words. */
const writtenOutWords = new WeakMap<ShellWord, WrittenOut | "as written">();

/**
 * The words of a command as Bash makes them of its braces: of `{git,push}` two, of `x.{js,ts}` two. Undefined for a command without
 * such braces, and where the quotes of the words are gone; "too many" when they are too long to read.
 */
export function withBracesWrittenOut(words: readonly ShellWord[]): readonly ShellWord[] | "too many" | undefined {
  if (hasNoQuotes() || !words.some(mayMakeWords)) return undefined;
  const made = words.map((word) => (mayMakeWords(word) ? writtenOut(word) : "as written"));
  if (made.every((each) => each === "as written")) return undefined;
  const written = words.reduce((sum, word) => sum + renderWord(word).length + 1, 0);
  const characters = made.reduce((sum, each) => sum + (each === "as written" ? 0 : each.characters), 0);
  if (characters > WRITTEN_OUT_MORE + WRITTEN_OUT_PER_CHARACTER * written) return "too many";
  const out: ShellWord[] = [];
  for (const [index, each] of made.entries()) {
    if (each === "as written") out.push(words[index]!);
    else if (each.words === undefined) return "too many";
    else for (const word of each.words) out.push(word);
  }
  return out;
}

function writtenOut(word: ShellWord): WrittenOut | "as written" {
  let made = writtenOutWords.get(word);
  if (made === undefined) writtenOutWords.set(word, (made = writeOut(atomsOf(word))));
  return made;
}

function writeOut(atoms: readonly Atom[]): WrittenOut | "as written" {
  const search = searchNow() ?? { signs: 0 }, before = writtenOutSoFar.get(search) ?? 0;
  const most = Math.min(WRITTEN_OUT_MORE + WRITTEN_OUT_PER_CHARACTER * atoms.length, MAX_WRITTEN_OUT - before);
  // Where the values of its sequences make too many words, these stay as they are written: they are numbers or single letters.
  for (const values of [MAX_SEQUENCE_VALUES, 1]) {
    const { list, isMade } = sequencesWrittenOut(atoms, values);
    const { groups, levels } = braceGroups(list);
    if (groups.size === 0 && !isMade) return "as written";
    const size = bracedSize(list), characters = size.words + size.characters;
    if (levels > MAX_BRACE_LEVELS || characters > most) continue;
    writtenOutSoFar.set(search, before + characters);
    activeBudget?.allowMore(characters);
    const words: ShellWord[] = [];
    for (const each of wordsOfGroups(list, groups)) if (each.length > 0) words.push(wordOf(each)); // an empty one is no word
    return { words, characters };
  }
  return { characters: 0 };
}

/** Whether a word has a brace that is no text. */
function mayMakeWords(word: ShellWord): boolean {
  return word.parts.some((part) => part.kind === "text" && !part.quoted && part.text.includes("{"));
}

/** `events` with the braces of each command written out ({@link withBracesWrittenOut}). */
export function eventsWrittenOut(events: readonly ShellEvent[]): ShellEvent[] {
  return events.map((event) => {
    const made = event.kind === "command" ? withBracesWrittenOut(event.words) : undefined;
    return made === undefined || made === "too many" ? event : { ...event, words: made } as ShellEvent;
  });
}

/** The first command of `text` with its braces written out, as a line; undefined when it has none. */
export function firstCommandWrittenOut(text: string): string | undefined {
  if (!text.includes("{")) return undefined;
  const command = parseShellEvents(scriptTokens(text) ?? []).find((event) => event.kind === "command");
  const made = command?.kind === "command" ? withBracesWrittenOut(command.words) : undefined;
  return made === undefined || made === "too many" ? undefined : made.map(renderWord).join(" ");
}

/** The atoms of a word that was read before: each reading of a line meets the same words. */
const atomsOfWords = new WeakMap<ShellWord, readonly Atom[]>();
function atomsOf(word: ShellWord): readonly Atom[] {
  let atoms = atomsOfWords.get(word);
  if (atoms === undefined) atomsOfWords.set(word, (atoms = word.parts.flatMap((part): Atom[] => part.kind !== "text" ? [part]
    : part.text === "" ? [{ kind: "char", char: "", special: false }]
    : [...part.text].map((char) => ({ kind: "char", char, special: !part.quoted })))));
  return atoms;
}

/** The word that is made of `atoms`. */
function wordOf(atoms: readonly Atom[]): ShellWord {
  const parts: ShellPart[] = [];
  let text = "";
  for (const [index, atom] of atoms.entries()) {
    if (atom.kind !== "char") {
      parts.push(atom);
      continue;
    }
    text += atom.char;
    const next = atoms[index + 1];
    if (next?.kind === "char" && next.special === atom.special) continue;
    parts.push({ kind: "text", text, quoted: !atom.special });
    text = "";
  }
  return { kind: "word", parts };
}

/** `atoms` with the values of a sequence as a list, `{a..c}` as `{a,b,c}`, and the braces of one with more than `most` values as text. `isMade`: whether one had a single value. */
function sequencesWrittenOut(atoms: readonly Atom[], most: number): { readonly list: readonly Atom[]; readonly isMade: boolean } {
  const list: Atom[] = [];
  let isMade = false;
  let open = -1; // the place in `list` of the last `{` that no other brace has followed
  for (const atom of atoms) {
    const sign = atom.kind === "char" && atom.special ? atom.char : "";
    if (sign === "}" && open >= 0) {
      const inner = list.slice(open + 1);
      const text = inner.every((each) => each.kind === "char" && each.special) ? inner.map((each) => (each.kind === "char" ? each.char : "")).join("") : "";
      if (regExpTest(BRACE_SEQUENCE, text)) {
        const values = sequenceValues(text, most);
        list.length = open;
        isMade ||= values?.length === 1;
        const char = (each: string, special: boolean): Atom => ({ kind: "char", char: each, special });
        if (values === undefined) list.push(char("{", false), ...inner, char("}", false));
        else if (values.length === 1) list.push(...[...values[0]!].map((each) => char(each, false)));
        else list.push(char("{", true), ...values.flatMap((value, index) => [...(index > 0 ? [char(",", true)] : []), ...[...value].map((each) => char(each, false))]), char("}", true));
        open = -1;
        continue;
      }
    }
    if (sign === "{") open = list.length;
    else if (sign === "}") open = -1;
    list.push(atom);
  }
  return { list, isMade };
}

/** The values of a sequence such as `a..e`, `10..1` or `01..09..2`; undefined for more than `most`. */
function sequenceValues(text: string, most: number): readonly string[] | undefined {
  const [first = "", last = "", by = "1"] = text.split("..");
  const isLetter = regExpTest(/^[A-Za-z]$/, first);
  const from = isLetter ? first.charCodeAt(0) : Number(first), to = isLetter ? last.charCodeAt(0) : Number(last);
  const step = Math.abs(Number(by)) || 1;
  const count = Math.floor(Math.abs(to - from) / step) + 1;
  if (!(count <= most)) return undefined;
  const width = [first, last].some((value) => regExpTest(/^-?0\d/, value)) ? Math.max(first.length, last.length) : 0;
  return Array.from({ length: count }, (_, index) => {
    const value = from + (to < from ? -step : step) * index;
    if (isLetter) return String.fromCharCode(value);
    return value < 0 ? `-${String(-value).padStart(width - 1, "0")}` : String(value).padStart(width, "0");
  });
}

/** From the place of each `{` of a word with commas of its own: that place, its commas and its `}`. `plain`: whether another `{` has an end too, and is text or a sequence. `levels`: how many such words stand in each other. */
function braceGroups(atoms: readonly Atom[]): { readonly groups: ReadonlyMap<number, readonly number[]>; readonly plain: boolean; readonly levels: number } {
  spendShellReading(atoms.length);
  const groups = new Map<number, readonly number[]>();
  const open: number[][] = [];
  let plain = false;
  const within = [0]; // for each `{` that is open, and for the word: how many groups stand in each other there
  for (const [index, atom] of atoms.entries()) {
    if (atom.kind !== "char" || !atom.special) continue;
    if (atom.char === "{") {
      open.push([index]);
      within.push(0);
    } else if (atom.char === ",") open.at(-1)?.push(index);
    else if (atom.char === "}") {
      const bounds = open.pop();
      if (bounds === undefined) continue;
      const levels = within.pop()! + (bounds.length === 1 ? 0 : 1);
      within.push(Math.max(within.pop()!, levels));
      if (bounds.length === 1) plain = true;
      else groups.set(bounds[0]!, [...bounds, index]);
    }
  }
  return { groups, plain, levels: within.reduce((most, each) => Math.max(most, each), 0) };
}

/** Whether a word has a brace sequence in it. No sequence holds a brace, so only the pairs without one inside are looked at. */
function holdsSequence(word: readonly Atom[]): boolean {
  let from = -1; // behind the last `{` that no `}` has ended
  for (const [index, atom] of word.entries()) {
    if (atom.kind !== "char" || !atom.special || (atom.char !== "{" && atom.char !== "}")) continue;
    if (atom.char === "}" && from >= 0) {
      const inner = word.slice(from, index);
      if (inner.every((each) => each.kind === "char" && each.special) && BRACE_SEQUENCE.test(inner.map((each) => (each.kind === "char" ? each.char : "")).join(""))) return true;
    }
    from = atom.char === "{" ? index + 1 : -1;
  }
  return false;
}

/** The word's text when it is made only of literal text (quoted or not), else undefined. */
function literalText(word: ShellWord): string | undefined {
  let text = "";
  for (const part of word.parts) {
    if (part.kind !== "text") return undefined;
    text += part.text;
  }
  return text;
}

/**
 * Whether the shell passes the word on as written: literal text with no unquoted glob or brace, and no
 * NUL, which ends a C string, so the program would see less than this text.
 */
function isExactWord(word: ShellWord): boolean {
  return word.parts.every((part) => part.kind === "text" && !part.text.includes("\0") && (part.quoted || !/[*?[{]/.test(part.text)));
}

function baseName(program: string | undefined): string | undefined {
  if (program === undefined) return undefined;
  const slash = program.lastIndexOf("/");
  return slash >= 0 ? program.slice(slash + 1) : program;
}

/** The name of a program in the one spelling the rules know: `BASH` and `bash.exe` are `bash` where the system starts that. */
function plainName(program: string | undefined): string | undefined {
  return program === undefined ? undefined : baseName(withPlainProgramNames(program));
}

function joinWords(command: OmegaShellCommandWords): string {
  return command.words.join(" ");
}

function unique(values: readonly string[]): string[] {
  return [...new Set(values.filter((value) => value.trim() !== ""))];
}

/**
 * The reading one judgement of a line may do. Each reader of the line is linear in the text it reads, but a line can
 * hand the rules far more text than it holds (`env env … true` gives a command per wrapper, each nearly the whole line),
 * so every text a judgement lexes or matches is charged, in characters, to ONE allowance the judgement opens; past it
 * {@link ShellReadingTooLarge} ends the reading and the judgement asks (fail closed). Internal.
 */
export class ShellReadBudget {
  /**
   * Characters a judgement may read: a floor for short lines, then this many per character of the line (a plain line
   * reads about a dozen times its length), and never more than the ceiling, so no line holds the event loop for long.
   */
  static readonly PER_CHARACTER = 32;
  static readonly FLOOR = 1_048_576;
  static readonly CEILING = 8_388_608;
  private spentCharacters = 0;
  /** What the lexer has searched in this judgement. */
  readonly search: ShellSearch = { signs: 0 };
  private readonly answers = new Map<string, Map<string, unknown>>();
  private forPowerShell: ShellReadBudget | undefined;
  /** The first number is for the line as it is written; with the words that its braces make it may be twice that. */
  limit: number;
  private readonly most: number;

  /** `characters`: the length of what the judgement was given to read (the line, and its standard input). */
  constructor(private readonly characters: number) {
    this.limit = Math.min(ShellReadBudget.CEILING, ShellReadBudget.FLOOR + ShellReadBudget.PER_CHARACTER * characters);
    this.most = Math.min(ShellReadBudget.CEILING, 2 * this.limit);
  }

  /** The line holds `characters` more than it shows: the words that its braces make. */
  allowMore(characters: number): void {
    this.limit = Math.min(this.most, this.limit + 8 * characters);
  }

  get spent(): number {
    return this.spentCharacters;
  }

  /** One more allowance of this size, for reading the line as one for PowerShell: a text with backticks may be as long as one without. */
  get aside(): ShellReadBudget {
    return (this.forPowerShell ??= new ShellReadBudget(this.characters));
  }

  spend(characters: number): void {
    this.spentCharacters += characters;
    if (this.spentCharacters > this.limit) throw new ShellReadingTooLarge();
  }

  /** What `read` gave for this `question` about this `text`, asked once within the budget. */
  once<T>(question: string, text: string, read: () => T): T {
    let known = this.answers.get(question);
    if (known === undefined) this.answers.set(question, (known = new Map()));
    if (known.has(text)) return known.get(text) as T;
    const answer = read(); // a reading that the budget ends gives none
    known.set(text, answer);
    return answer;
  }

  /** Spend the rest: what this judgement reads next is past the budget (a reader upstream already gave up). */
  exhaust(): void {
    this.spentCharacters = Math.max(this.spentCharacters, this.limit + 1);
  }
}

/** The risk factor of a line a judgement stopped reading at its {@link ShellReadBudget}: it is asked about. Internal. */
export const TOO_LARGE_TO_GRADE = "too_large_to_grade";

/** Thrown when a judgement's {@link ShellReadBudget} runs out. Internal. */
export class ShellReadingTooLarge extends Error {
  /** `manyWords`: because the shell makes too many words of one word of the line. */
  constructor(readonly manyWords = false) {
    super("the command is too large or too deeply chained to read within its budget");
    this.name = "ShellReadingTooLarge";
  }
}

/** The budget of the judgement running now: readers are synchronous, so one judgement runs at a time. */
let activeBudget: ShellReadBudget | undefined;

/**
 * Run one judgement within `budget`, or within the budget of the judgement that encloses it (a judgement made while
 * grading a line spends from that line's allowance). Internal.
 */
export function withinShellReadBudget<T>(budget: ShellReadBudget, judge: () => T): T {
  if (activeBudget !== undefined) return judge();
  activeBudget = budget;
  try {
    return judge();
  } finally {
    activeBudget = undefined;
  }
}

/**
 * {@link withinShellReadBudget} for a check that can also be made on its own: outside any judgement, a line past
 * `budget` gives `tooLarge()`; inside one the error goes on to the judgement, which asks about the whole line. Internal.
 */
export function withinOwnShellReadBudget<T>(budget: ShellReadBudget, check: () => T, tooLarge: () => T): T {
  if (activeBudget !== undefined) return check();
  try {
    return withinShellReadBudget(budget, check);
  } catch (error) {
    if (!(error instanceof ShellReadingTooLarge)) throw error;
    return tooLarge();
  }
}

/** Charge `characters` of reading to the judgement running now; nothing outside one. Internal. */
export function spendShellReading(characters: number): void {
  activeBudget?.spend(characters);
}
/**
 * `read()`, or what it gave before in the judgement running now: a line is rated, matched against rules and rated again for each
 * program, and its texts are the same each time. `read` may depend on `question` and `text` alone, and nobody may change its
 * answer. Outside a judgement it is always read. Internal.
 */
export function readOnce<T>(question: string, text: string, read: () => T): T {
  const way = hasNoQuotes() && text.includes("{") ? `of a part: ${question}` : question;
  return activeBudget === undefined ? read() : activeBudget.once(namesAsWritten ? `as written: ${way}` : way, text, read);
}

/** The count of a check that is made on its own ({@link withOneSearch}). */
let ownSearch: ShellSearch | undefined;
const searchNow = (): ShellSearch | undefined => activeBudget?.search ?? ownSearch;

/**
 * `check()`, for one that is also made on its own, outside any judgement: there, all that it reads of a line shares one count, too. When
 * that is spent, part of the line may not have been read, and `notRead` makes the answer out of the one that was found. Internal.
 */
export function withOneSearch<T>(check: () => T, notRead: (found: T) => T): T {
  if (activeBudget !== undefined || ownSearch !== undefined) return check();
  const search: ShellSearch = { signs: 0 };
  ownSearch = search;
  try {
    const found = check();
    return isSpent(search) || isSpent(searchOfScripts(search)) ? notRead(found) : found;
  } finally {
    ownSearch = undefined;
  }
}

/**
 * The tokens of a line, or of a script in it (`bash -c SCRIPT`), for a check that reads the scripts of a line one by one beside the
 * main reading. In one judgement all these scripts share one count of what the lexer searches; past it this gives undefined, and the
 * check answers as for what it cannot read. Internal.
 */
export function scriptTokens(line: string): readonly ShellToken[] | undefined {
  return readOnce("the tokens of a script", line, () => {
    const search = searchOfScripts(searchNow() ?? { signs: 0 });
    const { tokens } = lexShellLine(line, false, false, undefined, search);
    return isSpent(search) ? undefined : tokens;
  });
}
import { regExpTest } from "./own-fields.js";

/** {@link withinShellReadBudget} for a second reading inside a judgement: what it spends is not missing there. Internal. */
export function withinSecondShellReadBudget<T>(budget: ShellReadBudget, judge: () => T): T {
  const first = activeBudget;
  activeBudget = undefined;
  try {
    return withinShellReadBudget(budget, judge);
  } finally {
    activeBudget = first;
  }
}

let scriptsAreRead = false;

/** For one program (`isProgram`) of a line that a walk went through: the walk has read the scripts in it, and their programs are graded on their own. Internal. */
export function withScriptsRead<T>(isProgram: boolean, grade: () => T): T {
  const before = scriptsAreRead;
  scriptsAreRead = isProgram;
  try {
    return grade();
  } finally {
    scriptsAreRead = before;
  }
}
/** One simple command's words, and where in them it and each command its wrappers start begins: `env nice ls` is 0, 1, 2. Internal. */
export interface ShellCommandChain {
  readonly words: readonly string[];
  readonly starts: number[];
}
/**
 * The texts of {@link OmegaShellCommandSegments.all}, each chain of wrappers held once instead of one text per wrapper,
 * for a reader that can weigh a chain in one pass. It spends what {@link splitOmegaShellCommandSegments} spends. Internal.
 */
export function shellCommandChains(line: string): readonly ShellCommandChain[] {
  const into: Into = { leaves: [], chains: [] };
  collect(tokensOf(line, into), 0, into);
  return into.chains!;
}

/** What {@link readFilledScripts} finds. Internal. */
export interface FilledScripts {
  readonly scripts: readonly string[];
  /** Each script as a whole, and its commands as {@link OmegaShellCommandSegments.all} shows them. */
  readonly commands: readonly string[];
  /** A script, or the line around it, was not read with certainty, so a command of it may be missing. */
  readonly unread: boolean;
}

/**
 * The scripts that the line gives to `eval` or `trap`, or to a shell (`bash -c "make $TARGET"`) in a word with expansions. The shell of the line takes the
 * quotes away and fills the expansions in before the script is read. So the text without those quotes is read here, with each expansion
 * in it as an expansion: as if it stood on the line itself. Internal: only the deny and require-approval rules read it.
 */
export function readFilledScripts(line: string): FilledScripts {
  return readScriptsGivenTo(line, () => true, true);
}

/** The same of the scripts for `eval` alone, for the rating of a line without a rule: `scripts` as a whole, and `commands` that they run. Internal. */
export function scriptsForEval(line: string): FilledScripts {
  if (!joinedLines(line).split(/\s/).some(mayBeEval)) return { scripts: [], commands: [], unread: false };
  return readScriptsGivenTo(line, (program) => program === "eval", false);
}

/** Whether `eval` may be made of this word: its letters stand there in this order. */
function mayBeEval(word: string): boolean {
  let at = -1;
  return [..."eval"].every((letter) => (at = word.indexOf(letter, at + 1)) >= 0);
}

/**
 * `whole`: every script also counts as one command. Otherwise only one that stands where the line itself is rated as a whole, or that was not
 * read with certainty: a script in `bash -c` is rated by its commands.
 */
function readScriptsGivenTo(line: string, isRead: (program: string) => boolean, whole: boolean): FilledScripts {
  if (scriptsAreRead) return { scripts: [], commands: [], unread: false };
  const filled = new Map<string, string>();
  const all: OmegaShellCommandWords[] = [];
  const around: OmegaShellCommandWords[] = [];
  const direct = new Set<string>();
  const isCertain = (text: string, commands: OmegaShellCommandWords[], isScript: boolean): boolean => {
    const reading: ShellLineReading = { redirects: [], tooDeep: false, commands: [] };
    const found = { early: false, anomalies: false };
    const into: Into = { leaves: [], all: commands, ruled: commands, reading, filled, fills: isRead, found, ...(!isScript || direct.has(text) ? { direct } : {}) };
    collect(tokensOf(text, into), 0, into);
    // The word that ends a here-document of a script is filled in as well, so where that ends is not known.
    return !found.anomalies && !reading.tooDeep && reading.notCertain !== true && (!isScript || !reading.redirects.some(({ op, target }) => /^<<-?$/.test(op) && /[$`]/.test(target)));
  };
  let unread = !isCertain(line, around, false) && filled.size > 0;
  for (const [script, shown] of filled) { // a Map also visits what is added while it is walked: a script in a script
    const before = all.length, certain = isCertain(script, all, true);
    if (whole || !certain || direct.has(script)) all.splice(before, 0, { words: [shown], exact: [false] });
    if (!certain) unread = true;
  }
  return { scripts: [...filled.keys()], commands: unique((filled.size > 0 ? [...around, ...all] : []).map(joinWords)), unread };
}

/** Add the script of the shell at `shell`, if its words give it one. */
function addFilledScript(words: readonly ShellWord[], shell: number, filled: Map<string, string>): void {
  const texts = words.map(scriptText);
  const { command, inlineCommand } = scanShellInvocation(texts, shell + 1);
  if (inlineCommand !== undefined) filled.set(inlineCommand, inlineCommand);
  else if (command !== undefined) addScript([words[command]!], filled);
}

/** A file that is the input of the program that opens it. */
const INPUT_AS_FILE = /^\/(?:dev\/(?:stdin|fd\/\d+)|proc\/(?:self|thread-self|\d+)\/fd\/\d+)$/;

/** Whether a command, itself or behind wrappers, runs its input as a script: `bash`, `env sh -s a`, `. /dev/stdin`. */
function runsItsInput(words: readonly ShellWord[]): boolean {
  const texts = words.map(scriptText);
  const isInput = (text: string | undefined): boolean => text !== undefined && regExpTest(INPUT_AS_FILE, text);
  for (let start = 0; ; ) {
    const program = plainName(texts[start]);
    if (program === undefined) return false;
    if (isShellProgram(program)) {
      const { stdin, script, uncertain } = scanShellInvocation(texts, start + 1);
      return stdin || uncertain || (script !== undefined && isInput(texts[script]));
    }
    if (program === "source" || program === ".") return texts.slice(start + 1).some(isInput);
    const wrapper = COMMAND_WRAPPERS[program];
    if (wrapper === undefined) return false;
    const next = scanWrapper(wrapper, texts, start + 1).program;
    if (next <= start) return false;
    start = next;
  }
}

/** Add what the line itself gives to a shell as its input, behind `<<<` or in a here-document. */
function addInputAsScript(words: readonly ShellWord[], redirects: readonly ShellRedirect[], { filled, fills }: Into): void {
  if (filled === undefined || fills?.("<<") === false || !redirects.some(({ op }) => op.startsWith("<<")) || !runsItsInput(words)) return;
  for (const { op, target, heredoc } of redirects) {
    if (op === "<<<" && target !== undefined) addScript([target], filled);
    if (heredoc !== undefined) addScript([{ kind: "word", parts: heredoc }], filled);
  }
}

/** Add the script that `words` are together, with a blank between them as `eval` puts it. */
function addScript(words: readonly ShellWord[], filled: Map<string, string>, direct?: Set<string>): void {
  if (words.length === 0) return;
  const script = words.map(scriptText).join(" ");
  filled.set(script, words.map(renderWord).join(" "));
  direct?.add(script);
}

/**
 * A word as the text of a script: without its quotes, and with each expansion written so that nothing of it is read as part of the script
 * around it. One that holds a quote or a bracket is written as an empty `$()`; the commands in it are read where the word stands.
 */
function scriptText(word: ShellWord): string {
  return word.parts.map((part) => {
    if (part.kind === "text") return part.text;
    if (part.kind === "param") return `\${${part.name}}`;
    const inside = part.kind === "complex-param" ? part.text : part.kind === "arith" ? part.body : undefined;
    return inside === undefined || /["'\\`$(){}]/.test(inside) ? "$()" : renderPart(part);
  }).join("");
}

/** The names a deployment is started by, and those of the programs that may stand in front of one. */
const LAUNCHER_FILES = ["omega", "omega.js", "omega.mjs", "omega.cjs", "index.js", "index.mjs", "index.cjs", "index.ts", "index.mts", "index.cts"];
const MADE_NAMES = {
  launcher: LAUNCHER_FILES,
  entry: ["index", "dist", "src"],
  deploy: ["deploy"],
  runtime: ["node", "nodejs", "bun", "deno", "tsx", "ts-node"],
  runner: ["xargs", "parallel"]
} as const;
type MadeName = keyof typeof MADE_NAMES;

/** What the words that the braces of a word make may be. */
export interface MadeNames {
  /** The names among them: `true` as written, `false` where an expansion or a pattern would have to give a part of the name. */
  readonly names: ReadonlyMap<MadeName, boolean>;
  /** Texts among them that may be a script with such a name in it. */
  readonly scripts: readonly string[];
}

/** How far a word has come in each name: bit `n` of a number says that its first `n` signs are read. `open`: the same from inside a `[`. */
interface NamesRead {
  readonly sure: readonly number[];
  readonly perhaps: readonly number[];
  readonly open: readonly number[];
}

const NAME_LIST = Object.entries(MADE_NAMES).flatMap(([kind, names]) => names.map((name) => ({ kind: kind as MadeName, name, end: 1 << name.length })));
const NOTHING_READ = NAME_LIST.map(() => 0);
const NAME_START = NAME_LIST.map(() => 1);
const NAMED_FOLDER = NAME_LIST.map(({ kind }) => (kind === "deploy" ? 0 : 1));

/** What {@link namesMadeOf} read of a word: each reading of a line meets the same words. */
const namesOfWords = new WeakMap<ShellWord, MadeNames>();
function namesOfWord(word: ShellWord, atoms: readonly Atom[]): MadeNames {
  let names = namesOfWords.get(word);
  if (names === undefined) namesOfWords.set(word, (names = namesMadeOf(atoms)));
  return names;
}

/** The {@link MadeNames} of one word, read in one pass: after a group of braces a name goes on from any of its alternatives. */
function namesMadeOf(atoms: readonly Atom[]): MadeNames {
  const { groups } = braceGroups(atoms);
  spendShellReading(atoms.length * 8);
  const places = new Map<number, "{" | "," | "}">();
  for (const bounds of groups.values()) for (const [index, place] of bounds.entries()) places.set(place, index === 0 ? "{" : index === bounds.length - 1 ? "}" : ",");
  const either = (a: readonly number[], b: readonly number[]): readonly number[] => a.map((bits, index) => bits | b[index]!);
  const both = (a: NamesRead, b: NamesRead): NamesRead => ({ sure: either(a.sure, b.sure), perhaps: either(a.perhaps, b.perhaps), open: either(a.open, b.open) });
  const none: NamesRead = { sure: NOTHING_READ, perhaps: NOTHING_READ, open: NOTHING_READ };
  // `omega@latest` is `omega`: what follows the `@` changes nothing.
  const sign = (bits: readonly number[], char: string): readonly number[] => bits.map((read, index) => {
    if (read === 0) return 0;
    const { name, end } = NAME_LIST[index]!;
    if (char === "@" && name === "omega" && (read & end) !== 0) return VERSIONED;
    let next = read & VERSIONED;
    for (let at = 0; at < name.length; at += 1) if ((read & (1 << at)) !== 0 && (char === "?" || name[at] === char)) next |= 1 << (at + 1);
    return next;
  });
  /** A name starts again behind a `/`, or it ends with one. */
  const folder = (bits: readonly number[]): readonly number[] => bits.map((read, index) => NAMED_FOLDER[index]! | ((read & (NAME_LIST[index]!.end | WITH_SLASH)) !== 0 && NAMED_FOLDER[index] === 1 ? WITH_SLASH : 0));
  const anyText = (bits: readonly number[]): readonly number[] => bits.map((read, index) => {
    const signs = read & ~(VERSIONED | WITH_SLASH);
    return signs === 0 ? read & VERSIONED : (read & VERSIONED) | ((NAME_LIST[index]!.end << 1) - (signs & -signs)); // from the fewest signs read to all of them
  });
  const after = (read: NamesRead, atom: Atom): NamesRead => {
    if (atom.kind !== "char") return { ...none, perhaps: anyText(read.perhaps), open: read.open };
    const char = atom.char.toLowerCase();
    if (char === "") return read; // quotes with nothing in them
    if (char === "/") return { sure: folder(read.sure), perhaps: folder(read.perhaps), open: NOTHING_READ };
    if (atom.special && char === "*") return { ...none, perhaps: anyText(read.perhaps), open: read.open };
    if (atom.special && char === "?") return { ...none, perhaps: sign(read.perhaps, "?"), open: read.open };
    if (atom.special && char === "[") return { ...read, sure: sign(read.sure, char), perhaps: NOTHING_READ, open: either(read.open, anyText(read.perhaps)) };
    if (atom.special && char === "]") return { ...read, sure: sign(read.sure, char), perhaps: read.open };
    return { sure: sign(read.sure, char), perhaps: sign(read.perhaps, char), open: read.open };
  };
  let read: NamesRead = { sure: NAME_START, perhaps: NAME_START, open: NOTHING_READ };
  const before: { readonly start: NamesRead; ended: NamesRead }[] = [];
  const scripts: string[] = [];
  let text = "";
  const endText = (): void => {
    if (/\s/.test(text.trim()) && regExpTest(PART_OF_A_NAME, text.replace(/["'\\]/g, ""))) scripts.push(text);
    text = "";
  };
  for (let index = 0; index < atoms.length; index += 1) {
    const atom = atoms[index]!;
    const place = places.get(index);
    const group = before.at(-1);
    if (place !== undefined) endText();
    if (place === "{") before.push({ start: read, ended: none });
    else if (place === "," && group !== undefined) {
      group.ended = both(group.ended, read);
      read = group.start;
    } else if (place === "}" && group !== undefined) {
      read = both(group.ended, read);
      before.pop();
    } else {
      const letters = place === undefined && atom.kind === "char" && atom.special && atom.char === "{" ? sequenceAt(atoms, index) : undefined;
      if (letters !== undefined) {
        read = letters.signs.map((char) => after(read, { kind: "char", char, special: false })).reduce(both, none);
        index = letters.end;
      } else read = after(read, atom);
      text += atom.kind === "char" ? atom.char : bracedPart(atom);
    }
  }
  endText();
  const names = new Map<MadeName, boolean>();
  for (const [index, { kind, end }] of NAME_LIST.entries()) {
    if ((read.sure[index]! & (end | VERSIONED | WITH_SLASH)) !== 0) names.set(kind, true);
    else if (((read.perhaps[index]! | read.open[index]!) & (end | VERSIONED | WITH_SLASH)) !== 0 && !names.has(kind)) names.set(kind, false);
  }
  return { names, scripts };
}

/** Beside the bits of a name: it is read to its end, and a version follows, or only a `/`. */
const VERSIONED = 1 << 20, WITH_SLASH = 1 << 21;

/** The signs a sequence of letters makes (`{a..e}`) that starts at `index`, and where it ends. Of one of numbers one sign stands for all: no name has a number. */
function sequenceAt(atoms: readonly Atom[], index: number): { readonly signs: readonly string[]; readonly end: number } | undefined {
  const text = atoms.slice(index, index + 48).map((atom) => (atom.kind === "char" && atom.special ? atom.char : "\n")).join("");
  const inside = /^\{([^{},\n]*)\}/.exec(text)?.[1];
  if (inside === undefined || !BRACE_SEQUENCE.test(inside)) return undefined;
  const end = index + inside.length + 1;
  const letters = /^([A-Za-z])\.\.([A-Za-z])/.exec(inside);
  if (letters === null) return { signs: ["0"], end };
  const [from, to] = [letters[1]!.charCodeAt(0), letters[2]!.charCodeAt(0)].sort((a, b) => a - b) as [number, number];
  return { signs: Array.from({ length: to - from + 1 }, (_, step) => String.fromCharCode(from + step)), end };
}
