/** The person's hands on one agent of a swarm: stop only that one, write to it. The others work on. */
import { afterEach, describe, expect, it } from "vitest";
import { tuiSocietyControlOf } from "./society-control.js";
import { openSwarmChat, type SwarmChat, swarmCall, textOf } from "./swarm-chat.test-helper.js";

const FIVE = ["cart", "tax", "mail", "search", "tests"].map((name) => `read ${name}.js`);

describe("one agent of a swarm", () => {
  let chat: SwarmChat | undefined;
  afterEach(async () => {
    await chat?.close();
    chat = undefined;
  });
  const helperOf = (goal: string) =>
    [...chat!.boards.newest!.current()].find(({ task }) => task === goal)!;
  const hands = () => tuiSocietyControlOf(chat!.controller)!;

  it("stops alone, and the four others give their results", async () => {
    chat = await openSwarmChat({
      replies: [
        { calls: [swarmCall("call-1", "make the checkout fast", FIVE)] },
        { text: "A swarm looks at it." },
        { text: "Four of five are done." },
      ],
      env: { OMEGA_SOCIETY_FAN_OUT_CONCURRENCY: "5" },
    });
    expect(hands().available?.()).toBe(false);
    chat.send("use a swarm for the checkout");
    await chat.until(() => FIVE.every((goal) => chat!.atWork(goal)));
    expect(hands().available?.()).toBe(true);
    expect(hands().stop(helperOf("read tax.js").taskId!)).toBe(true);
    await chat.until(() => !chat!.atWork("read tax.js"));
    expect(FIVE.filter((goal) => chat!.atWork(goal))).toHaveLength(4);
    chat.release(...FIVE);
    await chat.until(() => chat!.answers().includes("Four of five are done."));
    expect(chat.jobs()[0]!.numbers).toMatchObject({ all: 5, done: 4, stopped: 1, failed: 0 });
    // Omega hears that the person stopped it, so it does not begin that part anew.
    const told = textOf(chat.model.chat.at(-1)!);
    expect(told).toContain("read cart.js: read src/a.js");
    expect(told).toMatch(/stopped/u);
    expect(chat.model.agents).toHaveLength(5);
    expect(hands().available?.()).toBe(false);
    // An id of a swarm that has ended reaches nobody.
    expect(hands().stop(helperOf("read cart.js").taskId!)).toBe(false);
  }, 60_000);

  it("reads the person's words in its next request, and nobody else does", async () => {
    const WORDS = "look at the discount too";
    chat = await openSwarmChat({
      replies: [
        { calls: [swarmCall("call-1", "make the checkout fast", FIVE.slice(0, 2))] },
        { text: "A swarm looks at it." },
        { text: "Both are done." },
      ],
      member: (request, goal) =>
        request.messages.some(({ role }) => role === "tool")
          ? undefined
          : {
              content: "",
              toolCalls: [
                { id: `look-${goal}`, name: "file_read", arguments: { path: "src/a.js" } },
              ],
              after: `first step: ${goal}`,
            },
    });
    chat.send("use a swarm for the checkout");
    const first = FIVE.slice(0, 2).map((goal) => `first step: ${goal}`);
    await chat.until(() => first.every((one) => chat!.atWork(one)));
    const outcome = hands().steer(helperOf("read tax.js").taskId!, WORDS);
    chat.release(...first);
    await chat.until(() => chat!.atWork("read tax.js") && chat!.atWork("read cart.js"));
    expect(await outcome).toMatchObject({ status: "delivered" });
    const withWords = chat.model.agents.filter((request) => textOf(request).includes(WORDS));
    expect(withWords).toHaveLength(1);
    expect(textOf(withWords[0]!)).toContain("read tax.js");
    chat.release("read tax.js", "read cart.js");
    await chat.until(() => chat!.answers().includes("Both are done."));
  }, 60_000);
});
