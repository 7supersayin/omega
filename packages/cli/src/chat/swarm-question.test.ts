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
import { makeChatApproveTool, renderConfirmGate } from "./approval-gate.js";
import { DELEGATE_SOCIETY_TOOL_PROVENANCE_SOURCE } from "./approval-orchestration.js";
import { createBackgroundTaskTool } from "./background-task-tool.js";
import type { ChatPermissionMode } from "./operator-state.js";
import type { TeamWatchEvent } from "../society/member-watch.js";
import { SwarmOfChat } from "./swarm-of-chat.js";
import {
  agentsOfCall,
  costReason,
  FEW_AGENTS,
  firstOnly,
  OFFER_ONLY_SOME_FROM,
  swarmQuestion,
} from "./swarm-question.js";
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
    message = "use 200 agents for this",
    io = {} as Partial<ChatCommandIo>,
  } = {},
) {
  const cards: ChatConfirmRequest[] = [];
  const swarm = new SwarmOfChat(opus);
  swarm.messageBegan(message);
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
        ...Array.from({ length: 3 }, () =>
          request(
            "start_background_task",
            { task: "Look" },
            "@omega/cli/chat/background-task-tool",
          ),
        ),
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
    expect((result["agents"] as JsonObject)["theirAnswer"]).toMatch(
      /only the first 10 of 200 agents start/u,
    );
    expect(told).toMatchObject([{ kind: "first-only", asked: 200 }]);
    // The others are asked about again.
    await gate(teamOf(190));
    expect(cards).toHaveLength(2);
  });

  it("in the chat without the full screen the smaller answer is not called one for the session", async () => {
    const { gate, cards } = chat("full-access");
    await gate(teamOf(200));
    const card = renderConfirmGate(cards[0]!, { columns: 100 });
    expect(card).toContain("[o] all / [s] fewer / [d] none");
    expect(card).toMatch(/fewer +: start with 10 first\./u);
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
      "start 6 more agents for this, 20 in all at most",
    ]);
    swarm.messageBegan("and the tests");
    await gate(teamOf(12));
    expect(cards).toHaveLength(1);
    await gate(teamOf(2));
    expect(cards).toHaveLength(1);
    await gate(teamOf(9));
    expect(cards).toHaveLength(2);
    // Another chat was opened: nothing is allowed there yet.
    swarm.messageBegan("hello", "another chat");
    await gate(teamOf(12));
    expect(cards).toHaveLength(3);
  });

  it.each([false, true])(
    "a yes to a team covers no plan, whether all or the first ten start (first ten: %s)",
    async (some) => {
      for (const name of [
        "run_task_tree",
        "dispatch_task_tree",
        "drive_task_tree",
        "continue_task_tree",
      ]) {
        const { gate, cards } = chat("default", { asked: false, some, message: "look at my page" });
        await gate(teamOf(40));
        await gate(request(name, { latest: true }));
        expect(cards, name).toHaveLength(2);
      }
    },
  );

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
    const { gate, cards, swarm } = chat("default", { asked: false, yes: false });
    await gate(teamOf(3), {} as never);
    expect(swarm.begun).toBe(0);
    expect(swarm.saidNo).toBe(true);
    await gate(teamOf(200), {} as never);
    expect(cards.map(({ yes }) => yes?.title)).toEqual(["let 3 agents work on this"]);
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
      expect(swarm.saidNo).toBe(false);
    }
  });

  it("a plan is asked about once, with the most tasks it can have and no sum that nobody knows", async () => {
    const { gate, cards } = chat("full-access");
    const args = { task: "x", route: "elastic", maxMembers: 200 };
    await gate(request("run_task_tree", args));
    await gate(request("drive_task_tree", { latest: true, ...args }));
    expect(cards.map(({ yes }) => yes)).toMatchObject([
      {
        title: "split this up into at most 8 tasks for agents",
        because: expect.stringMatching(
          /^one task can get up to 200 agents, and 8 agents may cost about \$/u,
        ) as string,
        onlySome: "at most 10 agents for a task",
      },
    ]);
    // It allowed that plan in that message, and no team of two hundred.
    await gate(teamOf(200));
    expect(cards).toHaveLength(2);
  });

  it("a plan with small teams only says so to the model, with the number that was wanted", async () => {
    const { gate, swarm } = chat("full-access", { some: true });
    const call = request("run_task_tree", { task: "x", route: "elastic", maxMembers: 200 });
    expect((await gate(call)).arguments).toMatchObject({ maxMembers: 10 });
    const [tool] = swarm.tellsIn([
      { name: "run_task_tree", execute: async () => ({ ok: true }) } as unknown as ToolDefinition,
    ]);
    const result = (await tool!.execute!({}, { callId: call.callId } as never)) as JsonObject;
    expect((result["agents"] as JsonObject)["theirAnswer"]).toBe(
      "The person allowed at most 10 agents for one task of this plan, not 200. Ask them before you give a task more.",
    );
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

  it("a call whose card waits behind another one is asked about when its turn comes", async () => {
    // As the full screen does it: whoever waited is looked at again before its card is drawn.
    let shown = 0;
    const { gate, swarm } = chat("default", {
      asked: false,
      io: {
        confirm: async (card) => {
          const settled = await card.settledMeanwhile?.();
          shown += 1;
          return settled ?? true;
        },
      },
    });
    expect((await gate(teamOf(40))).approved).toBe(true);
    expect(shown).toBe(1);
    // That look is no answer of the person.
    expect(swarm.saidNo).toBe(false);
  }, 10_000);

  it("a no to a small team is a no to every other way too, and a script is one of them", async () => {
    const { gate, cards, swarm } = chat("default", {
      yes: false,
      asked: false,
      message: "use as many swarms as you can",
    });
    expect((await gate(teamOf(5))).approved).toBe(false);
    const { annotations } = createBackgroundTaskTool(async () => ({ ok: true }) as never);
    const script = {
      ...request("run_orchestration_script", { script: "return await agent('look');" }),
      annotations: {
        risk: "high",
        provenance: { kind: "local", source: "@omega/cli/chat/orchestration-script-tool" },
      },
    } as unknown as ToolApprovalRequest;
    const others = [
      teamOf(5),
      teamOf(3),
      { ...request("start_background_task", { task: "look" }), annotations: annotations! },
      script,
      request("run_task_tree", { task: "x" }),
    ];
    for (const call of others) expect((await gate(call)).approved).toBe(false);
    expect(cards).toHaveLength(1);
    // A turn that Omega sends itself, for a goal or a schedule, is no word of the person.
    swarm.messageBegan("");
    for (const call of others) expect((await gate(call)).approved).toBe(false);
    expect(cards).toHaveLength(1);
    // What the person writes while Omega works is.
    swarm.personWrote("ok, use three agents then");
    await gate(teamOf(3));
    expect(cards).toHaveLength(2);
  });

  it("words on the card are a new order and no no", async () => {
    let words: string | undefined = "use 20 agents";
    const seen: ChatConfirmRequest[] = [];
    const { gate, swarm } = chat("full-access", {
      io: {
        confirm: async (card) => {
          seen.push(card);
          if (words === undefined) return true;
          card.reportDecline?.("denied", words);
          words = undefined;
          return false;
        },
      },
    });
    expect((await gate(teamOf(200))).approved).toBe(false);
    expect(swarm.saidNo).toBe(false);
    expect((await gate(teamOf(20))).approved).toBe(true);
    expect(seen.map(({ yes }) => [yes?.title, yes?.enterStarts])).toEqual([
      ["start 200 agents for this, 32 at the same time", true],
      ["start 20 agents for this, all at the same time", true],
    ]);
  });

  it("a card that was only cut off is no answer", async () => {
    const { gate, swarm } = chat("full-access", {
      io: {
        confirm: async (card) => {
          card.reportDecline?.("interrupted");
          return false;
        },
      },
    });
    expect((await gate(teamOf(200))).approved).toBe(false);
    expect(swarm.saidNo).toBe(false);
  });

  it("Enter starts them only where the person asked for so many", async () => {
    const enter = async (
      message: string,
      asked: boolean,
      parts: number,
      mode: ChatPermissionMode = "default",
    ): Promise<string> => {
      const { gate, cards } = chat(mode, { message, asked });
      await gate(teamOf(parts));
      return approvalEnterDefault({ ...cards[0]!, fromLocalGate: true } as never);
    };
    expect(await enter("use 200 agents for this", true, 200)).toBe("once");
    // Known as a number, though the words are no ordinary request.
    expect(await enter("use 200s of aghent to create fast", false, 200)).toBe("once");
    expect(await enter("use agents for this", true, 40)).toBe("once");
    expect(await enter("what stands in src/note.txt?", false, 40)).toBe("deny");
    expect(await enter("what stands in src/note.txt?", false, 40, "full-access")).toBe("deny");
    expect(await enter("can you use 1,000 agents?", false, 40)).toBe("deny");
    // A page made more of it than the person said.
    expect(await enter("use 12 agents for this", true, 400)).toBe("deny");
  });

  it("whoever was not let start is not counted, and is no reason for a question", async () => {
    let yes = false;
    const { gate, cards } = chat("default", {
      asked: false,
      message: "look at my page",
      io: {
        confirm: async (card) => {
          cards.push(card);
          if (!yes) card.reportDecline?.("denied", "smaller please");
          return yes;
        },
      },
    });
    await gate(teamOf(8));
    yes = true;
    await gate(teamOf(3));
    expect(cards.map(({ yes: card }) => card?.title)).toEqual([
      "let 8 agents work on this",
      "let 3 agents work on this",
    ]);
  });

  it("agents of the turns that Omega sends itself add up until the person writes", async () => {
    const { gate, cards, swarm } = chat("full-access");
    for (let turn = 0; turn < 3; turn += 1) {
      if (turn > 0) swarm.messageBegan("");
      await gate(teamOf(5));
    }
    expect(cards.map(({ yes }) => yes?.title)).toEqual([
      "start 5 more agents for this, 30 in all at most",
    ]);
    swarm.messageBegan("and the tests");
    await gate(teamOf(5));
    expect(cards).toHaveLength(1);
  });

  it("does not say that agents have begun which still wait", async () => {
    const { gate, cards, swarm } = chat("full-access");
    const { annotations } = createBackgroundTaskTool(async () => ({ ok: true }) as never);
    const one = (index: number) => ({
      ...request("start_background_task", { task: `look ${index}` }),
      annotations: annotations!,
    });
    for (let index = 0; index < FEW_AGENTS; index += 1) {
      const call = one(index);
      await gate(call);
      swarm.watch({
        kind: "lane",
        at: index,
        id: `bg-${index}`,
        role: "researcher",
        task: "look",
        by: "omega",
      });
      swarm.decided(call.callId, false);
    }
    swarm.watch({ kind: "lane-turn", at: 20, id: "bg-0" });
    await gate(one(10));
    expect(cards[0]!.yes?.because).toMatch(
      /^10 are started or wait for their turn, and 20 agents may cost about \$/u,
    );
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
      "the cost of 200 agents is not known for this model",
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

describe("onlySome threshold (Point 10 / #19.4)", () => {
  it('omits "start with 10 first" for 12 and 20 agents, and offers it from 21 agents upward', () => {
    expect(OFFER_ONLY_SOME_FROM).toBe(21);
    const ask = (count: number) => swarmQuestion(teamOf(count), new SwarmOfChat(opus));
    expect(ask(12)?.yes.title).toContain("12 agents");
    expect(ask(12)?.yes.onlySome).toBeUndefined();
    expect(ask(20)?.yes.onlySome).toBeUndefined();
    expect(ask(21)?.yes.onlySome).toBe("start with 10 first");
  });
});
