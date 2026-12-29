/** Members that join a swarm while it runs. No model: the host's own executor does the work. */
import { describe, expect, it } from "vitest";
import { createDelegateSocietyTool, type DelegateSocietyOptions } from "./delegate-society-tool.js";
import { SocietyJoining } from "./society-joining.js";
import type { SocietyRuntimeOptions } from "./society-runtime.js";
import {
  createMockDecompositionProvider,
  createSocietyTreeControl,
  runSocietyTree,
  type SocietyAddedMember,
  type SocietyTreeControl,
  type SocietyTreeStreamEvent,
} from "./society-tree.js";
import { functionModel } from "./testing/scripted-model.js";
import type { JsonObject } from "./types.js";

type Execute = NonNullable<SocietyRuntimeOptions["workerExecutor"]>;
type Call = Parameters<Execute>[0];

const child = (id: string, more: JsonObject = {}): JsonObject => ({
  id,
  goal: `Build ${id}`,
  role: "implement",
  independent: true,
  scope: [`src/${id}.js`],
  successCriterion: `exactly "${id}"`,
  ...more,
});
const added = (id: string, more: Partial<SocietyAddedMember> = {}): SocietyAddedMember => ({
  id,
  goal: `Build ${id}`,
  role: "implement",
  scope: [`src/${id}.js`],
  ...more,
});

/** A delegated swarm: `at` is called when a part begins, before it works. */
async function swarm(input: {
  readonly children: readonly JsonObject[];
  readonly at: (part: string, control: SocietyTreeControl, call: Call) => void | Promise<void>;
  readonly options?: Partial<DelegateSocietyOptions>;
}) {
  const control = createSocietyTreeControl();
  const log: string[] = [];
  const calls = new Map<string, Call>();
  const events: SocietyTreeStreamEvent[] = [];
  let working = 0;
  let most = 0;
  const tool = createDelegateSocietyTool({
    workerProvider: functionModel({ id: "nobody", respond: () => "no" }),
    memberWorkspaceIsolation: "own-worktrees",
    maxConcurrentSubtasks: 2,
    admissionMaxChildren: 1_000,
    maxRoles: 1_000,
    askMember: false,
    control,
    onSocietyEvent: (event) => events.push(event),
    workerExecutor: async (call) => {
      calls.set(call.subtaskId, call);
      log.push(`+${call.subtaskId}`);
      working += 1;
      most = Math.max(most, working);
      try {
        await input.at(call.subtaskId, control, call);
        await new Promise((resolve) => setTimeout(resolve, 5));
        return `${call.subtaskId} is built`;
      } finally {
        working -= 1;
        log.push(`-${call.subtaskId}`);
      }
    },
    ...input.options,
  });
  const result = (await tool.execute(
    { task: "Build the game", children: [...input.children] } as JsonObject,
    {} as never,
  )) as JsonObject;
  return { control, log, calls, events, most, result };
}

const started = (log: readonly string[]): string[] =>
  log.filter((one) => one.startsWith("+")).map((one) => one.slice(1));

