/** What a window learned of its tools goes with the chat that it was learned in, and stays with every other one. */
import { type OmegaRuntime, RuntimeToolSkill } from "@omega/core";
import { expect, it } from "vitest";
import { callsAreOf, callsOfChat, forgetCalls, remembersCalls } from "./forget-calls.js";
import { createChatRunActivityLedger } from "./run-activity-ledger.js";

function windowWith(open: { chat: string }) {
  const turns: string[] = [];
  const build = () => ({
    toolSkill: new RuntimeToolSkill(),
    curiosity: {
      observeTurn: ({ toolSignature }: { toolSignature: string }) => void turns.push(toolSignature),
    },
  });
  const runtime = build() as unknown as OmegaRuntime;
  remembersCalls(runtime, build as unknown as Parameters<typeof remembersCalls>[1]);
  callsAreOf(runtime, () => open.chat);
  const read = (file: string): void => {
    for (let time = 0; time < 5; time += 1)
      runtime.toolSkill!.observeToolOutcome({
        toolName: "file_read",
        ok: false,
        argsKey: file,
        turn: time,
      });
    runtime.curiosity!.observeTurn({
      turn: 1,
      toolSignature: file,
      progressed: false,
      repeated: true,
      toolCount: 1,
    });
  };
  const told = (): string =>
    JSON.stringify(runtime.toolSkill!.recall({ candidateTools: ["file_read"], turn: 9 }));
  return { runtime, turns, read, told };
}

it("forgets the calls of the deleted chat, and keeps those of the others", () => {
  const open = { chat: "first" };
  const { runtime, turns, read, told } = windowWith(open);
  read("koala");
  open.chat = "second";
  read("quokka");
  expect(told()).toContain("quokka");
  forgetCalls(runtime, "third");
  expect(told()).toContain("quokka");
  turns.length = 0;
  forgetCalls(runtime, "second");
  expect(told()).toContain("koala");
  expect(told()).not.toContain("quokka");
  expect([runtime.toolSkill!.observations, turns]).toEqual([5, ["koala"]]);
  // What comes after it is learned as before, and can be forgotten as well.
  open.chat = "fourth";
  read("wombat");
  forgetCalls(runtime, "first");
  expect(told()).toContain("wombat");
  expect(told()).not.toContain("koala");
  forgetCalls(runtime, "fourth");
  expect([runtime.toolSkill!.observations, told().includes("wombat")]).toEqual([0, false]);
});

it("forgets the deleted chat also when many calls of other chats came after its own", () => {
  const open = { chat: "first" };
  const { runtime, read, told } = windowWith(open);
  read("koala");
  open.chat = "second";
  for (let time = 0; time < 1_100; time += 1)
    runtime.toolSkill!.observeToolOutcome({ toolName: "shell", ok: true, argsKey: "ls", turn: 9 });
  expect(told()).toContain("koala");
  forgetCalls(runtime, "first");
  expect(told()).not.toContain("koala");
  expect(runtime.toolSkill!.observations).toBe(1_000);
  forgetCalls(runtime, "second");
  expect(runtime.toolSkill!.observations).toBe(0);
});

it("knows the calls of work that goes on while another chat is open as those of its own chat", async () => {
  const open = { chat: "first" };
  const { runtime, read, told } = windowWith(open);
  const task = callsOfChat("first", async () => {
    await new Promise((resolve) => setTimeout(resolve, 5));
    read("quokka");
  });
  open.chat = "second";
  await task;
  expect(told()).toContain("quokka");
  forgetCalls(runtime, "first");
  expect(told()).not.toContain("quokka");
});

it("names no request of the deleted chat any more, and those of the others as before", () => {
  let chat = "first";
  const ledger = createChatRunActivityLedger({ chat: () => chat });
  const turn = (request: string, error?: string): void => {
    ledger.beginTurn(1, request);
    ledger.settleTurn(error === undefined ? { state: "settled" } : { state: "failed", error });
  };
  const told = (): string => JSON.stringify(ledger.snapshot());
  turn("look for koalas");
  chat = "second";
  turn("look for quokkas", "no quokka there");
  chat = "third";
  ledger.forgetRequests("second");
  expect(told()).toContain("koalas");
  expect(told()).not.toContain("quokka");
  turn("look for wombats");
  ledger.forgetRequests("first");
  expect(told()).toContain("wombats");
  expect(told()).not.toContain("koalas");
  ledger.forgetRequests();
  turn("and now?");
  expect(told()).not.toMatch(/wombats|koalas|quokka/u);
});
