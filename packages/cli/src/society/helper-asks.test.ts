import { afterEach, describe, expect, it, vi } from "vitest";
import type { ModelProvider, ModelRequest, ModelStreamEvent } from "@omega/core";
import { tellsInLine, tellWhereItIs } from "./helper-asks.js";
import { asHelper, type TeamWatchEvent } from "./member-watch.js";

const OF = { teamId: "t", memberId: "m1", partId: "p1", task: "Read a file" };
const REQUEST = { agent: { id: "worker-m1" }, messages: [] } as unknown as ModelRequest;

/** A provider that streams these events, and what is told of a helper's request to it. */
function asked(events: readonly (ModelStreamEvent | Error)[]) {
  const provider: ModelProvider = {
    id: "fixture",
    supports: ["text"],
    generate: async () => ({ content: "whole" }),
    async *stream() {
      for (const event of events) {
        if (event instanceof Error) throw event;
        yield event;
      }
    },
  };
  const told: TeamWatchEvent[] = [];
  tellWhereItIs(provider, (event) => void told.push(event));
  const read = async (): Promise<ModelStreamEvent[]> => {
    const seen: ModelStreamEvent[] = [];
    for await (const event of provider.stream!(REQUEST)) seen.push(event);
    return seen;
  };
  const words = (): unknown[] => told.map((event) => (event.kind === "asks" ? event.is : event));
  return { provider, told, read, words };
}
const delta = (content: string): ModelStreamEvent => ({ kind: "model.stream.delta", content });

describe("where the request of a helper is", () => {
  afterEach(() => void vi.useRealTimers());

  it("is out until the first word comes; that it was taken, or that the line is kept open, is no word", async () => {
    const taken: ModelStreamEvent[] = [
      { kind: "model.stream.started" },
      { kind: "model.stream.raw", raw: { type: "ping" } },
    ];
    const silent = asked(taken);
    await asHelper(OF, silent.read);
    expect(silent.words()).toEqual(["sent", "over"]);
    const answers = asked([...taken, delta("a"), delta("b")]);
    expect(await asHelper(OF, answers.read)).toHaveLength(4);
    // Not each piece: a thousand helpers write many.
    expect(answers.words()).toEqual(["sent", "answers", "over"]);
    expect(answers.told[0]).toMatchObject({ kind: "asks", of: OF });
  });

  it("is in line while the provider wants fewer calls, and the call of the chat itself is none of a helper", async () => {
    const told: TeamWatchEvent[] = [];
    const onLine = tellsInLine((event) => void told.push(event));
    await asHelper(OF, async () => {
      onLine(REQUEST, true);
      onLine(REQUEST, false);
    });
    onLine(REQUEST, true);
    expect(told).toMatchObject([
      { kind: "asks", of: OF, is: "in line" },
      { kind: "asks", of: OF, is: "sent" },
    ]);
  });

  it("hears a thought and a call, too, and again after some seconds", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { provider, words } = asked([
      { kind: "model.stream.reasoning", content: "hm" },
      { kind: "model.stream.tool_call_delta", toolCallDelta: { index: 0, argumentsDelta: "{" } },
      { kind: "model.stream.tool_call_delta", toolCallDelta: { index: 0, argumentsDelta: "}" } },
    ]);
    await asHelper(OF, async () => {
      for await (const _event of provider.stream!(REQUEST)) vi.advanceTimersByTime(3_000);
    });
    expect(words()).toEqual(["sent", "answers", "answers", "over"]);
  });

  it("is out again when a broken answer is taken back", async () => {
    const { read, words } = asked([delta("a"), { kind: "model.stream.retracted" }, delta("b")]);
    await asHelper(OF, read);
    expect(words()).toEqual(["sent", "answers", "sent", "answers", "over"]);
  });

  it("is over when it fails, and when nobody reads on", async () => {
    const broken = asked([delta("a"), new Error("the line broke")]);
    await expect(asHelper(OF, broken.read)).rejects.toThrow("the line broke");
    expect(broken.words()).toEqual(["sent", "answers", "over"]);
    const left = asked([delta("a"), delta("b")]);
    await asHelper(OF, async () => {
      for await (const _event of left.provider.stream!(REQUEST)) break;
    });
    expect(left.words()).toEqual(["sent", "answers", "over"]);
  });

  it("is told of an answer that comes in one piece", async () => {
    const { provider, words } = asked([]);
    expect(await asHelper(OF, () => provider.generate(REQUEST))).toEqual({ content: "whole" });
    expect(words()).toEqual(["sent", "over"]);
  });

  it("says nothing of a request of the chat itself, and a screen that throws breaks no answer", async () => {
    const own = asked([delta("a")]);
    expect(await own.read()).toEqual([delta("a")]);
    await own.provider.generate(REQUEST);
    expect(own.told).toEqual([]);
    const { provider } = asked([delta("a")]);
    tellWhereItIs(provider, () => {
      throw new Error("no screen");
    });
    const seen = await asHelper(OF, async () => {
      const events: ModelStreamEvent[] = [];
      for await (const event of provider.stream!(REQUEST)) events.push(event);
      return events;
    });
    expect(seen).toEqual([delta("a")]);
  });
});
