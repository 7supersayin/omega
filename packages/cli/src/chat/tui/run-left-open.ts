/** What a run leaves open: steps that did not run, and steps that failed and were not done right later. The row that stays counts them. */
import type { DoneStep, Run } from "./run-state.js";
import { checksIn } from "./run-tested.js";
import { count, plural } from "./step-words.js";

/** So many are told apart; of more only the number is known. */
const STEPS_KEPT = 2_000;

interface OpenStep {
  readonly step: DoneStep;
  readonly state: "notRun" | "failed";
}

/** The same call that works later closes what it had left open. */
export class LeftOpen {
  private readonly steps = new Map<string, OpenStep>();
  /** Those that had no room any more. */
  private readonly more = { notRun: 0, failed: 0 };
  private changes = 0;

  note(step: DoneStep): void {
    const { state } = step.end;
    if (state === "cut") return;
    const key = `${step.kind} ${step.call ?? step.about}`;
    if (state === "ok" || state === "unclear") {
      this.steps.delete(key);
      return;
    }
    // Another change of the same file is not the one that was refused.
    const isRefusedChange =
      state === "notRun" && step.kind === "change" && step.end.result === "you said no";
    if (isRefusedChange) this.changes += 1;
    const own = isRefusedChange ? `${key} (${this.changes})` : key;
    if (this.steps.size < STEPS_KEPT || this.steps.has(own)) this.steps.set(own, { step, state });
    else this.more[state] += 1;
  }

  counts(isTold: (open: OpenStep) => boolean): {
    readonly notRun: number;
    readonly failed: number;
  } {
    const counts = { ...this.more };
    for (const open of this.steps.values()) if (!isTold(open)) counts[open.state] += 1;
    return counts;
  }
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
      return isSameCall(step, told.notRun) || (told.arePagesSaid && step.kind === "open");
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

const isSameCall = (step: DoneStep, other: DoneStep | undefined): boolean =>
  other !== undefined &&
  step.kind === other.kind &&
  (step.call ?? step.about) === (other.call ?? other.about);

/** A build or a check that failed and worked later, whatever stood beside it in its line. */
const isCheckDone = (run: Run, step: DoneStep): boolean => {
  const names = checksIn(step);
  return names.length > 0 && !names.some((name) => run.proof.notDone.has(name));
};
