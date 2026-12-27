/**
 * What a run says of itself when its context manager or its host ended it because it went in circles or its calls brought
 * nothing new ({@link RunOutput.noProgress}). A run that was ended for something else, such as low confidence, does not say it.
 */
import { normalisedForDisplay } from "./display-normalise.js";
import { ownField } from "./own-fields.js";
import type { RunNews } from "./run-news.js";
import type { RuntimeToolResultDirective } from "./runtime.js";
import type { JsonObject, RunNoProgress, RunOutput, ToolCall } from "./types.js";

/**
 * The turns at the end of a run that got it no further. When to stop is the context manager's (run-news.ts) or the host's to
 * say; this only says it in words. It goes on over a fresh start: the person or the agent who reads it sees one run.
 */
export class StandingStill {
  private key: string | undefined;
  private calls: readonly ToolCall[] = [];
  /** How often in a row the last calls were made, and whether something new came of one after the first. */
  private times = 0;
  private answersChanged = false;
  /** The rounds since the last new good result, and whether one of them brought something, such as a failure with new words. */
  private rounds = 0;
  private broughtSomething = false;

  /** Notes one round of tool calls: `key` names them, and `brought` is what came back. */
  observe(calls: readonly ToolCall[], key: string | undefined, brought: RunNews["brought"]): void {
    if (calls.length === 0) return;
    const again = key !== undefined && key === this.key;
    this.times = again ? this.times + 1 : 1;
    this.answersChanged = again && (this.answersChanged || brought !== "nothing");
    this.key = key;
    this.calls = calls;
    this.rounds = brought === "progress" ? 0 : this.rounds + 1;
    this.broughtSomething = this.rounds > 0 && (this.broughtSomething || brought === "something");
  }

  /** Why the run ends here. */
  stop(): RunNoProgress {
    const stopped = "The run was stopped before it finished:";
    const { times, rounds, answersChanged } = this;
    if (times > 1 && times >= rounds) {
      const toolName = [...new Set(this.calls.map((call) => shownToolName(call.name)))].join(
        " and ",
      );
      const same = `${stopped} the model made the same ${toolName} call ${times} times`;
      return {
        message: answersChanged
          ? `${same} in a row, and its changing answers got the run no further.`
          : `${same} and learned nothing new from it.`,
        repeatedCall: { toolName, times, ...(answersChanged ? { answersChanged: true } : {}) },
      };
    }
    if (rounds === 0) return { message: `${stopped} its last steps got it no further.` };
    const last = rounds === 1 ? "round" : `${rounds} rounds`;
    return {
      message: `${stopped} its last ${last} of tool calls brought nothing ${this.broughtSomething ? "that helped" : "new"}.`,
    };
  }
}

/** The model wrote the name, and the tool need not exist: one short line without control characters. */
function shownToolName(name: string): string {
  const clean = normalisedForDisplay(name)
    .replace(/\p{Cc}/gu, "")
    .trim();
  return clean === "" ? "unnamed" : [...clean].slice(0, 64).join("");
}

/** What a host that ends a run says about it: the stop in its own words, true for the runtime's, or nothing. */
export function saysNoProgress(
  directive: RuntimeToolResultDirective,
): RunNoProgress | true | undefined {
  return (
    ownField(directive, "noProgress") ??
    (ownField(directive, "reason") === "no_progress" ? true : undefined)
  );
}

/** The stops of runs that were asked for a last answer and gave none. The object is the mark, so a copy of the output keeps it. */
const withoutAnswer = new WeakSet<object>();

/** `stop` of a run whose host asked for a last answer: the model said nothing, or wanted one more call. */
export function withoutLastAnswer(stop: RunNoProgress): RunNoProgress {
  const own = { ...stop };
  withoutAnswer.add(own);
  return own;
}

/** Why a workflow step has no answer that the next one could read; `undefined` for a run that was not stopped, or has one. */
export function noLastAnswerMessage(output: Pick<RunOutput, "noProgress">): string | undefined {
  const stop = ownField(output, "noProgress");
  return stop !== undefined && withoutAnswer.has(stop) ? noProgressMessage(output) : undefined;
}

/** Why this run was stopped before it finished, or `undefined` when it was not. */
export function noProgressMessage(output: Pick<RunOutput, "noProgress">): string | undefined {
  const stop: unknown = ownField(output, "noProgress"); // a workflow step may have a field of this name of its own
  const message =
    typeof stop === "object" && stop !== null
      ? ownField(stop as RunNoProgress, "message")
      : undefined;
  return typeof message === "string" ? message : undefined;
}

/** The stop of a run for its JSON record: nothing for a run that was not stopped. */
export function noProgressToJson(output: RunOutput): JsonObject {
  const message = noProgressMessage(output);
  if (message === undefined) return {};
  const repeated = ownField(output.noProgress!, "repeatedCall");
  return {
    noProgress: { message, ...(repeated === undefined ? {} : { repeatedCall: { ...repeated } }) },
  };
}
