/** An eval case and a simulated turn whose run was stopped for going in circles have no result to pass with. */
import { describe, expect, it } from "vitest";
import {
  EvalRunner,
  InMemoryTraceSink,
  SimulationRunner,
  summarizeEvalSuiteResult,
  summarizeSimulationResult,
  type EvalJudgeSpec,
} from "./index.js";
import { keepsLooking, watcher, watching } from "./no-progress.fixture.js";
import { functionModel } from "./testing.js";

const WHY =
  "The run was stopped before it finished: the model made the same look call 16 times and learned nothing new from it.";
const LOOKED: EvalJudgeSpec[] = [
  { kind: "tool.called", params: { name: "look" } },
  { kind: "output.contains", params: { text: "still looking" }, required: false },
];
const closed = () => ({ door: "closed" });
const circling = (trace = new InMemoryTraceSink()) =>
  watching(keepsLooking(1000, "I am still looking."), closed, { trace }).runtime;
const finished = (trace: InMemoryTraceSink, type: string) =>
  trace.events.find((event) => event.kind === type)?.data;
const answering = () => watching(keepsLooking(2), closed).runtime;

describe("an eval case whose run was stopped", () => {
  it.each([
    ["without judges", undefined],
    ["with judges that would pass", LOOKED],
  ])("fails with the reason %s", async (_name, judges) => {
    const result = await new EvalRunner({ runtime: circling(), agent: watcher }).runSuite({
      id: "door",
      cases: [
        { id: "watch", input: "Watch the door.", ...(judges === undefined ? {} : { judges }) },
      ],
    });
    const [watch] = result.caseResults;
    expect(result.passed).toBe(false);
    expect(watch).toMatchObject({ passed: false, score: 0, stopped: WHY });
    expect(watch).not.toHaveProperty("error");
    expect(watch!.output.content).toBe("I am still looking.");
    expect(watch!.judgeResults.map((judge) => [judge.passed, judge.score, judge.reason])).toEqual(
      (judges ?? []).map(() => [false, 0, WHY]),
    );
    expect(summarizeEvalSuiteResult(result)).toMatchObject({ cases: [{ stopped: WHY }] });
  });

  it("fails the conversation it is a turn of", async () => {
    const runner = new EvalRunner({ runtime: circling(), agent: watcher });
    const result = await runner.runSuite({
      id: "door",
      cases: [{ id: "talk", turns: [{ input: "Watch the door." }, { input: "And now?" }] }],
    });
    expect(result.caseResults[0]).toMatchObject({ passed: false, score: 0, stopped: WHY });
    expect(result.caseResults[0]!.turnResults!.map((turn) => turn.passed)).toEqual([false, false]);
  });

  it("fails with a model judge too, and in the trace", async () => {
    const trace = new InMemoryTraceSink();
    const runtime = circling(trace);
    const judge = functionModel({
      id: "judge",
      respond: () => '{"score":1,"passed":true,"reason":"Good."}',
    });
    runtime.providers.register(judge);
    const judges: EvalJudgeSpec[] = [
      { id: "good", kind: "model.judge", params: { rubric: "Is it good?", provider: "judge" } },
    ];
    const result = await new EvalRunner({ runtime, agent: watcher }).runSuite({
      id: "door",
      cases: [{ id: "watch", input: "Watch the door.", judges }],
    });
    const judged = { id: "good", passed: false, score: 0, reason: WHY };
    expect(result.caseResults[0]).toMatchObject({ passed: false, judgeResults: [judged] });
    expect(finished(trace, "eval.case.finished")).toMatchObject({ passed: false, stopped: WHY });
  });

  it("fails although the suite lets every score pass", async () => {
    const cases = [{ id: "watch", input: "Watch the door." }];
    const runner = new EvalRunner({ runtime: circling(), agent: watcher });
    const suite = await runner.runSuite({ id: "door", cases, passThreshold: 0 });
    expect(suite.caseResults[0]!.passed).toBe(false);
  });

  it("changes nothing for a run that ended for low confidence", async () => {
    const model = keepsLooking(1000, "Page 1 is done.");
    const { runtime } = watching(model, (page) => ({ page }), { unsure: true });
    const judges: EvalJudgeSpec[] = [{ kind: "output.contains", params: { text: "done" } }];
    const result = await new EvalRunner({ runtime, agent: watcher }).runSuite({
      id: "pages",
      cases: [{ id: "read", input: "Read the pages.", judges }],
    });
    expect(result.caseResults[0]).toMatchObject({ passed: true, score: 1 });
    expect(result.caseResults[0]).not.toHaveProperty("stopped");
  });

  it("changes nothing for a run that answers", async () => {
    const result = await new EvalRunner({ runtime: answering(), agent: watcher }).runSuite({
      id: "door",
      cases: [{ id: "watch", input: "Watch the door." }],
    });
    expect(result.passed).toBe(true);
    expect(result.caseResults[0]).not.toHaveProperty("stopped");
  });
});

describe("a simulated turn whose run was stopped", () => {
  it.each([
    ["without judges", undefined],
    ["with judges that would pass", LOOKED],
  ])("fails with the reason %s", async (_name, judges) => {
    const result = await new SimulationRunner({ runtime: circling(), agent: watcher }).runScenario({
      id: "door",
      turns: [{ id: "one", input: "Watch the door." }],
      ...(judges === undefined ? {} : { judges }),
    });
    expect(result).toMatchObject({ passed: false, score: 0, failedTurns: 1 });
    expect(result.turnResults[0]).toMatchObject({ passed: false, score: 0, stopped: WHY });
    expect(summarizeSimulationResult(result)).toMatchObject({ turns: [{ stopped: WHY }] });
  });

  it("fails although the scenario lets every score pass, and in the trace", async () => {
    const trace = new InMemoryTraceSink();
    const runtime = circling(trace);
    const result = await new SimulationRunner({ runtime, agent: watcher }).runScenario({
      id: "door",
      turns: [{ id: "one", input: "Watch the door." }],
      passThreshold: 0,
    });
    expect(result.turnResults[0]!.passed).toBe(false);
    expect(finished(trace, "simulation.turn.finished")).toMatchObject({
      passed: false,
      stopped: WHY,
    });
  });

  it("passes when the run answers", async () => {
    const runner = new SimulationRunner({ runtime: answering(), agent: watcher });
    const turns = [{ id: "one", input: "Watch the door." }];
    expect((await runner.runScenario({ id: "door", turns })).passed).toBe(true);
  });
});
