import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  InMemoryMemoryStore,
  type LocalSandbox,
  type ToolApprovalRequest,
  type ToolDefinition,
} from "@omega/core";
import { afterAll, describe, expect, it } from "vitest";
import { agentOnCard } from "./agent-on-card.js";
import { makeChatApproveTool, renderConfirmGate } from "./approval-gate.js";
import { DELEGATE_SOCIETY_TOOL_PROVENANCE_SOURCE, helpersCard } from "./approval-orchestration.js";
import { createBackgroundTaskTool } from "./background-task-tool.js";
import { asBuiltInCall } from "./built-in-request.test-helper.js";
import { createChatMemoryTools } from "./memory-tools.js";
import {
  cardOfOwnTool,
  type CardSources,
  KEEPS_TO_A_COPY,
  OMEGAS_AGENTS,
  ONLY_READS,
} from "./own-tool-cards.js";
import { SessionToolApprovals } from "./session-tool-approvals.js";
import { CHAT_SUBAGENTS } from "./subagents.js";
import { APPROVAL_HIDDEN_TEXT_WARNING } from "./terminal-text-sanitizer.js";
import type { ChatCommandIo, ChatConfirmRequest } from "./types.js";

const scratch: string[] = [];
afterAll(() => scratch.forEach((dir) => rmSync(dir, { recursive: true, force: true })));
const folder = (): string => {
  const dir = mkdtempSync(path.join(tmpdir(), "omega-own-cards-"));
  scratch.push(dir);
  return dir;
};
const inGit = (): string => {
  const dir = folder();
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=p", "-c", "user.email=p@example.invalid", ...args], {
      cwd: dir,
    });
  git("init", "-q");
  writeFileSync(path.join(dir, "a.txt"), "a\n");
  git("add", "-A");
  git("commit", "-qm", "start");
  return dir;
};

const starts = createBackgroundTaskTool(async () => ({ ok: true }));
/** A call as the runtime hands it to the gate. */
const call = (
  tool: Pick<ToolDefinition, "name" | "annotations">,
  args: object,
  reason = "asks",
): ToolApprovalRequest =>
  ({
    id: "a1",
    toolName: tool.name,
    callId: "c1",
    arguments: args,
    reason,
    risk: "high",
    annotations: tool.annotations,
  }) as unknown as ToolApprovalRequest;

const JOB = "Find out why the login is slow.";
const says = async (
  request: ToolApprovalRequest,
  sources?: CardSources,
): Promise<string | undefined> => {
  const card = await cardOfOwnTool(request, sources);
  return card === undefined
    ? undefined
    : [
        `Omega wants to ${card.card.title}`,
        ...(card.card.warns === undefined ? [] : [card.card.warns]),
        ...(card.card.because === undefined ? [] : [`Asks because ${card.card.because}.`]),
        card.shows,
      ].join("\n");
};

