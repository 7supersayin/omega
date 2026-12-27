import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { LocalSandbox, withBuiltInToolIdentity, type ToolApprovalRequest } from "@omega/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeChatApproveTool } from "./approval-gate.js";
import { DELEGATE_SOCIETY_TOOL_PROVENANCE_SOURCE } from "./approval-orchestration.js";
import type { ChatPermissionMode } from "./operator-state.js";
import { SwarmOfChat } from "./swarm-of-chat.js";
import { agentsOfCall, costReason, FEW_AGENTS } from "./swarm-question.js";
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
  { asked = true, trusted = true, yes = true, io = {} as Partial<ChatCommandIo> } = {},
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
    "at the level %s one question says how many, how many at once and about what it costs",
    async (mode) => {
      const { gate, cards } = chat(mode);
      expect((await gate(teamOf(200))).approved).toBe(true);
      expect(cards).toHaveLength(1);
      expect(cards[0]!.yes).toMatchObject({
        title: "start 200 agents for this, 32 at the same time",
        because: expect.stringMatching(/^200 agents may cost about \$\d+ to \$\d+$/u) as string,
      });
      expect(cards[0]!.grants).toEqual([]);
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
    expect(answer.reason).toMatch(/No agent has begun/u);
    expect(swarm.isAllowed(6)).toBe(false);
  });

  it("a yes counts for the message up to its number, and small calls add up", async () => {
    const { gate, cards, swarm } = chat("full-access");
    await gate(teamOf(3));
    expect(cards).toHaveLength(0);
    await gate(teamOf(3));
    expect(cards.map(({ yes }) => yes?.title)).toEqual([
      "start 3 more agents for this, all at the same time",
    ]);
    swarm.messageBegan("and the tests");
    await gate(teamOf(3));
    expect(cards).toHaveLength(1);
    await gate(teamOf(20));
    await gate(teamOf(20));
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

  it("agents in the background count one by one", async () => {
    const { gate, cards } = chat("full-access");
    for (let index = 0; index <= FEW_AGENTS; index += 1)
      await gate(
        request(
          "start_background_task",
          { agent: "researcher", task: `look ${index}` },
          "@omega/cli/chat/background-task-tool",
        ),
      );
    expect(cards.map(({ yes }) => yes?.title)).toEqual(["start one more agent for this"]);
  });

  it("of a plan it says the most that can start", () => {
    const width = (parts: number): number => parts;
    expect(
      agentsOfCall(
        request("run_task_tree", { task: "x", route: "elastic", maxMembers: 200 }),
        width,
      ),
    ).toEqual({ agents: 200, isMost: true, atOnce: 3 });
    expect(agentsOfCall(request("run_task_tree", { task: "x" }), width)).toBeUndefined();
    expect(agentsOfCall(request("file_read", { path: "x" }), width)).toBeUndefined();
    // A tool of somebody else with the same name is none of Omega's.
    expect(
      agentsOfCall(
        { toolName: "delegate_to_society", arguments: { children: [{ goal: "x" }] } } as never,
        width,
      ),
    ).toBeUndefined();
  });

  it("a plan is asked about once, with its limit called a limit", async () => {
    const { gate, cards } = chat("full-access");
    const args = { task: "x", route: "elastic", maxMembers: 200 };
    await gate(request("run_task_tree", args));
    await gate(request("drive_task_tree", { latest: true, ...args }));
    expect(cards.map(({ yes }) => yes)).toMatchObject([
      {
        title: "split this up for agents, 200 at most, 3 at the same time",
        because: expect.stringMatching(
          /^how many start is only known once it is split, and 200 agents may cost about \$/u,
        ) as string,
      },
    ]);
  });

  it("where nobody can answer all goes on as before", async () => {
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
    expect(approvalEnterDefault({ ...(card as object), fromLocalGate: false } as never)).toBe(
      "deny",
    );
    expect(
      approvalEnterDefault({ ...(card as object), hasHiddenControlCharacters: true } as never),
    ).toBe("deny");
    expect(approvalEnterDefault({ ...(card as object), yes: {} } as never)).toBe("deny");
  });
});

describe("about what it costs", () => {
  it("names money only where a price is known", () => {
    expect(
      costReason(200, { costOf: () => ({ unpricedReason: CHAT_PLAN_BILLED_REASON }) }, undefined),
    ).toBe("200 agents may use about 15 million to 100 million tokens of your plan");
    expect(costReason(200, undefined, undefined)).toBe(
      "200 agents may use about 15 million to 100 million tokens, and Omega does not know what they cost",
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
