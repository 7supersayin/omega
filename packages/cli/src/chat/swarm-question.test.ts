import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  LocalSandbox,
  withBuiltInToolIdentity,
  type JsonObject,
  type ToolApprovalRequest,
  type ToolDefinition,
} from "@omega/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeChatApproveTool } from "./approval-gate.js";
import { DELEGATE_SOCIETY_TOOL_PROVENANCE_SOURCE } from "./approval-orchestration.js";
import { createBackgroundTaskTool } from "./background-task-tool.js";
import type { ChatPermissionMode } from "./operator-state.js";
import type { TeamWatchEvent } from "../society/member-watch.js";
import { SwarmOfChat } from "./swarm-of-chat.js";
import { agentsOfCall, costReason, FEW_AGENTS, firstOnly } from "./swarm-question.js";
import { CHAT_PLAN_BILLED_REASON, priceChatTurn } from "./turn-cost.js";
import { approvalEnterDefault } from "./tui/components/approval-default-tier.js";
import type { ChatCommandIo, ChatConfirmRequest } from "./types.js";

let folder = "";
beforeEach(() => {
  folder = mkdtempSync(path.join(tmpdir(), "swarm-question-"));
  vi.stubEnv("OMEGA_SOCIETY_FAN_OUT_CONCURRENCY", "32");
});
afterEach(() => {
  rmSync(folder, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

let calls = 0;
function request(
  toolName: string,
  args: object,
  source = "@omega/cli/chat/task-tree-run-tool",
): ToolApprovalRequest {
  calls += 1;
  return {
    id: `a${calls}`,
    toolName: toolName as ToolApprovalRequest["toolName"],
    callId: `c${calls}`,
    arguments: args as ToolApprovalRequest["arguments"],
    reason: "t",
    annotations: withBuiltInToolIdentity(toolName, {
      readOnly: false,
      destructive: false,
      openWorld: false,
      risk: "high",
      provenance: { kind: "local", source },
    }),
  };
}
const teamOf = (parts: number): ToolApprovalRequest =>
  request(
    "delegate_to_society",
    {
      children: Array.from({ length: parts }, (_, index) => ({
        id: `p${index}`,
        goal: `Look at page ${index}`,
      })),
    },
    DELEGATE_SOCIETY_TOOL_PROVENANCE_SOURCE,
  );

const opus = new SwarmOfChat({
  costOf: (usage) => priceChatTurn({ providerId: "anthropic:claude-opus-5-6", usage }),
}).price!;

/** The gate of a chat whose person asked for agents, or did not. */
function chat(
  mode: ChatPermissionMode,
  {
    asked = true,
    trusted = true,
    yes = true,
    some = false,
    io = {} as Partial<ChatCommandIo>,
  } = {},
) {
  const cards: ChatConfirmRequest[] = [];
  const swarm = new SwarmOfChat(opus);
  swarm.messageBegan("use 200 agents for this");
  const gate = makeChatApproveTool(
    {
      swarm,
      stdout: { write: () => true },
      confirm: async (card) => {
        cards.push(card);
        if (some) card.onApprovalScope?.("session");
        return yes;
      },
      ...io,
    },
    true,
    new LocalSandbox(folder),
    false,
    () => [],
    undefined,
    undefined,
    () => mode,
    undefined,
    () => trusted,
    undefined,
    () => asked,
  );
  return { gate, cards, swarm };
}

describe("before many agents start", () => {
  it.each<ChatPermissionMode>(["default", "auto-edit", "full-access"])(
    "at the level %s one question says how many, how many at once, what they do and what it costs",
    async (mode) => {
      const { gate, cards } = chat(mode);
      const answer = await gate(teamOf(200));
      expect(answer).toMatchObject({ approved: true });
      expect(answer.arguments).toBeUndefined();
      expect(cards).toHaveLength(1);
      expect(cards[0]!.yes).toMatchObject({
        title: "start 200 agents for this, 32 at the same time",
        because: expect.stringMatching(/^200 agents may cost about \$\d+ to \$\d+$/u) as string,
        warns: "They read and look things up. Omega writes the files itself.",
        once: "start 200 agents",
        onlySome: "start with 10 first",
      });
      expect(JSON.stringify(cards[0]!.yes)).not.toMatch(
        /society|lane|elastic|orchestrat|task tree/iu,
      );
    },
  );

  it("a few start without it, as the level allows", async () => {
    const wished = chat("default");
    expect((await wished.gate(teamOf(FEW_AGENTS))).approved).toBe(true);
    expect(wished.cards).toEqual([]);
    const free = chat("full-access", { asked: false });
    expect((await free.gate(teamOf(FEW_AGENTS))).approved).toBe(true);
    expect(free.cards).toEqual([]);
    // Nobody asked for agents: it is asked as before.
    const own = chat("default", { asked: false });
    await own.gate(teamOf(3));
    expect(own.cards.map(({ yes }) => yes?.title)).toEqual(["let 3 agents work on this"]);
  });

  it("many are asked about once, not by two cards", async () => {
    const { gate, cards } = chat("default", { asked: false, trusted: false });
    await gate(teamOf(40));
    expect(cards.map(({ yes }) => yes?.title)).toEqual([
      "start 40 agents for this, 32 at the same time",
    ]);
  });

  it("a no starts nobody, and says so to the model", async () => {
    const { gate, swarm } = chat("full-access", { yes: false });
    const answer = await gate(teamOf(200));
    expect(answer.approved).toBe(false);
    expect(answer.reason).toMatch(/No agent of this call has begun/u);
    expect(swarm.isAllowed(11)).toBe(false);
  });

  it.each(["default", "full-access"] as const)(
    "after a no to many, no other way starts agents in that message, and nobody is asked again (%s)",
    async (mode) => {
      const { gate, cards, swarm } = chat(mode, { yes: false });
      expect((await gate(teamOf(200))).approved).toBe(false);
      const others = [
        ...Array.from({ length: 3 }, () => request("start_background_task", { task: "Look" }, "@omega/cli/chat/background-task-tool")),
        teamOf(3),
        teamOf(8),
        request("run_task_tree", { goal: "Look", maxMembers: 200 }),
        request("run_task_tree", { goal: "Look" }),
      ];
      for (const call of others) {
        const answer = await gate(call);
        expect(answer.approved, String(call.toolName)).toBe(false);
        expect(answer.reason).toMatch(/said no to agents for this message/u);
      }
      expect(cards).toHaveLength(1);
      swarm.messageBegan("use three agents then");
      expect(swarm.saidNo).toBe(false);
    },
  );

  it("the second answer starts the first ten, and the model hears of it", async () => {
    const { gate, cards, swarm } = chat("full-access", { some: true });
    const told: TeamWatchEvent[] = [];
    swarm.hears({ onTeamWatch: (event) => told.push(event) });
    const call = teamOf(200);
    const answer = await gate(call);
    expect(answer.approved).toBe(true);
    const { children } = answer.arguments as { children: { id: string }[] };
    expect(children.map(({ id }) => id)).toEqual(
      Array.from({ length: 10 }, (_, index) => `p${index}`),
    );
    const [tool] = swarm.tellsIn([
      {
        name: "delegate_to_society",
        execute: async () => ({ ok: true }),
      } as unknown as ToolDefinition,
    ]);
    const result = (await tool!.execute!({}, { callId: call.callId } as never)) as JsonObject;
    expect((result["agents"] as JsonObject)["firstOnly"]).toMatch(
      /only the first ones of 200 start/u,
    );
    expect(told).toMatchObject([{ kind: "first-only", asked: 200 }]);
    // The others are asked about again.
    await gate(teamOf(190));
    expect(cards).toHaveLength(2);
  });

  it("a part that waits for one that is left out is left out too", () => {
    const children = Array.from({ length: 14 }, (_, index) => ({
      id: `p${index}`,
      goal: "x",
      ...(index === 2 ? { dependsOn: ["p13"] } : index === 3 ? { dependsOn: ["p0"] } : {}),
    }));
    const cut = firstOnly({ task: "t", children }) as { task: string; children: { id: string }[] };
    expect(cut.task).toBe("t");
    expect(cut.children.map(({ id }) => id)).toEqual(
      [0, 1, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => `p${n}`),
    );
    expect(firstOnly({ task: "t", maxMembers: 200 })).toEqual({ task: "t", maxMembers: 10 });
  });

  it("a yes counts in the chat up to its number, and small calls of one message add up", async () => {
    const { gate, cards, swarm } = chat("full-access");
    await gate(teamOf(6));
    expect(cards).toHaveLength(0);
    await gate(teamOf(6));
    expect(cards.map(({ yes }) => yes?.title)).toEqual([
      "start 6 more agents for this, all at the same time",
    ]);
    swarm.messageBegan("and the tests");
    await gate(teamOf(12));
    expect(cards).toHaveLength(1);
    await gate(teamOf(2));
    expect(cards).toHaveLength(2);
    // Another chat was opened: nothing is allowed there yet.
    swarm.messageBegan("hello", "another chat");
    await gate(teamOf(12));
    expect(cards).toHaveLength(3);
  });

  it("after that yes the plan goes on in this message without a second question", async () => {
    const { gate, cards, swarm } = chat("default", { asked: false });
    await gate(teamOf(40));
    expect((await gate(request("drive_task_tree", { latest: true }))).approved).toBe(true);
    expect(cards).toHaveLength(1);
    swarm.messageBegan("and now?");
    await gate(request("drive_task_tree", { latest: true }));
    expect(cards).toHaveLength(2);
    // In a folder that is not trusted no yes counts for more than its own call.
    const strange = chat("default", { asked: false, trusted: false });
    await strange.gate(teamOf(40));
    await strange.gate(request("drive_task_tree", { latest: true }));
    expect(strange.cards).toHaveLength(2);
  });

  it("a yes to agents that read is none to agents that write, and one to those holds for both", async () => {
    // Also at the level that rarely asks. `asks`: how many cards the call brought.
    const { gate, cards, swarm } = chat("full-access");
    const asks = async (count: number, files: boolean): Promise<number> => {
      swarm.messageBegan("go on with many agents");
      const before = cards.length;
      const given = teamOf(count);
      const children = (given.arguments["children"] as JsonObject[]).map((part, at) => ({
        ...part,
        ...(files ? { files: [`src/part${at}.js`] } : {}),
      }));
      await gate({ ...given, arguments: { ...given.arguments, children } }, {} as never);
      return cards.length - before;
    };
    expect(await asks(12, false)).toBe(1);
    expect(await asks(12, false)).toBe(0);
    expect(await asks(12, true)).toBe(1);
    expect(cards.at(-1)?.yes?.warns).toBe("They write straight into your folder.");
    expect([await asks(12, true), await asks(11, true)]).toEqual([0, 0]);
    expect(await asks(20, true)).toBe(1);
    expect(await asks(20, false)).toBe(0);
  });

  it("a yes for the chat to agents that read is none to agents that write, however few they are", async () => {
    const { gate, cards, swarm } = chat("auto-edit", { asked: false, some: true });
    const asks = async (files: boolean): Promise<number> => {
      swarm.messageBegan("go on");
      const before = cards.length;
      const given = teamOf(2);
      const children = (given.arguments["children"] as JsonObject[]).map((part, at) => ({
        ...part,
        ...(files ? { files: [`src/part${at}.js`] } : {}),
      }));
      await gate({ ...given, arguments: { ...given.arguments, children } }, {} as never);
      return cards.length - before;
    };
    expect([await asks(false), await asks(false)]).toEqual([1, 0]);
    expect(await asks(true)).toBe(1);
    expect(cards.at(-1)?.yes).toMatchObject({
      warns: "They write straight into your folder.",
      again: "don't ask again about agents, also those that write files, until you close Omega",
    });
    expect([await asks(true), await asks(false)]).toEqual([0, 0]);
  });

  it("a plan counts the agents that began before a turn that Omega took by itself", async () => {
    const { gate, cards, swarm } = chat("full-access");
    swarm.messageBegan("make a plan and work through it");
    await gate(teamOf(6), {} as never);
    swarm.messageBegan("");
    await gate(teamOf(4), {} as never);
    swarm.messageBegan("");
    await gate(request("run_task_tree", { task: "Build it", maxMembers: 8 }), {} as never);
    expect(cards).toHaveLength(1);
  });

  it("a no holds until the person writes again, also when Omega goes on by itself", async () => {
    const { gate, cards, swarm } = chat("full-access", { yes: false });
    expect(await gate(teamOf(200), {} as never)).toMatchObject({ approved: false });
    // A swarm has ended, and Omega takes a turn of its own.
    swarm.messageBegan("");
    expect(await gate(teamOf(4), {} as never)).toMatchObject({ approved: false });
    expect(cards).toHaveLength(1);
    swarm.messageBegan("use three");
    expect(await gate(teamOf(3), {} as never)).toMatchObject({ approved: true });
  });

  it("ten without a question are ten for the message of the person, over all turns that Omega takes for it", async () => {
    const { gate, cards, swarm } = chat("full-access");
    await gate(teamOf(6), {} as never);
    expect(cards).toHaveLength(0);
    swarm.messageBegan("");
    expect(swarm.withMore(0)).toBe(6);
    await gate(teamOf(6), {} as never);
    expect(cards).toHaveLength(1);
    swarm.messageBegan("go on");
    expect(swarm.withMore(0)).toBe(0);
  });

  it("agents that a small card refused are not counted", async () => {
    const { gate, cards } = chat("default", { asked: false, yes: false });
    await gate(teamOf(3), {} as never);
    await gate(teamOf(200), {} as never);
    expect(cards.map(({ yes }) => yes?.title)).toEqual([
      "let 3 agents work on this",
      expect.stringMatching(/^start 200 agents for this/u),
    ]);
  });

  it("agents in the background count one by one", async () => {
    const { gate, cards } = chat("full-access");
    // As the tool itself is made: it has no built-in identity.
    const { annotations } = createBackgroundTaskTool(async () => ({ ok: true }) as never);
    for (let index = 0; index <= FEW_AGENTS; index += 1)
      await gate({
        ...request("start_background_task", { agent: "researcher", task: `look ${index}` }),
        annotations: annotations!,
      });
    expect(cards.map(({ yes }) => yes?.title)).toEqual([
      "start more agents for this, 20 in all at most",
    ]);
  });

  it("calls that come at once are asked about once, and a no counts for all of them", async () => {
    const { annotations } = createBackgroundTaskTool(async () => ({ ok: true }) as never);
    const batch = (index: number) => ({
      ...request("start_background_task", { task: `look ${index}` }),
      annotations: annotations!,
    });
    for (const yes of [true, false]) {
      const { gate, cards, swarm } = chat("full-access", { yes });
      const answers = await Promise.all(
        Array.from({ length: 18 }, (_, index) => gate(batch(index))),
      );
      expect(cards).toHaveLength(1);
      expect(answers.filter(({ approved }) => approved)).toHaveLength(yes ? 18 : 10);
      swarm.messageBegan("once more");
      expect(swarm.isRefused(1_000)).toBe(false);
    }
  });

  it("a plan is asked about once, with its limit called a limit", async () => {
    const { gate, cards } = chat("full-access");
    const args = { task: "x", route: "elastic", maxMembers: 200 };
    await gate(request("run_task_tree", args));
    await gate(request("drive_task_tree", { latest: true, ...args }));
    expect(cards.map(({ yes }) => yes)).toMatchObject([
      {
        // The width that was set for these tests.
        title: "split this up for agents, 200 at most, 32 at the same time",
        because: expect.stringMatching(
          /^how many start is only known once it is split, and 200 agents may cost about \$/u,
        ) as string,
        onlySome: "start with 10 at most",
      },
    ]);
  });

  it("of a tool of somebody else with the same name nothing is asked here", () => {
    const width = (parts: number): number => parts;
    expect(agentsOfCall(request("run_task_tree", { task: "x" }), width)).toBeUndefined();
    expect(agentsOfCall(request("file_read", { path: "x" }), width)).toBeUndefined();
    expect(
      agentsOfCall(
        { toolName: "delegate_to_society", arguments: { children: [{ goal: "x" }] } } as never,
        width,
      ),
    ).toBeUndefined();
  });

  it("where nobody can answer all goes on as before, and one line says it", async () => {
    const lines: string[] = [];
    const { gate, cards } = chat("full-access", {
      io: { oneShot: true, stderr: { write: (text: string) => lines.push(text) } as never },
    });
    expect((await gate(teamOf(200))).approved).toBe(true);
    expect((await gate(teamOf(20))).approved).toBe(true);
    expect(cards).toEqual([]);
    expect(lines).toEqual([
      "omega chat: starts 200 agents, 32 at the same time. No limit of money is set, --max-budget-usd sets one.\n",
    ]);
  });

  it("the level that only plans starts nobody", async () => {
    const { gate, cards } = chat("plan");
    expect((await gate(teamOf(200))).approved).toBe(false);
    expect(cards).toEqual([]);
  });

  it("opens on the yes, and on the no when another computer asks", () => {
    const card = {
      risk: "high",
      factor: "orchestration",
      kind: "orchestration",
      yes: { enterStarts: true },
      fromLocalGate: true,
    } as never;
    expect(approvalEnterDefault(card)).toBe("once");
    for (const other of [
      { fromLocalGate: false },
      { hasHiddenControlCharacters: true },
      { yes: {} },
    ])
      expect(approvalEnterDefault({ ...(card as object), ...other } as never)).toBe("deny");
  });
});

describe("what it costs", () => {
  it("is a number only where the price is known", () => {
    expect(
      costReason(200, { costOf: () => ({ unpricedReason: CHAT_PLAN_BILLED_REASON }) }, undefined),
    ).toBe("your plan pays for them, and 200 agents use a lot of it");
    expect(costReason(200, undefined, undefined)).toBe(
      "200 agents cost more than one, and the cost is not known for this model",
    );
  });

  it("names the limit that the person has set", () => {
    expect(costReason(100, { ...opus, limitUsd: () => 50 }, { tokens: 50_000, usd: 0.1 })).toMatch(
      /\. All stop at your limit of \$50\.00$/u,
    );
  });

  it("goes by what agents of this chat really used", () => {
    expect(costReason(100, opus, { tokens: 50_000, usd: 0.1 })).toBe(
      "100 agents may cost about $10, as much for each as the ones before in this chat",
    );
  });
});