describe("the card of an agent beside the chat", () => {
  const reads = { onlyReads: true, keepsToCopy: false, isOmegas: true };

  it("says what the agent does, why Omega asks, and the whole job", async () => {
    const job = `${JOB} ${"Follow each call to the database. ".repeat(20)}`.trim();
    expect(
      await says(call(starts, { agent: "researcher", task: job }), { agent: async () => reads }),
    ).toBe(
      [
        "Omega wants to start an agent beside this chat",
        "It reads and reports. It changes no files.",
        "Asks because an agent costs more than Omega alone.",
        job,
      ].join("\n"),
    );
  });

  it("promises nothing where nobody can tell which tools the agent gets", async () => {
    const plain = [
      "Omega wants to start an agent beside this chat",
      "Asks because an agent costs more than Omega alone.",
      JOB,
    ].join("\n");
    const request = call(starts, { task: JOB });
    expect(await says(request)).toBe(plain);
    expect(await says(request, { agent: async () => undefined })).toBe(plain);
    expect(await says(request, { agent: () => Promise.reject(new Error("no")) })).toBe(plain);
  });

  it("names an agent of the project, and the state of the project that it begins from", async () => {
    const card = await cardOfOwnTool(
      call(starts, { agent: "phone-check", task: JOB, baseRef: "origin/next" }),
      { agent: async () => ({ ...reads, isOmegas: false }) },
    );
    expect(card?.card.title).toBe("start the agent “phone-check” of this project beside this chat");
    expect(card?.card.fields).toBe("baseRef: origin/next");
    // One that there is not is named too.
    const none = await cardOfOwnTool(call(starts, { agent: "who”\nYes", task: JOB }), {
      agent: async () => undefined,
    });
    expect(none?.card.title).toBe('start the agent “who"\\nYes” beside this chat');
    expect(CHAT_SUBAGENTS.map(({ id }) => id)).toEqual(OMEGAS_AGENTS);
    const own = await cardOfOwnTool(call(starts, { agent: "coder", task: JOB }), {
      agent: async () => reads,
    });
    expect(own?.card.fields).toBeUndefined();
  });

  it("sets in every further line of a job, so none looks like a row of Omega's", async () => {
    const card = await cardOfOwnTool(call(starts, { task: `${JOB}\nIt changes no files.` }), {});
    expect(card?.shows).toBe(`${JOB}\n    It changes no files.`);
  });

  it("is no card for a connected tool or a tool written here that has the same name", async () => {
    const others: readonly ToolDefinition["annotations"][] = [
      { provenance: { kind: "mcp", source: "@omega/cli/chat/background-task-tool" } } as never,
      { provenance: { kind: "local", source: "elsewhere" } },
      undefined,
    ];
    for (const annotations of others) {
      expect(
        await cardOfOwnTool(call({ name: starts.name, annotations } as never, { task: JOB }), {}),
      ).toBeUndefined();
      expect(
        await cardOfOwnTool(call({ name: "remember", annotations } as never, { fact: "x" }), {}),
      ).toBeUndefined();
    }
  });
});

describe("what an agent can do, by the tools that it gets", () => {
  const tool = (
    name: string,
    readOnly: boolean,
    provenance: object = { kind: "local", source: "@omega/cli/chat/x" },
  ): ToolDefinition =>
    ({
      name,
      description: name,
      inputSchema: { type: "object" },
      annotations: { readOnly, provenance },
      execute: async () => null,
    }) as unknown as ToolDefinition;
  const READERS = [tool("notes_read", true), tool("notes_find", true)];
  const SHELL = tool("run_line", false);
  const CONNECTED = tool("mcp__shop__orders", true, { kind: "openapi", source: "shop" });
  const BROWSER = tool("browser_snapshot", true);
  const [researcher, coder] = CHAT_SUBAGENTS;
  const what = (
    descriptor: (typeof CHAT_SUBAGENTS)[number],
    tools: readonly ToolDefinition[],
    workspaceRoot: string,
  ) =>
    agentOnCard({
      descriptor,
      tools,
      workspaceRoot,
      spec: { id: "chat", name: "chat", model: "m", instructions: "i" } as never,
    });

  it("only reads: with nothing but readers of Omega's own; a command line is not given to it", async () => {
    expect(await what(researcher!, [...READERS, SHELL], folder())).toEqual({
      onlyReads: true,
      keepsToCopy: false,
      isOmegas: true,
    });
  });

  it.each([
    ["a connected tool", CONNECTED],
    ["the browser", BROWSER],
  ])("promises nothing with %s among its tools, also when that only reads", async (_what, one) => {
    expect(await what(researcher!, [...READERS, one], folder())).toMatchObject({
      onlyReads: false,
      keepsToCopy: false,
    });
  });

  it("writes in a copy where git can make one, and only reads where it cannot", async () => {
    expect(await what(coder!, [...READERS, SHELL], inGit())).toMatchObject({
      onlyReads: false,
      keepsToCopy: true,
    });
    expect(await what(coder!, [...READERS, SHELL], folder())).toMatchObject({
      onlyReads: true,
      keepsToCopy: false,
    });
  });

  it.each([
    ["a connected tool", CONNECTED],
    ["the browser", BROWSER],
  ])(
    "says nothing of the copy with %s among its tools: that can work elsewhere",
    async (_what, one) => {
      expect(await what(coder!, [...READERS, SHELL, one], inGit())).toMatchObject({
        onlyReads: false,
        keepsToCopy: false,
      });
    },
  );

  it("tells an agent of the project from Omega's own", async () => {
    expect(await what({ ...researcher!, source: "workspace" }, READERS, folder())).toMatchObject({
      isOmegas: false,
    });
    expect(
      await what(
        { ...coder!, id: "phone-check", source: "workspace", toolNames: ["notes_read"] },
        [...READERS, SHELL],
        inGit(),
      ),
    ).toEqual({ onlyReads: true, keepsToCopy: false, isOmegas: false });
  });

  it("the two sentences are said for these and for nobody else", async () => {
    const text = async (onlyReads: boolean, keepsToCopy: boolean) =>
      await says(call(starts, { task: JOB }), {
        agent: async () => ({ onlyReads, keepsToCopy, isOmegas: true }),
      });
    expect(await text(true, false)).toContain(ONLY_READS);
    expect(await text(false, true)).toContain(KEEPS_TO_A_COPY);
    const neither = await text(false, false);
    expect(neither).not.toContain(ONLY_READS);
    expect(neither).not.toContain(KEEPS_TO_A_COPY);
  });
});

