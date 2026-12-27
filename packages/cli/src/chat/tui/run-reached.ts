/**
 * What a run has done, for the rows above the input: the newest steps one by one, with what Omega said before them, and all older ones as
 * one row with their names. A row is made once, when its step ends, from the step itself; nothing here is guessed.
 */
import path from "node:path";
import type { Word } from "./components/surface/Words.js";
import { Names, type DoneStep, type Run, type RunningStep } from "./run-state.js";
import { nameAsTyped, stepName, stepPhrase } from "./step-names.js";
import {
  cells,
  count,
  fit,
  isOwnStep,
  isTeamStep,
  oneLine,
  plural,
  runsAgents,
  type StepKind,
} from "./step-words.js";
import { runningName } from "./command-words.js";
import { whyFailed } from "./run-tested.js";
import { readTestOutput, type TestOutput } from "./test-counts.js";

/** A step that has ended, or a sentence of Omega. */
export interface Done {
  readonly kind: StepKind | "said" | "thought";
  /** Its place in the chat: the step that the live row still names is left out here. */
  readonly seq: number;
  /** The coloured word in front, `Read`. */
  readonly word: string;
  /** What it is about, in plain words. */
  readonly name: string;
  /** `name` is a file. */
  readonly isFile: boolean;
  readonly result: readonly Word[];
  readonly state: "ok" | "failed" | "unclear" | "notRun" | "cut";
  readonly ms?: number | undefined;
  /** Lines that were read, to add them up. */
  readonly lines?: number | undefined;
  readonly call?: string | undefined;
  /** How often the same command ran until now, when it failed before. */
  readonly tries: number;
  /** Of a failed command the lines that say why. */
  readonly tail: readonly string[];
  /** Of a failed command the reason in a few words. */
  readonly why?: string | undefined;
}

/** The steps that have no row of their own any more. */
export class Earlier {
  steps = 0;
  private readonly read = new Names();
  private readonly changed = new Names();
  private searched = 0;
  private looked = 0;
  private ran = 0;
  private ranLast: string | undefined;
  private other = 0;
  private notRun = 0;
  /** Commands that failed and did not work later, by their call. */
  private readonly failed = new Map<string, string>();
  private tests: string | undefined;

  add(done: Done): void {
    if (done.kind === "said" || done.kind === "thought") return;
    this.steps += done.tries;
    if (done.state === "notRun") {
      this.notRun += 1;
      return;
    }
    switch (done.kind) {
      case "read":
        if (done.state === "ok") this.read.add(done.name);
        break;
      case "change":
      case "delete":
      case "move":
      case "copy":
        if (done.state === "ok") this.changed.add(done.name);
        break;
      case "search":
        this.searched += 1;
        break;
      case "list":
      case "open":
        this.looked += 1;
        break;
      case "run":
        this.ran += done.tries;
        this.ranLast = done.name;
        this.tests = done.state === "ok" ? (testWords(done) ?? this.tests) : this.tests;
        break;
      default:
        this.other += 1;
    }
    if (done.kind !== "run") return;
    const call = done.call ?? done.name;
    if (done.state === "ok") this.failed.delete(call);
    if (done.state !== "failed") return;
    this.failed.set(call, done.name);
    if (this.failed.size > FAILED_KEPT) this.failed.delete(this.failed.keys().next().value!);
  }

  /** `6 earlier steps: read checkout.js and mail.js, searched, changed 2 files, npm run types failed, 1 not run`: what has no room goes. */
  words(room: number): readonly Word[] {
    const lead = plural(this.steps, "earlier step");
    let parts: { readonly worth: number; readonly words: readonly Word[] }[] = [];
    /** `worth`: what stands longest when the room gets less. What was looked at goes first, what failed last. */
    const say = (worth: number, ...words: Word[]): void => void parts.push({ worth, words });
    if (this.read.size > 0) say(2, { text: `read ${named(this.read)}` });
    if (this.searched > 0) say(1, { text: "searched" });
    if (this.looked > 0) say(0, { text: "looked around" });
    if (this.changed.size > 0) say(5, { text: `changed ${named(this.changed)}` });
    if (this.tests !== undefined) say(6, { text: this.tests, tone: "good" });
    const ranMore = this.ran - (this.tests === undefined ? 0 : 1) - this.failed.size;
    if (ranMore > 0)
      say(3, {
        text: ranMore === 1 && this.ran === 1 ? `ran ${fit(this.ranLast!, 30)}` : `ran ${plural(ranMore, "command")}`,
      });
    const lastFailed = [...this.failed.values()].at(-1);
    if (lastFailed !== undefined)
      say(
        7,
        { text: this.failed.size === 1 ? `${fit(lastFailed, 30)} ` : `${count(this.failed.size)} commands ` },
        { text: "failed", tone: "bad" },
      );
    if (this.notRun > 0) say(4, { text: `${count(this.notRun)} not run` });
    const wide = (): number =>
      cells(lead) + parts.reduce((sum, { words }) => sum + 2 + words.reduce((n, { text }) => n + cells(text), 0), 0);
    while (parts.length > 0 && wide() > room) {
      const least = Math.min(...parts.map(({ worth }) => worth));
      parts = parts.filter(({ worth }) => worth !== least);
    }
    return [
      { text: lead },
      ...parts.flatMap(({ words }, index) => [{ text: index === 0 ? ": " : ", " }, ...words]),
    ];
  }
}

