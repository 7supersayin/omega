/**
 * Agents that are added to a swarm that writes, in a real git repository, as the chat and the person add them: each gets a git
 * worktree of its own, and its files come in with those of the others.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { ToolCall } from "@omega/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type MemberReply,
  openSwarmChat,
  type SwarmChat,
  textOf,
} from "./swarm-chat.test-helper.js";
import { tuiSocietyControlOf } from "./society-control.js";

type Options = Parameters<typeof openSwarmChat>[0];
type Member = NonNullable<Options["member"]>;

// A busy machine takes its time for so many git processes.
vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });

const WORDS = "use the new prices";
const call = (id: string, name: string, args: object): ToolCall =>
  ({ id, name, arguments: args }) as ToolCall;
/** A swarm in which each agent writes one file. */
const swarmThatWrites = (id: string, task: string, ...files: readonly string[]): ToolCall =>
  call(id, "delegate_to_society", {
    task,
    children: files.map((file) => ({ goal: `build ${file}`, files: [file] })),
  });
const end = (...files: readonly string[]): string[] => files.map((file) => `end: ${file}`);

/** Each agent says where it is, writes its file, and ends when the test lets it. */
const builds: Member = (request, goal): MemberReply | undefined => {
  const file = /^(?:build|extend) (\S+)/u.exec(goal)?.[1];
  if (file === undefined) return undefined;
  const isMore = goal.startsWith("extend");
  const results = request.messages.filter(({ role }) => role === "tool");
  const step = (name: string, args: object): MemberReply => ({
    content: "",
    toolCalls: [call(`${name}-${file}-${results.length}`, name, args)],
  });
  const canRun = request.tools.some(({ name }) => name === "shell");
  if (results.length === 0)
    return canRun
      ? step("shell", { command: "pwd && ls src" })
      : step("file_read", { path: "src/a.js" });
  if (results.length === 1)
    return isMore
      ? step("file_read", { path: file })
      : step("file_write", { path: file, content: `// ${file}\n` });
  if (results.length === 2 && isMore) {
    const isThere = JSON.stringify(results[1]).includes(`// ${file}`);
    return step("file_write", {
      path: file,
      content: `// ${file}\n// ${isThere ? "more" : "alone"}\n`,
    });
  }
  return { content: `${file} is ready`, after: `end: ${isMore ? "more " : ""}${file}` };
};