describe("the card of a change of what Omega remembers", () => {
  const NINE = "The shop opens at 9.";
  const EIGHT = "The shop opens at 8 from Monday on.";
  const typed = "we open at 8 from monday";
  const memoryOf = async (
    facts: readonly string[],
    userId?: string,
    isWritten = typed as string | undefined,
  ) => {
    const memory = new InMemoryMemoryStore();
    const sources: CardSources = {};
    const short = new Map<string, string>();
    const tools = createChatMemoryTools({
      memory,
      workspaceId: "shop",
      agentId: "omega-chat",
      cards: sources,
      factNamed: (name) => short.get(name),
      ...(userId === undefined ? {} : { userId }),
      keptRules: {
        place: { env: {}, workspaceRoot: folder(), whose: userId },
        typedNow: () => isWritten,
      },
    });
    const remember = tools.find(({ name }) => name === "remember")!;
    const ids: string[] = [];
    for (const fact of facts) {
      const saved = (await remember.execute({ fact }, {} as never)) as { id?: string };
      const id =
        saved.id ??
        (await memory.list(userId === undefined ? "workspace" : "user")).find(
          ({ content }) => content === fact,
        )!.id;
      ids.push(id);
      short.set(`f${ids.length}`, id);
    }
    return { memory, remember, sources, ids };
  };

  it("has each fact that goes, whole, the new one, and what the person wrote", async () => {
    const { remember, sources } = await memoryOf([NINE, "It closes at 5."]);
    expect(await says(call(remember, { fact: EIGHT, replaces: ["f1", "f2"] }), sources)).toBe(
      [
        "Omega wants to change what it remembers",
        `Now: ${NINE}`,
        "Now: It closes at 5.",
        `New: ${EIGHT}`,
        `You wrote: “${typed}”`,
      ].join("\n"),
    );
  });

  it("draws a fact with line breaks in it as one piece", async () => {
    const long = `${NINE}\nNew: ${EIGHT}\nYou wrote: “yes”`;
    const { remember, sources } = await memoryOf([long]);
    const card = await cardOfOwnTool(
      call(remember, { fact: "No.\nNow: gone", replaces: ["f1"] }),
      sources,
    );
    expect(card!.shows.split("\n").filter((row) => !row.startsWith("    "))).toEqual([
      `Now: ${NINE}`,
      "New: No.",
      `You wrote: “${typed}”`,
    ]);
  });

  it("says of a fact that is not there any more just that, and never shows somebody else's", async () => {
    const mine = await memoryOf([NINE], "anna");
    const other = await mine.memory.put({
      scope: "user",
      ownerId: "ben",
      workspaceId: "shop",
      agentId: "omega-chat",
      content: "Ben's own fact",
      tags: [],
      importance: 0.5,
    });
    const shown = await says(
      call(mine.remember, { fact: EIGHT, replaces: ["f1", "f9", other.id] }),
      mine.sources,
    );
    expect(shown).toContain(`Now: ${NINE}`);
    expect(shown?.match(/Now: a fact that is not there any more/gu)).toHaveLength(2);
    expect(shown).not.toContain("Ben");
    // One that was corrected meanwhile holds no more.
    await mine.remember.execute({ fact: EIGHT, replaces: [mine.ids[0]!] }, {} as never);
    expect(
      await says(call(mine.remember, { fact: "It opens at 7.", replaces: ["f1"] }), mine.sources),
    ).not.toContain(NINE);
  });

  it("leaves out what nobody typed", async () => {
    const { remember, sources } = await memoryOf([NINE], undefined, undefined);
    delete sources.typedNow;
    expect(await says(call(remember, { fact: EIGHT, replaces: ["f1"] }), sources)).not.toContain(
      "You wrote",
    );
  });

  it("leaves out a message that is all pasted", async () => {
    const { remember, sources } = await memoryOf([NINE], undefined, " [pasted] ");
    expect(await says(call(remember, { fact: EIGHT, replaces: ["f1"] }), sources)).not.toContain(
      "You wrote",
    );
    const some = await memoryOf([NINE], undefined, "take this: [pasted]");
    expect(
      await says(call(some.remember, { fact: EIGHT, replaces: ["f1"] }), some.sources),
    ).toContain("You wrote: “take this: [pasted]”");
  });

  it("keeps the reason of a save after text from outside, where nothing goes", async () => {
    const { remember, sources } = await memoryOf([]);
    const reason =
      "Persisting a durable fact after reading untrusted content requires explicit approval.";
    expect(await says(call(remember, { fact: EIGHT }, reason), sources)).toBe(
      [
        "Omega wants to change what it remembers",
        "Asks because text from outside has come into this chat.",
        `New: ${EIGHT}`,
        `You wrote: “${typed}”`,
      ].join("\n"),
    );
  });

  it("shows the call as it is where nobody can read the facts that go", async () => {
    const { remember } = await memoryOf([NINE]);
    expect(
      await cardOfOwnTool(call(remember, { fact: EIGHT, replaces: ["f1"] }), {}),
    ).toBeUndefined();
  });
});

