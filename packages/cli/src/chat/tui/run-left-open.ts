/** What a run leaves open: steps that did not run, and steps that failed. What was done later is not open any more. The row that stays counts them. */
import type { DoneStep, Run } from "./run-state.js";
import { checksIn } from "./run-tested.js";
import { count, plural } from "./step-words.js";
import { heldBackByOmega } from "./turn-error-copy.js";

/** So many are told apart; of more only the number is known. */
const STEPS_KEPT = 2_000;

type Counted = Pick<DoneStep, "kind" | "about" | "call" | "end">;
interface OpenStep<Step> {
  readonly step: Step;
  readonly state: "notRun" | "failed";
}

export interface OpenCounts {
  readonly notRun: number;
  readonly failed: number;
}

/** Each step that did not run counts, also when it is the same one again: the list has a row for each. The same command that fails again is one. */
export class LeftOpen<Step extends Counted = DoneStep> {
  private readonly steps = new Map<string, readonly OpenStep<Step>[]>();
  private kept = 0;
  /** Those that had no room any more. */
  private readonly more = { notRun: 0, failed: 0 };

  note(step: Step): void {
    const { state, result } = step.end;
    if (state === "cut") return;
    // Nothing is missing: Omega had done it already, or the reply came once more with its steps.
    if (state === "notRun" && heldBackByOmega(result) === "for good") return;
    const key = `${step.kind} ${step.about}`;
    const before = this.steps.get(key) ?? [];
    const after = state === "notRun" ? [...before] : before.filter((one) => !isDoneBy(one, step));
    if (state === "notRun" || state === "failed") {
      if (this.kept - before.length + after.length < STEPS_KEPT) after.push({ step, state });
      else this.more[state] += 1;
    }
    this.kept += after.length - before.length;
    if (after.length === 0) this.steps.delete(key);
    else this.steps.set(key, after);
  }

  counts(isTold: (open: OpenStep<Step>) => boolean = () => false): OpenCounts {
    const counts = { ...this.more };
    for (const same of this.steps.values())
      for (const open of same) if (!isTold(open)) counts[open.state] += 1;
    return counts;
  }
}

/** Whether a later step with the same words did what this one had left open. */
function isDoneBy({ step, state }: OpenStep<Counted>, later: Counted): boolean {
  if (state === "failed") return callOf(step) === callOf(later);
  // A step that never ran has no word for its very call. A change has only the name of its file, and another change of it is not the refused one.
  if (heldBackByOmega(step.end.result) === "for now") return later.end.state !== "failed";
  return step.kind !== "change" && !step.about.endsWith("…");
}

/** What the rows beside the counts say already. */
export interface Told {
  readonly notRun: DoneStep | undefined;
  readonly failed: DoneStep | undefined;
  /** The row says of the tests, or of a command, that they failed. */
  readonly isFailureSaid: boolean;
  readonly arePagesSaid: boolean;
}

/** `3 steps not run, 1 failed`; `other` steps when the rows name one of them. */
export function leftOpenWords(
  run: Run,
  told: Told,
): { readonly words: string; readonly many: number } {
  const { notRun, failed } = run.leftOpen.counts(({ step, state }) => {
    if (state === "notRun")
      return step === told.notRun || (told.arePagesSaid && step.kind === "open");
    // What the row says of the tests and the builds comes from the steps after them too.
    return (
      isSameCall(step, told.failed) || step.command?.testsToo === true || isCheckDone(run, step)
    );
  });
  const steps = (many: number, isOther: boolean): string =>
    plural(many, isOther ? "other step" : "step");
  const isOther = told.isFailureSaid;
  const parts = [
    ...(notRun > 0 ? [`${steps(notRun, told.notRun !== undefined)} not run`] : []),
    ...(failed > 0
      ? [
          `${notRun > 0 ? `${count(failed)}${isOther ? " other" : ""}` : steps(failed, isOther)} failed`,
        ]
      : []),
  ];
  return { words: parts.join(", "), many: notRun + failed };
}

/** `3 not run, 1 failed`, behind a number of steps. Like the row in the chat it says nothing while every step ran. */
export const leftOpenInShort = ({ notRun, failed }: OpenCounts): string | undefined =>
  notRun === 0
    ? undefined
    : `${count(notRun)} not run${failed === 0 ? "" : `, ${count(failed)} failed`}`;

const callOf = ({ call, about }: Counted): string => call ?? about;

const isSameCall = (step: DoneStep, other: DoneStep | undefined): boolean =>
  other !== undefined && step.kind === other.kind && callOf(step) === callOf(other);

/** A build or a check that failed and worked later, whatever stood beside it in its line. */
const isCheckDone = (run: Run, step: DoneStep): boolean => {
  const names = checksIn(step);
  return names.length > 0 && !names.some((name) => run.proof.notDone.has(name));
};
