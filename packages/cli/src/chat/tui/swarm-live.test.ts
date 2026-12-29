/**
 * Swarms that can be spoken to and can grow while they work, in the full-screen chat. The model is a script and its agents wait at
 * gates, so a test sees what an agent reads before the swarm is done.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type { ToolCall } from "@omega/core";
import { afterEach, describe, expect, it } from "vitest";
import {
  type MemberReply,
  openSwarmChat,
  type SwarmChat,
  swarmCall,
  textOf,
} from "./swarm-chat.test-helper.js";
import { tuiSocietyControlOf } from "./society-control.js";

const CHECKOUT = ["read cart.js", "read tax.js"] as const;
const LANGUAGES = ["look at german", "look at french"] as const;
const WORDS = "look at the discount too";

/** What the screen has of the swarms, without the module that makes it. */
interface Live {
  readonly take: (line: string, isAnswering: boolean) => { readonly send?: string } | undefined;
  readonly whom: (text: string) => string | undefined;
  readonly hears: (text: string) => void;
  readonly holdsAnswer: () => boolean;
}
const call = (id: string, name: string, args: object): ToolCall =>
  ({ id, name, arguments: args }) as ToolCall;

describe("a swarm that works", () => {
  let chat: SwarmChat | undefined;
  afterEach(async () => {
    await chat?.close();
    chat = undefined;
  });
  const live = (): Live => (chat!.controller as unknown as { readonly swarmLive: Live }).swarmLive;
  const type = (line: string): { readonly send?: string } | undefined =>
    live().take(line, chat!.status.busy === true);
  const said = (): string => chat!.messages.map(({ text }) => text).join("\n");
  const work = (...goals: readonly string[]): boolean => goals.every((goal) => chat!.atWork(goal));
  const requestsWith = (words: string) =>
    chat!.model.agents.filter((request) => textOf(request).includes(words));

  /** Each agent looks at a file first, so it has a next step at which it can read something. */
  const looksFirst = (
    request: Parameters<NonNullable<Parameters<typeof openSwarmChat>[0]["member"]>>[0],
    goal: string,
  ): MemberReply | undefined =>
    request.messages.some(({ role }) => role === "tool")
      ? undefined
      : {
          content: "",
          toolCalls: [{ id: `look-${goal}`, name: "file_read", arguments: { path: "src/a.js" } }],
          after: `first: ${goal}`,
        };
  const first = (...goals: readonly string[]) => goals.map((goal) => `first: ${goal}`);

  const openWith = async (
    more: Parameters<typeof openSwarmChat>[0]["replies"] = [],
    options: Partial<Parameters<typeof openSwarmChat>[0]> = {},
    calls: readonly ToolCall[] = [swarmCall("call-1", "make the checkout fast", CHECKOUT)],
  ) => {
    chat = await openSwarmChat({
      member: looksFirst,
      ...options,
      replies: [{ calls }, { text: "A swarm looks at it." }, ...more],
    });
    chat.send("use a swarm for the checkout");
  };

  it("reads what the model says to it at the next step, before it is done", async () => {
    await openWith([
      { calls: [call("steer-1", "steer_swarm", { message: WORDS })] },
      { text: "The swarm has the new direction." },
    ]);
    await chat!.until(() => work(...first(...CHECKOUT)) && chat!.status.busy === false);
    chat!.send("they should look at the discount too");
    await chat!.until(() => chat!.answers().includes("The swarm has the new direction."));
    // Nobody has made a step yet, and the chat did not wait for one.
    expect(requestsWith(WORDS)).toHaveLength(0);
    const tools = chat!.model.chat.at(-1)!.tools.map(({ name }) => name);
    expect(tools).toEqual(
      expect.arrayContaining(["steer_swarm", "add_swarm_agents", "delegate_to_society"]),
    );
    chat!.release(...first(...CHECKOUT));
    await chat!.until(() => work(...CHECKOUT));
    expect(requestsWith(WORDS)).toHaveLength(2);
    expect(chat!.jobs()[0]!.numbers).toMatchObject({ all: 2, working: 2, done: 0 });
    chat!.release(...CHECKOUT);
  }, 60_000);

  it("reads what the person types at the next step, and the row says who has read it", async () => {
    await openWith();
    await chat!.until(() => work(...first(...CHECKOUT)));
    expect(type(`/swarm steer ${WORDS}`)).toEqual({});
    expect(said()).toContain("swarm-1 changes direction: 2 agents read this at the next step.");
    chat!.release(...first(...CHECKOUT));
    await chat!.until(() => work(...CHECKOUT));
    expect(requestsWith(WORDS)).toHaveLength(2);
    await chat!.until(() => said().includes("swarm-1: 2 of 2 agents have read this."));
    // The page of the team shows it too.
    const feed = chat!.boards.newest!.feed.kept.filter(({ kind }) => kind === "said");
    expect(feed.map(({ text }) => text)).toEqual([WORDS, WORDS]);
    chat!.release(...CHECKOUT);
  }, 60_000);

  it("gives words for one agent to that one alone", async () => {
    await openWith();
    await chat!.until(() => work(...first(...CHECKOUT)));
    // As its row on the board says it; with the ending it would be the file.
    expect(type(`@Tax ${WORDS}`)).toEqual({});
    expect(type(`@tax.js ${WORDS}`)).toBeUndefined();
    expect(type("@src/a.js what is this")).toBeUndefined();
    expect(type("@nobody-here hello")).toBeUndefined();
    chat!.release(...first(...CHECKOUT));
    await chat!.until(() => work(...CHECKOUT));
    expect(requestsWith(WORDS)).toHaveLength(1);
    expect(textOf(requestsWith(WORDS)[0]!)).toContain("read tax.js");
    chat!.release(...CHECKOUT);
  }, 60_000);

  it("tells Omega what the person said to it, and the next question knows each swarm by its id", async () => {
    await openWith([{ text: "Yes." }, { text: "Both are done." }], { member: () => undefined });
    await chat!.until(() => work(...CHECKOUT) && chat!.status.busy === false);
    expect(type("/swarm steer use the new prices")).toEqual({});
    expect(type("/swarm new find missing texts")!.send).toContain("beside those that work now");
    chat!.send("is it going well");
    await chat!.until(() => chat!.answers().includes("Yes."));
    const asked = textOf(chat!.model.chat.at(-1)!);
    expect(asked).toMatch(/- swarm-1 .*running: 0\/2 done/u);
    expect(asked).toContain("A running swarm with an id can be changed at any time");
    chat!.release(...CHECKOUT);
    await chat!.until(() => chat!.answers().includes("Both are done."));
    expect(textOf(chat!.model.chat.at(-1)!)).toContain(
      '"thePersonSaidMeanwhile":["use the new prices"]',
    );
  }, 60_000);

  it("starts a second one while the answer is written, and the chat keeps no line that nobody typed", async () => {
    await openWith([], { member: () => undefined, onCard: () => "once" }, [
      {
        id: "call-1",
        name: "delegate_to_society",
        arguments: {
          task: "make the checkout fast",
          children: CHECKOUT.map((goal) => ({ goal, role: "implement" })),
        },
      },
    ]);
    await chat!.until(() => work(...CHECKOUT));
    expect(chat!.status.busy).toBe(true);
    chat!.model.add({ text: "Two run." });
    type("/swarm new look for missing texts in german and in french");
    await chat!.until(() => chat!.jobs().length === 2 || said().includes("No swarm was started"));
    expect(said()).not.toContain("No swarm was started");
    type("/swarm list");
    expect(said()).toMatch(/swarm-2 +look for missing texts/u);
    chat!.release(...CHECKOUT);
    await chat!.until(() => chat!.status.busy === false);
    const rows = chat!.model.chat.at(-1)!.messages.filter(({ role }) => role === "user");
    expect(rows.some(({ content }) => String(content).startsWith("Start another swarm"))).toBe(
      false,
    );
  }, 60_000);

  it("goes on once more with an agent that ended before it read what was said", async () => {
    await openWith([{ text: "Both are done." }], { member: () => undefined });
    await chat!.until(() => work(...CHECKOUT));
    // No step comes any more: each of them writes its result now.
    type(`/swarm steer swarm-1 ${WORDS}`);
    chat!.release(...CHECKOUT);
    await chat!.until(() => chat!.answers().includes("Both are done."));
    expect(requestsWith(WORDS)).toHaveLength(2);
    expect(textOf(requestsWith(WORDS)[0]!)).toContain("nothing is wrong there");
  }, 60_000);

  it("takes up agents that the model adds, and answers with what they found", async () => {
    await openWith(
      [
        {
          calls: [
            call("add-1", "add_swarm_agents", {
              swarmId: "swarm-1",
              agents: [{ task: "read mail.js", role: "backend" }],
            }),
          ],
        },
        { text: "One more has joined." },
        { text: "All three are done." },
      ],
      { onCard: () => "once" },
    );
    await chat!.until(() => work(...first(...CHECKOUT)) && chat!.status.busy === false);
    chat!.send("add an agent for the mail");
    await chat!.until(() => work("first: read mail.js"));
    // The same swarm on the board, not another one.
    expect(chat!.jobs()).toHaveLength(1);
    expect(chat!.jobs()[0]!.numbers).toMatchObject({ all: 3, working: 3 });
    chat!.release(...first(...CHECKOUT), ...CHECKOUT);
    await chat!.until(() => chat!.jobs()[0]!.numbers.done === 2);
    // The first two are done: the swarm goes on with the third.
    expect(chat!.jobs()[0]!.endedAt).toBeUndefined();
    chat!.release("first: read mail.js", "read mail.js");
    await chat!.until(() => chat!.answers().includes("All three are done."));
    const told = textOf(chat!.model.chat.at(-1)!);
    for (const goal of [...CHECKOUT, "read mail.js"])
      expect(told).toContain(`${goal}: read src/a.js`);
    expect(chat!.jobs()[0]!.numbers).toMatchObject({ all: 3, done: 3, failed: 0 });
  }, 60_000);

  it("takes up a hundred agents, a few at a time, and none of them is refused", async () => {
    await openWith([{ text: "All are done." }], {
      member: (_, goal) =>
        goal.startsWith("test level") ? { content: `${goal} works` } : undefined,
    });
    await chat!.until(() => work(...CHECKOUT));
    expect(type("/swarm add 100 test level by level")).toEqual({});
    await chat!.until(() => said().includes("100 agents join swarm-1. It has 102 agents now"));
    await chat!.until(() => chat!.jobs()[0]!.numbers.done === 100, 40_000);
    expect(chat!.jobs()).toHaveLength(1);
    expect(chat!.jobs()[0]!.numbers).toMatchObject({ all: 102, done: 100, working: 2, failed: 0 });
    chat!.release(...CHECKOUT);
    await chat!.until(() => chat!.answers().includes("All are done."));
    expect(textOf(chat!.model.chat.at(-1)!)).toContain('"agents":100');
  }, 90_000);

  it("does not keep a second swarm waiting when all places are taken", async () => {
    const forty = Array.from({ length: 40 }, (_, index) => `read file ${index + 1}`);
    const large = swarmCall("call-1", "read everything", forty);
    await openWith(
      [
        { calls: [swarmCall("call-2", "find missing texts", LANGUAGES)] },
        { text: "The second one works too." },
      ],
      { member: () => undefined, onCard: () => "once" },
      [{ ...large, arguments: { ...large.arguments, atOnce: 40 } }],
    );
    await chat!.until(() => chat!.model.open.size === 32 && chat!.status.busy === false);
    chat!.send("start another swarm for the languages");
    await chat!.until(() => chat!.answers().includes("The second one works too."));
    // One of it has begun although nobody of the large one has ended. Places that get free go to the small swarm first.
    const second = (): number => chat!.jobs()[1]?.numbers.working ?? 0;
    expect(second()).toBe(1);
    expect(chat!.jobs()[0]!.numbers).toMatchObject({ all: 40, working: 32, done: 0 });
    const [one] = forty.filter((goal) => chat!.atWork(goal));
    const [two] = forty.filter((goal) => chat!.atWork(goal) && goal !== one);
    chat!.release(one!, two!);
    await chat!.until(() => work(...LANGUAGES));
    const running = chat!.jobs().filter(({ endedAt }) => endedAt === undefined);
    expect(running.map(({ numbers }) => numbers.all)).toEqual([40, 2]);
    type("/swarm list");
    expect(said()).toMatch(/swarm-1 +read everything[^\n]*2 of 40 done/u);
    expect(said()).toMatch(/swarm-2 +find missing texts[^\n]*2 working · 0 of 2 done/u);
    chat!.release(...forty, ...LANGUAGES);
  }, 90_000);

  it("takes up agents that write, and their files come into the folder", async () => {
    const write = (file: string) => ({ task: `build ${file}`, files: [file] });
    await openWith(
      [
        {
          calls: [
            call("add-1", "add_swarm_agents", {
              agents: [write("src/mail.js"), write("src/shop.js")],
            }),
          ],
        },
        { text: "Two more write." },
        { calls: [call("add-2", "add_swarm_agents", { agents: [write("src/Mail.js")] })] },
        { text: "That file has its agent." },
        { text: "All of it is there." },
      ],
      {
        onCard: () => "once",
        member: (request, goal) => {
          const file = /^build (\S+)/u.exec(goal)?.[1];
          if (file === undefined) return undefined;
          return request.messages.some(({ role }) => role === "tool")
            ? { content: `${file} is built`, after: `end: ${file}` }
            : {
                content: "",
                toolCalls: [
                  {
                    id: `w-${file}`,
                    name: "file_write",
                    arguments: { path: file, content: `// ${file}\n` },
                  },
                ],
              };
        },
      },
    );
    await chat!.until(() => work(...CHECKOUT) && chat!.status.busy === false);
    chat!.send("add two agents that build the mail and the shop");
    await chat!.until(
      () => work("end: src/mail.js", "end: src/shop.js") && chat!.status.busy === false,
    );
    const inFolder = (file: string): boolean => existsSync(path.join(chat!.workspace, file));
    // They write in a copy: the person's folder has nothing of it yet.
    expect(inFolder("src/mail.js")).toBe(false);
    chat!.send("one more for the mail");
    await chat!.until(() => chat!.answers().includes("That file has its agent."));
    expect(textOf(chat!.model.chat.at(-1)!)).toContain("is written by another agent of swarm-1");
    chat!.release("end: src/mail.js", "end: src/shop.js");
    await chat!.until(() => inFolder("src/mail.js") && inFolder("src/shop.js"));
    expect(readFileSync(path.join(chat!.workspace, "src/mail.js"), "utf8")).toBe(
      "// src/mail.js\n",
    );
    chat!.release(...CHECKOUT);
    await chat!.until(() => chat!.answers().includes("All of it is there."));
    const told = textOf(chat!.model.chat.at(-1)!);
    expect(told).toContain("src/shop.js is built");
    expect(told).toMatch(/"inTheFolder":2/u);
    expect(chat!.jobs()).toHaveLength(1);
    expect(chat!.jobs()[0]!.numbers).toMatchObject({ all: 4, done: 4 });
  }, 60_000);

  it("one that joined and the first ones write to each other, and all of them hear the person", async () => {
    /** The next step of an agent, by how many tools it has used. */
    const step = (id: string, name: string, args: object, after?: string): MemberReply => ({
      content: "",
      toolCalls: [call(id, name, args)],
      ...(after === undefined ? {} : { after }),
    });
    const look = { path: "src/a.js" };
    const partOf = (request: Parameters<typeof textOf>[0]): string =>
      /"from":"(part-\d+)"/u.exec(textOf(request).replaceAll("\\", ""))?.[1] ?? "nobody";
    await openWith([{ text: "The prices are the new ones." }], {
      member: (request, goal) => {
        const used = request.messages.filter(({ role }) => role === "tool").length;
        if (goal === "read cart.js")
          return [
            step("cart-0", "file_read", look, "cart looks"),
            step("cart-1", "read_messages", {}),
            step("cart-2", "send_message", { to: partOf(request), message: "the cart takes them" }),
            { content: "cart is done", after: "cart ends" },
          ][used];
        if (goal === "read mail.js")
          return [
            step("mail-0", "send_message", { to: "all", message: "mail uses the new prices" }),
            step("mail-1", "file_read", look, "mail looks"),
            step("mail-2", "read_messages", {}),
            { content: "mail is done", after: "mail ends" },
          ][used];
        return undefined;
      },
    });
    await chat!.until(() => work("cart looks", "read tax.js"));
    type("/swarm add read mail.js");
    await chat!.until(() => work("mail looks"));
    type(`/swarm steer ${WORDS}`);

    // The first agent began before the new one was there, and hears of it, of its message and of the person.
    chat!.release("cart looks");
    await chat!.until(() => work("cart ends"));
    const last = (goal: string) =>
      textOf(
        chat!.model.agents
          .filter((one) => textOf(one).includes(`Assigned society subtask:\n${goal}`))
          .at(-1)!,
      );
    expect(last("read cart.js")).toContain("One more agent works with you now: part-3.");
    expect(last("read cart.js")).toContain("mail uses the new prices");
    expect(last("read cart.js")).toContain(WORDS);
    // Its answer reaches the one that joined.
    chat!.release("mail looks");
    await chat!.until(() => work("mail ends"));
    expect(last("read mail.js")).toContain("the cart takes them");
    expect(last("read mail.js")).toContain(WORDS);
    // Nobody is asked about a message, and the one that has not looked yet reads what the person said before it ends.
    expect(chat!.asked.filter(({ command }) => /message/u.test(command))).toEqual([]);
    chat!.release("cart ends", "mail ends", "read tax.js");
    await chat!.until(() => chat!.jobs()[0]!.endedAt !== undefined);
    expect(chat!.jobs()[0]!.numbers).toMatchObject({ all: 3, done: 3 });
    expect(last("read tax.js")).toContain(WORDS);
  }, 60_000);

  it("stops one that joined alone, and every one of them with the swarm", async () => {
    await openWith([{ text: "The others are done." }], { member: () => undefined });
    await chat!.until(() => work(...CHECKOUT));
    type("/swarm add read mail.js");
    type("/swarm add read search.js");
    await chat!.until(() =>
      said().includes("It has 4 agents now, and 4 can work at the same time."),
    );
    await chat!.until(() => work("read mail.js", "read search.js"));
    const helper = (goal: string) =>
      [...chat!.boards.newest!.current()].find(({ task }) => task === goal)!;
    expect(tuiSocietyControlOf(chat!.controller)!.stop(helper("read mail.js").taskId!)).toBe(true);
    await chat!.until(() => !chat!.atWork("read mail.js"));
    expect(work(...CHECKOUT, "read search.js")).toBe(true);
    await chat!.until(() => helper("read mail.js").end === "stopped");
    expect(helper("read mail.js").reason).toBe("you stopped it");
    // The background task that holds the swarm: Stop on its page ends it, with whoever joined.
    chat!.controller.cancelBackgroundTask?.(helper("read cart.js").beside!, true);
    await chat!.until(() => chat!.model.open.size === 0);
    await chat!.until(() => chat!.jobs()[0]!.endedAt !== undefined);
    expect(chat!.jobs()[0]!.numbers).toMatchObject({ all: 4, stopped: 4 });
  }, 60_000);

  it("spends no more than the limit of money allows, also with agents that joined", async () => {
    // Each request costs 0.0045 dollars with this model: the limit is reached after a few.
    const usage = { inputTokens: 30_000, outputTokens: 0 };
    let requests = 0;
    await openWith([{ text: "The limit is reached." }, { text: "The limit is reached." }], {
      hasMoneyLimit: true,
      args: ["--max-budget-usd", "0.07"],
      onCard: () => "once",
      member: (_, goal) => {
        if (!goal.startsWith("test level")) return undefined;
        requests += 1;
        return { content: `${goal} works`, usage };
      },
    });
    await chat!.until(() => work(...CHECKOUT));
    type("/swarm add 60 test level by level");
    await chat!.until(() =>
      said().includes("60 agents join swarm-1. It has 62 agents now, and 4 can work"),
    );
    chat!.release(...CHECKOUT);
    await chat!.until(() => chat!.jobs()[0]!.endedAt !== undefined);
    // Not one of them goes beyond it.
    expect(requests).toBeGreaterThan(0);
    expect(requests * 0.0045).toBeLessThanOrEqual(0.07);
    expect(
      chat!.jobs()[0]!.numbers.failed + chat!.jobs()[0]!.numbers.stopped,
    ).toBeGreaterThanOrEqual(45);
  }, 60_000);

  it("asks before the model adds many, and nobody joins after a no", async () => {
    await openWith(
      [
        {
          calls: [
            call("add-1", "add_swarm_agents", { agents: [{ task: "test the levels", count: 30 }] }),
          ],
        },
        { text: "Then not." },
      ],
      {
        member: () => undefined,
        onCard: (card) => (/30/u.test(card.yes?.title ?? "") ? "deny" : "once"),
      },
    );
    await chat!.until(() => work(...CHECKOUT) && chat!.status.busy === false);
    chat!.send("what else could be tested");
    await chat!.until(() => chat!.answers().includes("Then not."));
    expect(chat!.asked.at(-1)!.yes?.title).toMatch(/start 30 (?:more )?agents/u);
    expect(chat!.jobs()[0]!.numbers.all).toBe(2);
    chat!.release(...CHECKOUT);
  }, 60_000);

  it("hears what is typed while the answer waits for it", async () => {
    // Parts that shall write and name no file run in the answer itself, as before.
    const held: ToolCall = {
      id: "call-1",
      name: "delegate_to_society",
      arguments: {
        task: "make the checkout fast",
        children: CHECKOUT.map((goal) => ({ goal, role: "implement" })),
      },
    };
    await openWith([{ text: "Done with the discount." }], {}, [held]);
    await chat!.until(() => work(...first(...CHECKOUT)));
    expect(live().holdsAnswer()).toBe(true);
    expect(live().whom("what is a discount?")).toBeUndefined();
    expect(live().whom(WORDS)).toBe("agents");
    live().hears(WORDS);
    expect(live().whom("add 2 more agents to read mail.js")).toBe("swarm");
    live().hears("add 2 more agents to read mail.js");
    await chat!.until(() => said().includes("2 agents join swarm-1."));
    expect(live().whom("how many are done")).toBe("swarm");
    live().hears("how many are done");
    expect(said()).toMatch(/swarm-1 +make the checkout fast/u);
    // Another swarm beside it, although the answer is not done.
    expect(type("/swarm new find missing texts in the languages")).toEqual({});
    chat!.release(...first(...CHECKOUT));
    await chat!.until(() => work(...CHECKOUT));
    expect(requestsWith(WORDS).length).toBeGreaterThanOrEqual(2);
    expect(chat!.status.busy).toBe(true);
  }, 60_000);
});