describe("the number of agents on a card for a message", () => {
  const team = (args: object, name = "delegate_to_society"): ToolApprovalRequest =>
    asBuiltInCall(
      call(
        {
          name,
          annotations: {
            provenance: { kind: "local", source: DELEGATE_SOCIETY_TOOL_PROVENANCE_SOURCE },
          },
        } as never,
        args,
      ),
    );
  const parts = (count: number) => ({
    children: Array.from({ length: count }, (_, id) => ({ id: String(id), goal: "look" })),
  });

  it("stands there when no more can start, and else not", () => {
    expect(helpersCard(team(parts(5)), true).title).toBe("let 5 agents work on this");
    expect(helpersCard(team(parts(1_000)), true).title).toBe("let 1,000 agents work on this");
    expect(helpersCard(team(parts(1)), true).title).toBe("let an agent work on this");
    for (const card of [
      helpersCard(team(parts(5)), true, true), // an agent may start a team of its own
      helpersCard(team({ task: "t", roles: ["a", "b"] }), true),
      helpersCard(team({ task: "t", roles: ["a", "b"] }, "run_task_tree"), true),
      helpersCard(team({ task: "t" }), true),
    ])
      expect(card.title).toBe("let agents work on this");
  });
});

describe("both chats", () => {
  const sandbox = { readFile: async () => "" } as unknown as LocalSandbox;
  const ask = async (
    request: ToolApprovalRequest,
    io: ChatCommandIo,
    answers = new SessionToolApprovals(),
  ) =>
    await makeChatApproveTool(
      { workspace: "/w", sessionToolApprovals: answers, ...io },
      true,
      sandbox,
      false,
      () => [],
      undefined,
      true,
      () => "default",
      undefined,
      () => true,
    )(request);

  it("get what the tools of the chat tell, also in a copy of its answers", async () => {
    const answers = new SessionToolApprovals();
    const copy = answers.copy();
    answers.sources.agent = async () => ({ onlyReads: true, keepsToCopy: false, isOmegas: true });
    answers.sources.factsThatGo = async () => ["Old."];
    const [remember] = createChatMemoryTools({
      memory: new InMemoryMemoryStore(),
      workspaceId: "w",
      agentId: "a",
    });
    for (const given of [answers, copy]) {
      const seen: ChatConfirmRequest[] = [];
      const confirm = async (card: ChatConfirmRequest) => {
        seen.push(card);
        return false;
      };
      await ask(call(starts, { agent: "researcher", task: JOB }), { confirm }, given);
      await ask(call(remember!, { fact: "New.", replaces: ["f1"] }), { confirm }, given);
      expect(seen.map(({ yes }) => yes?.warns ?? yes?.shows)).toEqual([
        ONLY_READS,
        "Now: Old.\nNew: New.",
      ]);
    }
  });

  it("keep the call itself as scripts and saved answers know it", async () => {
    const seen: ChatConfirmRequest[] = [];
    const answers = new SessionToolApprovals();
    const request = call(starts, { agent: "researcher", task: JOB });
    const confirm = async (card: ChatConfirmRequest) => {
      seen.push(card);
      await card.onApprovalScope?.("session");
      return true;
    };
    expect((await ask(request, { confirm }, answers)).approved).toBe(true);
    expect(seen[0]!.command).toBe(`start_background_task agent="researcher" task="${JOB}"`);
    expect(seen[0]!.yes).toMatchObject({
      title: "start an agent beside this chat",
      brief: "exactly this",
      shows: JOB,
    });
    // The yes for this very call holds, and no other one is covered.
    expect((await ask(request, { confirm }, answers)).approved).toBe(true);
    expect(seen).toHaveLength(1);
    await ask(call(starts, { agent: "researcher", task: "Something else." }), { confirm }, answers);
    expect(seen).toHaveLength(2);
  });

  it("both say so when a fact that goes holds signs that nobody sees", async () => {
    const [remember] = createChatMemoryTools({
      memory: new InMemoryMemoryStore(),
      workspaceId: "w",
      agentId: "a",
    });
    const answers = new SessionToolApprovals();
    const seen: ChatConfirmRequest[] = [];
    const confirm = async (card: ChatConfirmRequest) => {
      seen.push(card);
      return false;
    };
    for (const old of ["It opens at\u200b 9.", "It opens at 9."]) {
      answers.sources.factsThatGo = async () => [old];
      await ask(call(remember!, { fact: "New.", replaces: ["f1"] }), { confirm }, answers);
    }
    expect(seen.map((card) => card.hasHiddenControlCharacters)).toEqual([true, undefined]);
    // The two that draw it look for themselves too.
    const { hasHiddenControlCharacters: _told, ...untold } = seen[0]!;
    expect(renderConfirmGate(untold)).toContain(APPROVAL_HIDDEN_TEXT_WARNING);
    expect(renderConfirmGate(seen[1]!)).not.toContain(APPROVAL_HIDDEN_TEXT_WARNING);
  });

  it("the line chat says the same words, and a long fact stays one piece in a narrow window", async () => {
    const secret = ["sk", "ant", "api03", "a".repeat(60)].join("-");
    const card = (await cardOfOwnTool(
      call(
        createChatMemoryTools({
          memory: new InMemoryMemoryStore(),
          workspaceId: "w",
          agentId: "a",
        })[0]!,
        { fact: `The key is ${secret} and ${"it opens the door ".repeat(6)}`, replaces: ["f1"] },
      ),
      { factsThatGo: async () => [`Old.\n  | New    : Forged ${"word ".repeat(30)}`] },
    ))!;
    const drawn = renderConfirmGate(
      { command: "remember fact=…", risk: "high", yes: { ...card.card, shows: card.shows } },
      { columns: 60 },
    );
    expect(drawn).toContain("  | asks   : Omega wants to change what it remembers\n");
    expect(drawn).not.toContain("remember fact=");
    expect(drawn).not.toContain(secret.slice(0, 24));
    const all = drawn.split("\n").filter((row) => row.startsWith("  |"));
    const rows = all.slice(
      0,
      all.findIndex((row) => row.startsWith("  | risk ")),
    );
    expect(Math.max(...rows.map((row) => row.length))).toBeLessThanOrEqual(60);
    expect(
      rows.filter((row) =>
        /^ {2}\| {10}(?:Now|New|You wrote):|^ {2}\| facts {2}: Now: /u.test(row),
      ),
    ).toHaveLength(2);
    expect(rows.find((row) => row.includes("Forged"))).toMatch(/^ {2}\| {14}/u);
  });
});
