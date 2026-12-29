/** What a person types while swarms work, on the screen: who reads it, and what stands in the chat for it. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { type LiveSwarm, SwarmLiveBus } from "../swarm-live-bus.js";
import { createSwarmLines } from "../swarm-live-controls.js";
import { ChatApp } from "./App.js";
import { createTrackedInkRenderer } from "./ink-test-renderer.test-helper.js";
import { createTuiTurnQueue } from "./turn-queue.js";
import type { ChatTuiController, TuiEventHandlers, TuiStatus } from "./types.js";

const { render, cleanup } = createTrackedInkRenderer();
afterEach(cleanup);

const STATUS: TuiStatus = {
  model: "fixture",
  branch: "main",
  sandbox: true,
  turn: 0,
  inputTokens: 0,
  outputTokens: 0,
  costUsd: 0,
  costPriced: false,
  bgTasks: 0,
  busy: false,
  statusLabel: "ready",
};

async function open({ isBeside }: { readonly isBeside: boolean }) {
  const bus = new SwarmLiveBus();
  const swarm: LiveSwarm = bus.begin({
    chat: "chat-1",
    name: "checkout",
    about: "make the checkout fast",
    parts: [
      { id: "p1", goal: "read cart.js", role: "backend" },
      { id: "p2", goal: "read tax.js", role: "researcher" },
    ],
    isBeside,
    place: {},
    widthOf: (agents) => agents,
  });
  swarm.opens({
    grows: async () => undefined,
    secretRead: () => undefined,
    stops: () => false,
    hasRead: () => undefined,
  });
  for (const part of ["p1", "p2"]) swarm.begins(part, {});
  let handlers!: TuiEventHandlers;
  let isBusy = false;
  const submitted: string[] = [];
  const steered: string[] = [];
  const started: string[] = [];
  const turnQueue = createTuiTurnQueue();
  const controller = {
    turnQueue,
    start(given: TuiEventHandlers) {
      handlers = given;
      given.onStatus(STATUS);
    },
    submit: (text: string) => void submitted.push(text),
    interrupt() {},
    resolveApproval() {},
    stop() {},
    steer: (text: string) => {
      if (isBusy) steered.push(text);
      return { registered: isBusy, receipt: "Omega reads this after the step that runs now." };
    },
    steerMember: () => ({ registered: false, receipt: "" }),
    takePendingSteers: () => [],
    canSteerNow: () => isBusy,
    swarmLive: createSwarmLines({
      bus,
      chat: () => "chat-1",
      say: (id, text, echoId) =>
        handlers.onMessage({
          id,
          role: "system",
          text,
          updatesRow: true,
          ...(echoId === undefined ? {} : { steerEchoId: echoId }),
        }),
      start: async (task) => void started.push(task),
    }),
  } as unknown as ChatTuiController;
  const { lastFrame, frames, stdin } = render(
    <ChatApp controller={controller} initialStatus={STATUS} columns={120} />,
  );
  await vi.waitFor(() => expect(handlers).toBeDefined());
  const all = (): string => [...frames, lastFrame() ?? ""].join("\n");
  return {
    bus,
    swarm,
    submitted,
    steered,
    started,
    turnQueue,
    all,
    frame: () => lastFrame() ?? "",
    busy: async () => {
      isBusy = true;
      handlers.onStatus({ busy: true, statusLabel: "working" });
      await vi.waitFor(() => expect(lastFrame()).toBeDefined());
    },
    type: async (text: string, enter = true) => {
      stdin.write(text);
      await vi.waitFor(() => expect(lastFrame() ?? "").toContain(text.slice(-12)));
      if (enter) stdin.write("\r");
    },
    said: (part: string) => swarm.take(part).map(({ text }) => text),
  };
}

describe("words that are typed while a swarm works", () => {
  it("go to the agents at once when the answer waits for them, and Omega reads them too", async () => {
    const chat = await open({ isBeside: false });
    await chat.busy();
    await chat.type("use the new prices");
    await vi.waitFor(() => expect(chat.steered).toEqual(["use the new prices"]));
    expect(chat.said("p1")).toEqual(["use the new prices"]);
    expect(chat.said("p2")).toEqual(["use the new prices"]);
    expect(chat.turnQueue.size()).toBe(0);
    await vi.waitFor(() => expect(chat.all()).toContain("swarm-1: 2 of 2 agents have read this."));
  });

  it("wait for the answer when they ask Omega something, and when no swarm holds it", async () => {
    const held = await open({ isBeside: false });
    await held.busy();
    await held.type("what is a discount?");
    await vi.waitFor(() => expect(held.turnQueue.size()).toBe(1));
    expect(held.said("p1")).toEqual([]);
    cleanup();
    const beside = await open({ isBeside: true });
    await beside.busy();
    await beside.type("use the new prices");
    await vi.waitFor(() => expect(beside.turnQueue.size()).toBe(1));
    expect(beside.said("p1")).toEqual([]);
  });

  it("reach one agent by @name while Omega writes, and are no message to the model", async () => {
    const chat = await open({ isBeside: true });
    await chat.busy();
    await chat.type("@backend use the new prices");
    await vi.waitFor(() => expect(chat.all()).toContain("backend reads this at the next step."));
    expect(chat.said("p1")).toEqual(["use the new prices"]);
    expect(chat.said("p2")).toEqual([]);
    expect([chat.submitted, chat.turnQueue.size()]).toEqual([[], 0]);
  });

  it("stay a message where @ names a file", async () => {
    const chat = await open({ isBeside: true });
    await chat.type("@src/cart.js what does it do");
    await vi.waitFor(() => expect(chat.submitted).toEqual(["@src/cart.js what does it do"]));
  });

  it("/steer and /talk with a role reach the agent of that role", async () => {
    const chat = await open({ isBeside: true });
    await chat.type("/talk researcher: look at Norway");
    await vi.waitFor(() => expect(chat.said("p2")).toEqual(["look at Norway"]));
    expect(chat.said("p1")).toEqual([]);
  });
});

describe("/swarm", () => {
  it("stands above its answer, and is listed with the other commands", async () => {
    const chat = await open({ isBeside: true });
    await chat.type("/swarm list");
    await vi.waitFor(() =>
      expect(chat.frame()).toMatch(/swarm-1 +checkout +2 working · 0 of 2 done/u),
    );
    const frame = chat.frame();
    expect(frame.indexOf("/swarm list")).toBeLessThan(frame.indexOf("swarm-1 "));
    await chat.type("/swar", false);
    await vi.waitFor(() =>
      expect(chat.frame()).toContain("Speak to a running swarm, or make it larger"),
    );
  });

  it("new is a message to Omega when it is free, and starts at once while it writes", async () => {
    const chat = await open({ isBeside: true });
    await chat.type("/swarm new find missing texts");
    await vi.waitFor(() =>
      expect(chat.submitted).toEqual([
        "Start another swarm for this, beside those that work now: find missing texts",
      ]),
    );
    expect(chat.frame().split("/swarm new find missing texts")).toHaveLength(2);
    await chat.busy();
    await chat.type("/swarm new test the levels");
    await vi.waitFor(() => expect(chat.started).toEqual(["test the levels"]));
    expect(chat.submitted).toHaveLength(1);
  });

  it("adds agents while Omega writes", async () => {
    const chat = await open({ isBeside: true });
    await chat.busy();
    await chat.type("/swarm add 20 test the levels");
    await vi.waitFor(() =>
      expect(chat.all()).toContain("20 agents join swarm-1. It has 22 agents now"),
    );
    expect(chat.swarm.agents.size).toBe(22);
  });
});