/** Commands that failed and are remembered by name. */
const FAILED_KEPT = 20;
/** Rows that are kept one by one: more never fit above the input. */
export const DONE_KEPT = 40;

/** `cart.js and tax.js`, or `12 files`. */
function named(names: Names): string {
  if (names.size > 2 || names.over) return names.words("file");
  return listOf([...names.all].map((file) => path.basename(file) || file));
}

const testWords = (done: Done): string | undefined =>
  done.result.find(({ tone }) => tone === "good")?.text;

/** `login.ts`, `login.ts and session.ts`, `a.ts, b.ts and c.ts`. */
export function listOf(names: readonly string[]): string {
  return names.length < 2
    ? (names[0] ?? "")
    : `${names.slice(0, -1).join(", ")} and ${names.at(-1)!}`;
}

/** Everything older than what comes now goes into the one row. */
export function foldDone(run: Run): void {
  for (const done of run.done) run.earlier.add(done);
  run.done = [];
}

function put(run: Run, done: Done): void {
  run.done = [...run.done, done];
  while (run.done.length > DONE_KEPT) run.earlier.add(run.done.shift()!);
}

/** What Omega said between two steps stands above the steps that follow. The same words twice are one row. */
export function noteSaid(run: Run, text: string, seq: number): void {
  if (text === "" || run.done.at(-1)?.name === text) return;
  put(run, { kind: "said", seq, word: "", name: text, isFile: false, result: [], state: "ok", tries: 0, tail: [] });
}

/** A thought that took long enough to be missed. */
export function noteThought(run: Run, text: string, ms: number, seq: number): void {
  put(run, { kind: "thought", seq, word: "Thought", name: text, isFile: false, result: [], state: "ok", ms, tries: 0, tail: [] });
}

/** A step has ended. `output` is all that it printed. Look-ups of Omega about itself and the steps of a team have no row here. */
export function noteDone(run: Run, tool: string, step: DoneStep, output: string, seq: number): void {
  if (isOwnStep(tool) || isTeamStep(tool) || runsAgents(tool)) return;
  const { kind, end } = step;
  const { state } = end;
  // Several tries of one command are one row, the newest.
  const before = kind === "run" && step.call !== undefined ? run.done.findIndex((it) => it.call === step.call && it.state === "failed") : -1;
  const tries = 1 + (before < 0 ? 0 : run.done[before]!.tries);
  if (before >= 0 && state !== "notRun") run.done = run.done.filter((_, at) => at !== before);
  const isTry = state !== "notRun" && tries > 1;
  const tests = testsIn(step, output);
  put(run, {
    kind,
    seq,
    word: wordOf(step),
    name: nameOf(step, end.moved),
    isFile: isOneFile(kind),
    result: resultOf(step, tests, isTry ? tries : 1),
    state,
    ms: step.elapsedMs,
    lines: kind === "read" ? linesRead(end.result) : undefined,
    call: step.call,
    tries: isTry ? tries : 1,
    tail: state === "failed" && kind === "run" && step.command?.effect !== "looks" ? end.tail : [],
    ...(state === "failed" && kind === "run" ? { why: whyOf(step, tests) } : {}),
  });
}

const isOneFile = (kind: StepKind): boolean => kind === "read" || kind === "change" || kind === "delete";

const linesRead = (result: string): number | undefined => {
  const lines = /^([\d,]+) lines?$/u.exec(result)?.[1];
  return lines === undefined ? undefined : Number(lines.replaceAll(",", ""));
};

/** The words in front, one for each kind. The first is for a step that runs. */
const WORDS: Readonly<Record<StepKind, readonly [now: string, past: string]>> = {
  read: ["Reading", "Read"],
  search: ["Searching", "Searched"],
  list: ["Looking", "Looked"],
  open: ["Opening", "Opened"],
  run: ["Running", "Ran"],
  change: ["Changing", "Changed"],
  delete: ["Deleting", "Deleted"],
  move: ["Moving", "Moved"],
  copy: ["Copying", "Copied"],
  answer: ["Answering", "Answered"],
  use: ["Using", "Used"],
};

function wordOf({ kind, end }: DoneStep): string {
  if (end.state === "notRun") return "Not run";
  if (end.state === "cut") return "Stopped";
  if (end.state === "failed" && kind !== "run") return "Failed";
  if (kind === "change" && (end.created?.length ?? 0) > 0) return "Added";
  return WORDS[kind][1];
}

