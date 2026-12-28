/** `omega eval runs compare --junit` names the reason of a stored case whose run was stopped, also when the suite has no judges. */
import type { EvalSuiteResult } from "@omega/core";
import { describe, expect, it } from "vitest";
import { evalCaseFailureMessage, evalCaseStatus } from "./eval-ci-gate.js";

const stopped = "The run was stopped before it finished: it made no progress.";
const caseOf = (extra: object) =>
  ({
    id: "watch",
    passed: false,
    score: 0,
    traceId: "trace_1",
    judgeResults: [],
    ...extra,
  }) as unknown as EvalSuiteResult["caseResults"][number];

describe("a case whose run was stopped", () => {
  it("reads failed, not errored, with the reason", () => {
    const watch = caseOf({ stopped });
    expect(evalCaseStatus(watch)).toBe("failed");
    expect(evalCaseFailureMessage(watch)).toBe(stopped);
  });

  it("names the turn of a conversation that was stopped", () => {
    const turn = { ...caseOf({ stopped }), turn: 2 };
    const talk = caseOf({ stopped, turnResults: [{ ...caseOf({ passed: true }), turn: 1 }, turn] });
    expect(evalCaseFailureMessage(talk)).toBe(`turn 2 of 2: ${stopped}`);
  });

  it("leaves the message of another failed case as it is", () => {
    expect(evalCaseFailureMessage(caseOf({}))).toBe("score 0.000 is below the pass threshold");
  });
});
