// Many services send nothing while their model thinks. A team of the chat waits for such a model as an agent of its own does.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ModelProvider } from "@omega/core";
import { runElasticSocietyChatTurn } from "./elastic-turn.js";
import { teamForming } from "./run-society.js";
import { runSocietyChatTurn } from "./society-turn.js";

const SECOND = 1_000;
const MINUTE = 60 * SECOND;

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

/** A model that is silent for `ms` before every answer; a call that was stopped fails with the reason. */
function thinksFor(
  ms: number,
  answer: (agent: string) => string,
): { readonly provider: ModelProvider; readonly stopped: () => number } {
  let stopped = 0;
  const provider: ModelProvider = {
    id: "thinks-long",
    supports: ["text"],
    generate: (request) =>
      new Promise((resolve, reject) => {
        const stop = () => {
          clearTimeout(timer);
          stopped += 1;
          reject(request.signal?.reason);
        };
        const timer = setTimeout(() => {
          request.signal?.removeEventListener("abort", stop);
          resolve({ content: answer(request.agent.id) });
        }, ms);
        request.signal?.addEventListener("abort", stop);
      }),
  };
  return { provider, stopped: () => stopped };
}

/** The result, and how long it took; `undefined` when it had not ended after `limit`. */
async function within<T>(work: Promise<T>, limit: number): Promise<T | undefined> {
  let done: T | undefined;
  const settled = work.then((value) => void (done = value));
  for (let waited = 0; waited < limit && done === undefined; waited += 5 * SECOND)
    await vi.advanceTimersByTimeAsync(5 * SECOND);
  if (done !== undefined) await settled;
  return done;
}

it("a team for the parts of a job: no part is lost to a model that is silent for 150 s", async () => {
  const model = thinksFor(150 * SECOND, (agent) =>
    agent === "elastic-decomposer"
      ? '["Read the notes", "Read the code", "Read the tests"]'
      : "All of it was read, and it is right.",
  );
  const result = await within(
    runElasticSocietyChatTurn({
      text: "Read the notes, the code and the tests",
      provider: model.provider,
    }),
    19 * MINUTE,
  );
  expect(result).toMatchObject({ deliverable: true });
  expect(result?.unfinished).toBeUndefined();
  expect(model.stopped()).toBe(0);
});

it("a fixed team: no member is lost to a model that is silent for 150 s", async () => {
  const plan = {
    mode: "society",
    subtasks: [
      {
        id: "facts",
        objective: "List the changes of the release",
        role: "explore",
        dependsOn: [],
        successCriterion: "changes listed",
      },
      {
        id: "notes",
        objective: "Read the notes of the release",
        role: "review",
        dependsOn: [],
        successCriterion: "notes read",
      },
    ],
  };
  const model = thinksFor(150 * SECOND, (agent) => {
    if (agent === "society-roster-planner") return "researcher, reviewer";
    return /planner$/u.test(agent)
      ? JSON.stringify(plan)
      : "The release adds two features; both are in the notes.";
  });
  const result = await within(
    runSocietyChatTurn({ text: "Inspect the release", provider: model.provider, depth: 0 }),
    29 * MINUTE,
  );
  expect(result?.deliverable).not.toBe(false);
  expect(result?.unfinished).toBeUndefined();
  expect(model.stopped()).toBe(0);
});

it("the board is told the limits that apply", () => {
  expect(teamForming(true)).toMatchObject({ teamLimitMs: 60 * MINUTE, helperLimitMs: 20 * MINUTE });
  expect(teamForming(false)).toMatchObject({ helperLimitMs: 20 * MINUTE });
});
