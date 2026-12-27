/**
 * One answer asks for two swarms. The model here is an in-process scripted provider: agents wait at a gate, so a test sees
 * who works at the same time.
 */
import { afterEach, describe, expect, it } from "vitest";
import { openSwarmChat, type SwarmChat, swarmCall } from "./swarm-chat.test-helper.js";

const CHECKOUT = swarmCall("call-1", "make the checkout fast", ["read cart.js", "read tax.js"]);
const LANGUAGES = swarmCall("call-2", "find missing texts", ["look at german", "look at french"]);

describe("two swarms of one answer in the full-screen chat", () => {
  let chat: SwarmChat | undefined;
  afterEach(async () => {
    await chat?.close();
    chat = undefined;
  });

  it("shows the second swarm while it waits for the first", async () => {
    chat = await openSwarmChat({
      replies: [{ calls: [CHECKOUT, LANGUAGES] }, { text: "Both are done." }],
    });
    chat.send("use a swarm for the checkout and another one for the languages");
    await chat.until(() => chat!.atWork("read cart.js") && chat!.atWork("read tax.js"));
    const [first, second] = chat.jobs();
    expect(first).toMatchObject({ kind: "swarm", numbers: { working: 2, done: 0 } });
    expect(second).toMatchObject({
      kind: "swarm",
      about: "find missing texts",
      waitsFor: first!.name,
      now: { who: "", does: `starts when ${first!.name} is done` },
      numbers: { all: 2, waiting: 2 },
    });
    chat.release("read cart.js", "read tax.js");
    await chat.until(() => chat!.atWork("look at german"));
    expect(chat.jobs().map(({ waitsFor }) => waitsFor)).toEqual([undefined, undefined]);
    chat.release("look at german", "look at french");
    await chat.until(() => chat!.answers().includes("Both are done."));
    expect(chat.jobs().map(({ numbers }) => numbers.done)).toEqual([2, 2]);
  }, 60_000);
});