describe("members that join a swarm while it runs", () => {
  it("begin beside those that work, a hundred of them, each a member of its own", async () => {
    const more = Array.from({ length: 100 }, (_, at) => added(`more-${at}`));
    let answer: unknown;
    let open = (): void => {};
    const joined = new Promise<void>((resolve) => (open = resolve));
    const { log, calls, events, most, result } = await swarm({
      children: [child("a"), child("b")],
      at: async (part, control) => {
        if (part === "a") answer = control.addMembers(more, { atOnce: 32 });
        if (part === "more-0") open();
        // It ends only when one that has joined works beside it.
        if (part === "b") await joined;
      },
    });
    expect(answer).toEqual({ ok: true, ids: more.map(({ id }) => id) });
    expect(started(log)).toEqual(["a", "b", ...more.map(({ id }) => id)]);
    expect(log.indexOf("+more-0")).toBeLessThan(log.indexOf("-b"));
    expect(most).toBe(32);
    expect(new Set([...calls.values()].map(({ assignee }) => assignee)).size).toBe(102);
    expect(result["ok"]).toBe(true);
    expect(result["completedMemberCount"]).toBe(102);
    expect(result["mergedArtifact"]).toContain("more-99 is built");
    // The screen hears of each of them as of any other.
    const told = events
      .filter(({ kind }) => kind === "agent.task.delegated")
      .map(({ metadata }) => metadata?.["subtaskId"]);
    expect(told).toContain("more-99");
  });

  it("are members for the host too: it lets each begin, and the person can stop one of them alone", async () => {
    const begun: string[] = [];
    const ended: string[] = [];
    const control = createSocietyTreeControl();
    let open = (): void => {};
    const stopped = new Promise<void>((resolve) => (open = resolve));
    await swarm({
      children: [child("a"), child("b")],
      options: {
        control,
        beforeMemberTask: ({ subtaskId, taskId }) => void begun.push(`${subtaskId} ${taskId}`),
        afterMemberTask: ({ subtaskId, outcome }) => void ended.push(`${subtaskId} ${outcome}`),
      },
      at: async (part, _, { signal }) => {
        if (part === "a") control.addMembers([added("c"), added("d")], { atOnce: 4 });
        if (part === "c") {
          const isStopped = control.stop(begun.find((one) => one.startsWith("c "))!.slice(2));
          open();
          expect([isStopped, signal?.aborted]).toEqual([true, true]);
          throw signal!.reason;
        }
        await stopped;
      },
    });
    expect(begun.map((one) => one.split(" ")[0])).toEqual(["a", "b", "c", "d"]);
    expect(new Set(begun.map((one) => one.split(" ")[1])).size).toBe(4);
    expect(ended.filter((one) => !one.startsWith("c "))).toHaveLength(3);
    expect(ended.filter((one) => one.endsWith(" completed"))).toHaveLength(3);
  });

  it("are told their scope as those that were there from the beginning", async () => {
    const { calls } = await swarm({
      children: [child("first"), child("second")],
      at: (part, control) => void (part === "first" && control.addMembers([added("joined")])),
    });
    const words = (part: string): string => calls.get(part)!.objective.replaceAll(part, "X");
    expect(words("joined")).toBe(words("first"));
    expect(words("joined")).toContain("Authorized scope: src/X.js.");
    expect(words("joined")).toContain("a git worktree of its own");
  });

  it("wait for the parts that they depend on, also for one that has joined", async () => {
    const { log, result } = await swarm({
      children: [child("a"), child("b", { independent: false, dependsOn: ["a"] })],
      at: (part, control) => {
        if (part === "a")
          control.addMembers([
            added("free"),
            added("after-b", { dependsOn: ["b"] }),
            added("last", { dependsOn: ["after-b", "free"] }),
          ]);
      },
    });
    expect(result["ok"]).toBe(true);
    expect(log.indexOf("+free")).toBeLessThan(log.indexOf("+b"));
    expect(log.indexOf("-b")).toBeLessThan(log.indexOf("+after-b"));
    expect(log.indexOf("-after-b")).toBeLessThan(log.indexOf("+last"));
  });

  it("can join from the last part that works, and from one that has joined", async () => {
    const { log } = await swarm({
      children: [child("a"), child("b")],
      at: (part, control) => {
        const next = { a: "c", c: "d", d: "e" }[part];
        if (next !== undefined) expect(control.addMembers([added(next)]).ok).toBe(true);
      },
    });
    expect(started(log).slice(2)).toEqual(["c", "d", "e"]);
  });

  it("come before the part that puts everything together, and none joins once it has begun", async () => {
    let late: unknown;
    const { log } = await swarm({
      children: [
        child("a"),
        child("b"),
        child("whole", { role: "package", independent: false, dependsOn: ["a", "b"] }),
      ],
      at: (part, control) => {
        if (part === "b") control.addMembers([added("c")]);
        if (part === "whole") late = control.addMembers([added("d")]);
      },
    });
    expect(started(log).at(-1)).toBe("whole");
    expect(started(log)).toContain("c");
    expect(late).toEqual({
      ok: false,
      reason: "the society is over, or puts its parts together",
      isOver: true,
    });
  });

  it("do not make members work side by side that work one after the other", async () => {
    const { most, log } = await swarm({
      children: [child("a"), child("b")],
      options: { memberWorkspaceIsolation: "shared-workspace" },
      at: (part, control) =>
        void (part === "a" && control.addMembers([added("c"), added("d")], { atOnce: 8 })),
    });
    expect(started(log)).toEqual(["a", "b", "c", "d"]);
    expect(most).toBe(1);
  });

  it("do not go over the number of parts that the host allows, and the rest is named as not done", async () => {
    const { log, result } = await swarm({
      children: [child("a"), child("b")],
      options: { termination: { maxSubtaskRuns: 4 } },
      at: (part, control) =>
        void (part === "a" && control.addMembers(["c", "d", "e", "f"].map((id) => added(id)))),
    });
    expect(started(log)).toHaveLength(4);
    expect(result["terminationReason"]).toContain("maxSubtaskRuns:4");
    expect(result["mergedArtifact"]).not.toContain("f is built");
  });

  it("can be stopped like any other, and one that fails is named", async () => {
    const { result } = await swarm({
      children: [child("a"), child("b")],
      at: (part, control) => {
        if (part === "a") control.addMembers([added("bad"), added("good")]);
        if (part === "bad") throw new Error("the disk is full");
      },
    });
    expect(result["ok"]).toBe(false);
    const parts = result["completedMemberResults"] as { subtaskId: string; status: string }[];
    expect(parts.find(({ subtaskId }) => subtaskId === "bad")?.status).toBe("failed");
    expect(parts.find(({ subtaskId }) => subtaskId === "good")?.status).toBe("succeeded");
  });

  it("are refused as a whole when one of them is wrong, and before and after the run", async () => {
    const answers: unknown[] = [];
    const { control, log } = await swarm({
      children: [child("a"), child("b")],
      at: (part, control) => {
        if (part !== "a") return;
        for (const wrong of [
          [],
          [added("ok"), added("a")],
          [added("ok"), added("ok")],
          [added("ok"), added("x", { dependsOn: ["nobody"] })],
          [added("ok", { dependsOn: ["later"] }), added("later")],
          [added("ok"), added("")],
          [added("ok"), added("x", { goal: " " })],
          [added("ok"), added("x", { role: "king" as never })],
        ])
          answers.push(control.addMembers(wrong));
      },
    });
    expect(answers).toHaveLength(8);
    for (const answer of answers)
      expect(answer).toMatchObject({ ok: false, reason: expect.any(String) });
    expect(started(log)).toEqual(["a", "b"]);
    expect(control.addMembers([added("c")])).toEqual({
      ok: false,
      reason: "no society is running",
      isOver: true,
    });
    expect(createSocietyTreeControl().addMembers([added("c")])).toEqual({
      ok: false,
      reason: "no society is running",
    });
    expect(new SocietyJoining().add([added("c")])).toEqual({
      ok: false,
      reason: "the society has not begun to work yet",
    });
  });
});

