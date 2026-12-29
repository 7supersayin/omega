/** The questions of a swarm that goes on beside the chat, in the chat itself: its card, its answer, and the next message. */
import { afterEach, describe, expect, it } from "vitest";
import { openSwarmChat, type SwarmChat, swarmCall, textOf } from "./swarm-chat.test-helper.js";

const PARTS = ["look at prices", "look at rates"] as const;
const fetchCall = (id: string, url: string) => ({ id, name: "web_fetch", arguments: { url } });
/** Each agent reads a file, then waits, then wants a page that nobody named, then reports. */
const WANTS_A_PAGE: Parameters<typeof openSwarmChat>[0]["member"] = (request, goal) => {
  const steps = request.messages.filter(({ role }) => role === "tool").length;
  if (steps === 0)
    return {
      content: "",
      toolCalls: [{ id: `read-${goal}`, name: "file_read", arguments: { path: "src/a.js" } }],
    };
  if (steps === 1)
    return {
      content: "",
      toolCalls: [
        fetchCall(`page-${goal}`, `https://made-up.invalid/${goal.replaceAll(" ", "-")}`),
      ],
      after: `page: ${goal}`,
    };
  return {
    content: `${goal}: ${textOf({ messages: request.messages.slice(-1) } as never).slice(0, 400)}`,
  };
};

describe("a question of a swarm beside the chat", () => {
  let chat: SwarmChat | undefined;
  afterEach(async () => {
    await chat?.close();
    chat = undefined;
  });
  const page = (at: 0 | 1): string => `page: ${PARTS[at]}`;
  const open = async (replies: Parameters<typeof openSwarmChat>[0]["replies"]) => {
    chat = await openSwarmChat({
      replies: [
        { calls: [swarmCall("call-1", "compare the prices", PARTS)] },
        { text: "A swarm looks." },
        ...replies,
      ],
      member: WANTS_A_PAGE,
    });
    chat.send("compare the prices, use a swarm");
    await chat.until(() => chat!.atWork(page(0)) && chat!.atWork(page(1)));
    await chat.until(() => chat!.status.busy === false);
    return chat;
  };
  const webCards = () => chat!.asked.filter(({ command }) => !/team of agents/u.test(command));

  it("no, nothing else for this message: it holds in the swarm after the next message", async () => {
    const { release, until, cards, answer, send, status, answers, model } = await open([
      { text: "It is 14 degrees." },
      { text: "The swarm could not open the pages." },
    ]);
    release(page(0));
    await until(() => cards.length === 1);
    expect(webCards()).toHaveLength(1);
    await answer("deny");
    send("what is the weather?");
    await until(() => answers().includes("It is 14 degrees.") && status.busy === false);
    release(page(1));
    await until(() =>
      model.chat.some((one) => textOf(one).includes("End of what the swarms reported")),
    );
    // Nobody was asked again, and the page was not opened.
    expect(webCards()).toHaveLength(1);
    const last = model.agents.filter((one) => textOf(one).includes(PARTS[1])).at(-1)!;
    expect(textOf(last)).toMatch(/Nobody was asked again/u);
  }, 60_000);

  it("full access that is chosen later does not open its page without a question", async () => {
    const { release, until, cards, controller } = await open([]);
    controller.setPermissionMode?.("full-access");
    release(page(0));
    await until(() => cards.length === 1);
    expect(webCards()[0]!.askedBy).toMatchObject({ memberId: expect.any(String) });
  }, 60_000);

  it("its card stays when a message is answered meanwhile, and nothing of that answer closes it", async () => {
    const { release, until, cards, send, status, answers } = await open([
      { text: "It is 14 degrees." },
    ]);
    release(page(0));
    await until(() => cards.length === 1);
    send("what is the weather?");
    await until(() => answers().includes("It is 14 degrees.") && status.busy === false);
    expect(cards).toHaveLength(1);
  }, 60_000);

  it("a stop of the answer closes the card of a swarm as a no, and the swarm goes on", async () => {
    const { release, until, cards, controller, send, atWork, model } = await open([
      { text: "never said", gate: "the answer" },
    ]);
    send("what is the weather?");
    await until(() => atWork("the answer"));
    release(page(0));
    await until(() => cards.length === 1);
    controller.interrupt();
    await until(() => cards.length === 0);
    // Not opened, and the other agent works on.
    await until(() => model.agents.filter((one) => textOf(one).includes(PARTS[0])).length === 3);
    expect(atWork(page(1))).toBe(true);
    // Nobody said no for the message: the other one may ask.
    release(page(1));
    await until(() => cards.length === 1);
  }, 60_000);

  it.each([true, false])(
    "what its agents read (%s) counts in the chat that hears of it: an address that Omega makes up then asks because of it",
    async (reads) => {
      chat = await openSwarmChat({
        replies: [
          { calls: [swarmCall("call-1", "compare the prices", PARTS)] },
          { text: "A swarm looks." },
          { text: "It is 14 degrees." },
          { calls: [fetchCall("page-1", "https://made-up.invalid/prices")] },
          { text: "over" },
        ],
        member: (request, goal) => {
          const steps = request.messages.filter(({ role }) => role === "tool").length;
          if (steps > 0 || !reads)
            return { content: `${goal}: the price is 40.`, after: `report: ${goal}` };
          return {
            content: "",
            toolCalls: [{ id: `read-${goal}`, name: "file_read", arguments: { path: "src/a.js" } }],
            after: `read: ${goal}`,
          };
        },
      });
      const { send, until, release, status, answers, cards } = chat;
      send("compare the prices, use a swarm");
      await until(() => status.busy === false && chat!.model.open.size === 2);
      send("what is the weather?");
      await until(() => answers().includes("It is 14 degrees.") && status.busy === false);
      // Everything is read and reported after the next message.
      release(...PARTS.map((goal) => `read: ${goal}`), ...PARTS.map((goal) => `report: ${goal}`));
      await until(() => cards.length === 1);
      expect(JSON.stringify(cards[0]).includes("after it had read something of yours")).toBe(reads);
    },
    60_000,
  );

  it("its agents have no browser of the chat's own, and everything else they had", async () => {
    const { model } = await open([]);
    const names = model.agents[0]!.tools!.map(({ name }) => name);
    expect(names.filter((name) => name.startsWith("browser_"))).toEqual([]);
    expect(names).toEqual(expect.arrayContaining(["file_read", "web_fetch", "ask_member"]));
    expect(names).not.toEqual(expect.arrayContaining(["file_write"]));
  }, 60_000);
});