/** A command as it was typed, without what is set in front of it; keys and passwords in it are hidden already (command-words.ts). */
const commandShown = (line: string): string => (/^(?:env\s|[A-Za-z_]\w*=)/u.test(line) ? runningName(line) : line);

/** What stands behind the word: a command as it was typed when it is short, a file by its path, the words that were searched. */
export function nameOf(
  step: Pick<DoneStep, "kind" | "about" | "command">,
  moved?: readonly [from: string, to: string],
): string {
  if (step.kind === "run") return commandShown(step.command?.line ?? step.command?.name ?? stepName(step));
  if (moved !== undefined) return moved.join(" to ");
  if (step.kind === "use") return nameAsTyped(step);
  if (step.kind === "search" || step.kind === "list")
    return stepPhrase({ ...step, command: undefined }, "ok")
      .join(" ")
      .replace(/^(?:searched (?:for )?|looked )/u, "");
  return step.about;
}

/** The name of a running step, as its row says it later. */
export const nameNow = ({ row, kind, command }: RunningStep): string => nameOf({ kind, about: row.what, command });

/** What a test program says at its end. Only the output of a command that runs tests is read for it: most commands do not. */
const testsIn = ({ command, end }: DoneStep, output: string): Tests =>
  command?.testsToo === true ? readTestOutput(output === "" ? end.tail.join("\n") : output) : NO_TESTS;
type Tests = Pick<TestOutput, "counts" | "provesPass">;
const NO_TESTS: Tests = { counts: undefined, provesPass: false };

/** `2 of 14 tests`, or the line of its output that says why. */
function whyOf(step: DoneStep, { counts }: Tests): string | undefined {
  const { end } = step;
  if (counts !== undefined && counts.failed > 0)
    return counts.ran === undefined ? plural(counts.failed, "test") : `${count(counts.failed)} of ${plural(counts.ran, "test")}`;
  return whyFailed(step) ?? (end.result === "" || end.result === "without output" ? undefined : oneLine(end.result));
}

function resultOf(step: DoneStep, tests: Tests, tries: number): readonly Word[] {
  const { kind, end, command } = step;
  const again: readonly Word[] = tries < 2 ? [] : [{ text: `, ${tryWords(end.state === "ok" ? tries : 0, tries)}` }];
  if (end.state === "notRun") return end.result === "" ? [] : [{ text: end.result }];
  if (end.state === "cut") return [{ text: "cut off" }];
  if (kind === "run") {
    const { counts, provesPass } = tests;
    if (end.state === "failed") {
      const why = whyOf(step, tests);
      const isCounted = counts !== undefined && counts.failed > 0;
      return [
        { text: "failed", tone: "bad" },
        // A long reason is cut at its end: what comes after it would be lost.
        ...(isCounted || tries < 2 ? [] : [{ text: ` ${tries} times` }]),
        ...(why === undefined || why === "" ? [] : [{ text: `: ${why}` }]),
        ...(isCounted ? again : []),
      ];
    }
    // A script can end well although tests failed.
    if (counts !== undefined && counts.failed > 0)
      return [
        { text: `${count(counts.failed)}${counts.ran === undefined ? "" : ` of ${count(counts.ran)}`} ${counts.failed === 1 && counts.ran === undefined ? "test fails" : "tests fail"}`, tone: "bad" },
        ...again,
      ];
    if (end.state === "unclear") return [{ text: end.result }, ...again];
    if (counts?.ran !== undefined && counts.ran > 0 && (provesPass || command?.endShowsTests === true))
      return [{ text: `${plural(counts.ran, "test")} ${counts.ran === 1 ? "passes" : "pass"}`, tone: "good" }, ...again];
    if (tries > 1) return [{ text: "works now", tone: "good" }, ...again];
    return (end.lines ?? 0) > 0 ? [{ text: plural(end.lines!, "line") }] : [];
  }
  if (end.state === "failed") return end.result === "" ? [] : [{ text: oneLine(end.result) }];
  if (kind === "change") {
    const { added = 0, removed = 0 } = end;
    return [
      ...(added > 0 ? [{ text: `+${count(added)}`, tone: "good" as const }] : []),
      ...(added > 0 && removed > 0 ? [{ text: " " }] : []),
      ...(removed > 0 ? [{ text: `-${count(removed)}`, tone: "bad" as const }] : []),
    ];
  }
  return end.result === "" ? [] : [{ text: end.result }];
}

/** `3rd try` for the one that worked or runs, `3 tries` when all of them failed. */
export function tryWords(worked: number, tries: number): string {
  if (worked === 0) return `${tries} tries`;
  const last = worked % 100 > 10 && worked % 100 < 14 ? 0 : worked % 10;
  return `${worked}${last === 1 ? "st" : last === 2 ? "nd" : last === 3 ? "rd" : "th"} try`;
}

/** How often this command failed right before: the one that runs now is the next try. */
export const triesBefore = (run: Run, call: string | undefined): number =>
  call === undefined ? 0 : (run.done.find((done) => done.call === call && done.state === "failed")?.tries ?? 0);