describe("a tree that a planner has cut", () => {
  it("takes members too, in its root", async () => {
    const control = createSocietyTreeControl();
    const ran: string[] = [];
    const part = (id: string) => ({
      id,
      objective: `Do ${id}`,
      role: "implement",
      dependsOn: [],
      successCriterion: `${id} is done`,
    });
    const { rootResult } = await runSocietyTree(
      {
        goal: "Do it",
        successCriteria: ["done"],
        budget: { steps: 8, depthRemaining: 0 },
        authorityScope: ["implement"],
      },
      [
        { id: "one", name: "One", capabilities: "implement" },
        { id: "two", name: "Two", capabilities: "implement" },
      ],
      {},
      {
        control,
        runtimeOptions: {
          decompositionProvider: createMockDecompositionProvider([part("a"), part("b")]),
          maxConcurrentSubtasks: 2,
          workerExecutor: async ({ subtaskId }) => {
            ran.push(subtaskId);
            if (subtaskId === "a")
              expect(control.addMembers([{ id: "c", goal: "Do c", role: "implement" }])).toEqual({
                ok: true,
                ids: ["c"],
              });
            return `${subtaskId} complete`;
          },
        },
      },
    );
    expect(ran.sort()).toEqual(["a", "b", "c"]);
    expect(rootResult.runResult.dispatchedSubtasks?.map(({ id }) => id)).toContain("c");
  });
});