describe("agents that join a swarm that writes", () => {
  let chat: SwarmChat;
  beforeEach(() => {
    vi.stubEnv("GIT_CONFIG_GLOBAL", "/dev/null");
  });
  afterEach(async () => {
    await chat.close();
  });
  const git = (...args: string[]): string =>
    execFileSync("git", ["-C", chat.workspace, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  const branches = (): string[] =>
    git("for-each-ref", "--format=%(refname:short)", "refs/heads/omega/chat/")
      .split("\n")
      .filter(Boolean);
  const worktrees = (): number => git("worktree", "list").split("\n").length;
  const type = (line: string): unknown =>
    (
      chat.controller as unknown as {
        readonly swarmLive: { take: (line: string, isAnswering: boolean) => unknown };
      }
    ).swarmLive.take(line, chat.status.busy === true);
  const said = (): string => chat.messages.map(({ text }) => text).join("\n");
  const atEnd = (...files: readonly string[]): boolean =>
    end(...files).every((one) => chat.atWork(one));
  const inFolder = (file: string): string | undefined =>
    existsSync(path.join(chat.workspace, file))
      ? readFileSync(path.join(chat.workspace, file), "utf8")
      : undefined;
  /** What the agent of `goal` was sent last: the others are told of its file too. */
  const read = (goal: string): string =>
    textOf(
      chat.model.agents
        .filter((request) => textOf(request).includes(`Assigned society subtask:\n${goal}\n`))
        .at(-1)!,
    );

  const toolsOf = (goal: string): string[] =>
    chat.model.agents
      .find((request) => textOf(request).includes(`Assigned society subtask:\n${goal}\n`))!
      .tools.map(({ name }) => name);

  const open = async (options: Partial<Options> & { readonly isRepository?: false }) => {
    chat = await openSwarmChat({ replies: [], member: builds, onCard: () => "once", ...options });
    if (options.isRepository === false) return;
    writeFileSync(path.join(chat.workspace, ".gitignore"), ".omega\n");
    git("init", "-q", "-b", "main");
    git("config", "user.name", "Person");
    git("config", "user.email", "person@example.invalid");
    git("add", "-A");
    git("commit", "-qm", "first");
  };
  const CART = ["src/cart.js", "src/tax.js"] as const;
  const started = [
    { calls: [swarmThatWrites("call-1", "build the shop", ...CART)] },
    { text: "A swarm builds it." },
  ];

  it("work in worktrees of their own beside the first ones, and all files come in together after one question", async () => {
    await open({
      replies: [
        ...started,
        {
          calls: [
            call("add-1", "add_swarm_agents", {
              agents: ["src/mail.js", "src/shop.js"].map((file) => ({
                task: `build ${file}`,
                files: [file],
                role: "backend",
              })),
            }),
          ],
        },
        { text: "Two more write." },
        { text: "All of it is there." },
      ],
    });
    chat.send("build the shop with a swarm");
    await chat.until(() => atEnd(...CART) && chat.status.busy === false, 60_000);
    expect(worktrees()).toBe(3);

    // The chat's own model adds two, and the person adds one with a command.
    chat.send("add two agents for the mail and the shop page");
    await chat.until(() => atEnd("src/mail.js", "src/shop.js"), 60_000);
    // What the model reads names the two ways to change a swarm that works, and both are there for it.
    const lead = chat.model.chat.at(-1)!;
    expect(textOf(lead)).toContain("`add_swarm_agents` with the new parts");
    expect(textOf(lead)).toContain("`steer_swarm` for a new course");
    expect(textOf(lead)).not.toMatch(/They run no commands|Parallel writers cannot ask/u);
    const offered = lead.tools.map(({ name }) => name);
    expect(offered).toEqual(expect.arrayContaining(["steer_swarm", "add_swarm_agents"]));
    const about = lead.tools.find(({ name }) => name === "delegate_to_society")!.description;
    expect(about).toContain("each works in a git worktree of its own");
    expect(type("/swarm add build src/help.js files: src/help.js")).toEqual({});
    await chat.until(() => said().includes("1 agent joins swarm-1. It has 5 agents now"), 60_000);
    await chat.until(() => atEnd("src/help.js"), 60_000);

    // All five are at work at the same time, although the swarm began with two, and each one is alone where it is.
    const all = [...CART, "src/mail.js", "src/shop.js", "src/help.js"];
    expect(atEnd(...all)).toBe(true);
    expect([worktrees(), branches().length]).toEqual([6, 5]);
    const places = all.map(
      (file) => /[^\s"\\]*omega-chat-worktrees[^\s"\\]*/u.exec(read(`build ${file}`))?.[0],
    );
    expect(new Set(places).size).toBe(5);
    expect(places).not.toContain(undefined);
    for (const file of all.slice(2)) {
      expect(read(`build ${file}`)).toContain("send_message");
      expect(read(`build ${file}`)).not.toContain("You cannot run commands");
    }
    // The folder of the person has nothing of it, and the board has one swarm of five.
    expect(all.map(inFolder)).toEqual(all.map(() => undefined));
    expect(git("status", "--porcelain")).toBe("");
    expect(chat.jobs()).toHaveLength(1);
    expect(chat.jobs()[0]!.numbers).toMatchObject({ all: 5, working: 5 });

    // What is said to the swarm reaches those that joined too.
    type(`/swarm steer ${WORDS}`);
    expect(said()).toContain("swarm-1 changes direction: 5 agents read this at the next step.");
    const asked = chat.asked.length;
    chat.release(...end(...all));
    await chat.until(() => chat.answers().includes("All of it is there."), 90_000);
    for (const file of all) expect(read(`build ${file}`)).toContain(WORDS);
    expect(all.map(inFolder)).toEqual(all.map((file) => `// ${file}\n`));
    expect(chat.asked.length - asked).toBe(1);
    const told = textOf(chat.model.chat.at(-1)!);
    expect(told).toMatch(/"inTheFolder":5/u);
    expect(told).toMatch(/"merged":5/u);
    expect(told).not.toContain("joinedLater");
    expect(chat.jobs()[0]!.numbers).toMatchObject({ all: 5, done: 5, failed: 0 });
    // Nothing is left behind in the repository.
    expect([worktrees(), branches()]).toEqual([1, []]);
  });

  it("join the swarm that is named, whose files are then kept from every other swarm", async () => {
    const LANGUAGES = ["src/de.js", "src/fr.js"] as const;
    await open({
      replies: [
        ...started,
        { calls: [swarmThatWrites("call-2", "build the languages", ...LANGUAGES)] },
        { text: "Two swarms work." },
      ],
    });
    chat.send("build the shop with a swarm");
    await chat.until(() => atEnd(...CART) && chat.status.busy === false, 60_000);
    chat.send("another swarm for the languages");
    await chat.until(() => atEnd(...LANGUAGES) && chat.status.busy === false, 60_000);
    // Without a name it would be the newest one.
    type("/swarm add swarm-1 build src/mail.js files: src/mail.js");
    await chat.until(() => said().includes("1 agent joins swarm-1. It has 3 agents now"), 60_000);
    await chat.until(() => atEnd("src/mail.js"), 60_000);
    expect(chat.jobs().map(({ numbers }) => numbers.all)).toEqual([3, 2]);
    type("/swarm add swarm-2 build src/mail.js files: src/mail.js");
    await chat.until(() => /is already writing src\/mail\.js/u.test(said()), 60_000);
    expect(chat.jobs().map(({ numbers }) => numbers.all)).toEqual([3, 2]);
    chat.release(...end(...CART, "src/mail.js"));
    await chat.until(() => inFolder("src/mail.js") !== undefined, 60_000);
    // The other swarm goes on, and has got nothing of it.
    expect(atEnd(...LANGUAGES)).toBe(true);
    expect(LANGUAGES.map(inFolder)).toEqual([undefined, undefined]);
    chat.release(...end(...LANGUAGES));
    await chat.until(() => LANGUAGES.every((file) => inFolder(file) !== undefined), 60_000);
  });

  it("go on from what an agent that is done has made of the same file, and leave the file of one that writes alone", async () => {
    await open({ replies: [...started, { text: "All of it is there." }] });
    chat.send("build the shop with a swarm");
    await chat.until(() => atEnd(...CART) && chat.status.busy === false, 60_000);
    type("/swarm add extend src/cart.js files: src/cart.js");
    await chat.until(() => said().includes("is written by another agent of swarm-1"));
    chat.release(...end("src/cart.js"));
    await chat.until(() => chat.jobs()[0]!.numbers.done === 1, 60_000);
    type("/swarm add extend src/cart.js files: src/cart.js");
    await chat.until(() => chat.atWork("end: more src/cart.js"), 60_000);
    chat.release("end: more src/cart.js", ...end("src/tax.js"));
    await chat.until(() => chat.answers().includes("All of it is there."), 90_000);
    expect(inFolder("src/cart.js")).toBe("// src/cart.js\n// more\n");
    const told = textOf(chat.model.chat.at(-1)!);
    expect(told).toMatch(/"merged":3/u);
    expect(told).not.toContain('"conflicts"');
    expect(branches()).toEqual([]);
  });

  it("only read when they name no file, whatever their role is called", async () => {
    await open({
      replies: [
        ...started,
        {
          calls: [
            call("add-1", "add_swarm_agents", {
              agents: [
                { task: "look at the prices", role: "backend" },
                { task: "look at the texts", role: "implement" },
                { task: "look at the whole", role: "review" },
              ],
            }),
          ],
        },
        { text: "Three more look at it." },
        { text: "All of it is there." },
      ],
    });
    const looks = ["look at the prices", "look at the texts", "look at the whole"];
    chat.send("build the shop with a swarm");
    await chat.until(() => atEnd(...CART) && chat.status.busy === false, 60_000);
    chat.send("add three that look at it");
    await chat.until(() => looks.every((goal) => chat.atWork(goal)), 60_000);
    expect(chat.jobs().map(({ numbers }) => numbers.all)).toEqual([5]);
    for (const goal of looks) {
      const request = chat.model.agents.find((one) =>
        textOf(one).includes(`Assigned society subtask:\n${goal}\n`),
      )!;
      const tools = request.tools.map(({ name }) => name);
      expect(tools).toContain("send_message");
      for (const name of ["file_write", "edit_file", "shell"]) expect(tools).not.toContain(name);
    }
    expect(worktrees()).toBe(3);
    chat.release(...looks, ...end(...CART));
    await chat.until(() => chat.answers().includes("All of it is there."), 90_000);
    expect(textOf(chat.model.chat.at(-1)!)).toMatch(/"inTheFolder":2/u);
  });

  it("are stopped alone like the first ones", async () => {
    await open({ replies: [...started, { text: "The rest is there." }] });
    chat.send("build the shop with a swarm");
    await chat.until(() => atEnd(...CART) && chat.status.busy === false, 60_000);
    type("/swarm add build src/mail.js files: src/mail.js");
    await chat.until(() => atEnd("src/mail.js"), 60_000);
    const mail = () =>
      [...chat.boards.newest!.current()].find(({ task }) => task?.includes("src/mail.js"))!;
    expect(tuiSocietyControlOf(chat.controller)!.stop(mail().taskId!)).toBe(true);
    await chat.until(() => !chat.atWork("end: src/mail.js"), 60_000);
    expect(atEnd(...CART)).toBe(true);
    chat.release(...end(...CART));
    await chat.until(() => chat.answers().includes("The rest is there."), 90_000);
    expect(CART.map(inFolder)).toEqual(CART.map((file) => `// ${file}\n`));
    expect(inFolder("src/mail.js")).toBeUndefined();
  });

  it("have a worktree, commands and messages too when the swarm began with one agent that writes", async () => {
    await open({
      replies: [
        {
          calls: [
            call("call-1", "delegate_to_society", {
              task: "build the shop",
              children: [
                { goal: "build src/cart.js", files: ["src/cart.js"] },
                { goal: "look at the prices" },
              ],
            }),
          ],
        },
        { text: "A swarm builds it." },
        { text: "All of it is there." },
      ],
    });
    chat.send("build the cart, and let another one look at the prices");
    await chat.until(() => atEnd("src/cart.js") && chat.atWork("look at the prices"), 60_000);
    // Nobody is in the way of the one that writes: it has the copy for itself.
    expect(worktrees()).toBe(1);
    type("/swarm add build src/mail.js files: src/mail.js");
    await chat.until(() => atEnd("src/mail.js"), 60_000);
    expect(worktrees()).toBe(2);
    expect(read("build src/mail.js")).toContain("omega-chat-worktrees");
    // Whoever is told to agree with the others by messages has a way to do it, and so have the others.
    for (const goal of ["build src/cart.js", "build src/mail.js", "look at the prices"])
      expect(toolsOf(goal)).toEqual(expect.arrayContaining(["send_message", "read_messages"]));
    chat.release("look at the prices", ...end("src/cart.js", "src/mail.js"));
    await chat.until(() => chat.answers().includes("All of it is there."), 90_000);
    expect([inFolder("src/cart.js"), inFolder("src/mail.js")]).toEqual([
      "// src/cart.js\n",
      "// src/mail.js\n",
    ]);
    expect([worktrees(), branches()]).toEqual([1, []]);
  });

  it("that write have worktrees also when the swarm only reads, and their files come in with its answer", async () => {
    const looks = ["look at the prices", "look at the texts"];
    await open({
      replies: [
        {
          calls: [
            call("call-1", "delegate_to_society", {
              task: "look at the shop",
              children: looks.map((goal) => ({ goal })),
            }),
          ],
        },
        { text: "A swarm looks at it." },
        {
          calls: [
            call("add-1", "add_swarm_agents", {
              agents: CART.map((file) => ({ task: `build ${file}`, files: [file] })),
            }),
          ],
        },
        { text: "Two write now." },
        { text: "All of it is there." },
      ],
    });
    chat.send("look at the shop with a swarm");
    await chat.until(() => looks.every((goal) => chat.atWork(goal)) && !chat.status.busy, 60_000);
    chat.send("add two that build the cart and the taxes");
    await chat.until(() => atEnd(...CART), 60_000);
    expect(worktrees()).toBe(3);
    for (const file of CART) {
      expect(read(`build ${file}`)).toContain("omega-chat-worktrees");
      expect(toolsOf(`build ${file}`)).toEqual(expect.arrayContaining(["shell", "send_message"]));
    }
    expect(chat.jobs().map(({ numbers }) => numbers.all)).toEqual([4]);
    chat.release(...looks, ...end(...CART));
    await chat.until(() => chat.answers().includes("All of it is there."), 90_000);
    expect(CART.map(inFolder)).toEqual(CART.map((file) => `// ${file}\n`));
    expect([worktrees(), branches()]).toEqual([1, []]);
  });

  it("go on in the shared copy with a file whose agent is done", async () => {
    await open({ isRepository: false, replies: [...started, { text: "All of it is there." }] });
    chat.send("build the shop with a swarm");
    await chat.until(() => atEnd(...CART) && chat.status.busy === false, 60_000);
    chat.release(...end("src/cart.js"));
    await chat.until(() => chat.jobs()[0]!.numbers.done === 1, 60_000);
    type("/swarm add extend src/cart.js files: src/cart.js");
    await chat.until(() => chat.atWork("end: more src/cart.js"), 60_000);
    chat.release("end: more src/cart.js", ...end("src/tax.js"));
    await chat.until(() => chat.answers().includes("All of it is there."), 90_000);
    expect(inFolder("src/cart.js")).toBe("// src/cart.js\n// more\n");
  });

  it("share the copy of the first ones where there is no repository", async () => {
    await open({ isRepository: false, replies: [...started, { text: "All of it is there." }] });
    chat.send("build the shop with a swarm");
    await chat.until(() => atEnd(...CART) && chat.status.busy === false, 60_000);
    type("/swarm add build src/mail.js files: src/mail.js");
    await chat.until(() => atEnd("src/mail.js"), 60_000);
    expect(read("build src/mail.js")).toContain("You cannot run commands");
    chat.release(...end(...CART, "src/mail.js"));
    await chat.until(() => chat.answers().includes("All of it is there."), 90_000);
    expect(inFolder("src/mail.js")).toBe("// src/mail.js\n");
    expect(textOf(chat.model.chat.at(-1)!)).toMatch(/"inTheFolder":3/u);
  });
});
