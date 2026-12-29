import type { ModelStreamEvent } from "@omega/core";
import { describe, expect, it } from "vitest";
import { gathered, joinedFrame } from "./gathered-pieces.js";

const chat = (content: string, more: object = {}): Record<string, unknown> => ({
  id: "c1",
  object: "chat.completion.chunk",
  choices: [{ index: 0, delta: { content }, finish_reason: null, ...more }],
});
const raw = (frame: unknown): ModelStreamEvent => ({
  kind: "model.stream.raw",
  raw: frame as never,
  metadata: { providerId: "p" },
});
const word = (content: string): ModelStreamEvent => ({
  kind: "model.stream.delta",
  content,
  metadata: { source: "chat.completions.delta" },
});
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function all(
  events: AsyncIterable<ModelStreamEvent>,
): Promise<{ readonly event: ModelStreamEvent; readonly at: number }[]> {
  const came = [];
  for await (const event of events) came.push({ event, at: performance.now() });
  return came;
}
const textOf = (came: readonly { readonly event: ModelStreamEvent }[]): string =>
  came
    .map(({ event }) => (event.kind === "model.stream.delta" ? String(event.content) : ""))
    .join("");

describe("gathered", () => {
  it("hands on a fast answer in handfuls, whole and in order, and its frames as the provider would send larger ones", async () => {
    const pieces = Array.from({ length: 400 }, (_, index) => `w${index} `);
    const came = await all(
      gathered(
        (async function* () {
          for (const [index, piece] of pieces.entries()) {
            yield raw(chat(piece));
            yield word(piece);
            if (index % 4 === 3) await pause(1);
          }
        })(),
      ),
    );
    expect(textOf(came)).toBe(pieces.join(""));
    const frames = came.filter(({ event }) => event.kind === "model.stream.raw");
    expect(
      frames
        .map(
          ({ event }) =>
            (event.raw as never as { choices: { delta: { content: string } }[] }).choices[0]!.delta
              .content,
        )
        .join(""),
    ).toBe(pieces.join(""));
    // 800 events without it.
    expect(came.length).toBeLessThan(80);
  });

  it("hands on the first piece, and one after a pause, at once", async () => {
    const sent: number[] = [];
    const came = await all(
      gathered(
        (async function* () {
          for (const piece of ["a", "b", "c"]) {
            sent.push(performance.now());
            yield raw(chat(piece));
            yield word(piece);
            await pause(120);
          }
        })(),
        60,
      ),
    );
    const words = came.filter(({ event }) => event.kind === "model.stream.delta");
    expect(words.map(({ event }) => event.content)).toEqual(["a", "b", "c"]);
    for (const [index, { at }] of words.entries()) expect(at - sent[index]!).toBeLessThan(40);
  });

  it("does not hold a piece until the next one comes", async () => {
    const sent: number[] = [];
    const came = await all(
      gathered(
        (async function* () {
          yield word("a");
          sent.push(performance.now());
          yield word("b");
          await pause(400);
          yield word("c");
        })(),
        20,
      ),
    );
    expect(came[1]!.event.content).toBe("b");
    expect(came[1]!.at - sent[0]!).toBeLessThan(200);
  });

  it("does not let the end of a line wait as long as the words in it", async () => {
    const sent: number[] = [];
    const came = await all(
      gathered(
        (async function* () {
          yield word("a");
          sent.push(performance.now());
          yield word("b");
          yield word("c\n");
          await pause(900);
          yield word("d");
          await pause(5);
          yield word("e");
          await pause(900);
        })(),
        600,
      ),
    );
    expect(came.map(({ event }) => event.content)).toEqual(["a", "bc\n", "d", "e"]);
    expect(came[1]!.at - sent[0]!).toBeLessThan(300);
  });

  it("gives what waits before anything else, and before an error", async () => {
    const call = {
      kind: "model.stream.tool_call",
      toolCall: { id: "1", name: "shell", arguments: {} },
    } as ModelStreamEvent;
    const seen: ModelStreamEvent[] = [];
    const run = async () => {
      for await (const event of gathered(
        (async function* () {
          yield word("a");
          yield word("b");
          yield word("c");
          yield call;
          yield word("d");
          yield word("e");
          throw new Error("cut");
        })(),
        1_000,
      ))
        seen.push(event);
    };
    await expect(run()).rejects.toThrow("cut");
    expect(seen.map((event) => event.content ?? event.kind)).toEqual([
      "a",
      "bc",
      "model.stream.tool_call",
      "de",
    ]);
  });

  it("joins thoughts and what a tool is called with, each for itself", async () => {
    const thought = (content: string) =>
      ({ kind: "model.stream.reasoning", content }) as ModelStreamEvent;
    const written = (argumentsDelta: string, index = 0) =>
      ({
        kind: "model.stream.tool_call_delta",
        toolCallDelta: { index, argumentsDelta },
      }) as ModelStreamEvent;
    const came = await all(
      gathered(
        (async function* () {
          yield* [
            thought("a"),
            thought("b"),
            thought("c"),
            word("d"),
            word("e"),
            written("{"),
            written('"x"'),
            written(":1}"),
            written("{}", 1),
          ];
        })(),
        1_000,
      ),
    );
    expect(
      came.map(
        ({ event }) =>
          event.content ?? [event.toolCallDelta?.index, event.toolCallDelta?.argumentsDelta],
      ),
    ).toEqual(["a", "bc", "de", [0, '{"x":1}'], [1, "{}"]]);
  });

  it("closes the source when nobody listens any more", async () => {
    let isClosed = false;
    for await (const event of gathered(
      (async function* () {
        try {
          for (;;) {
            yield word("a");
            await pause(1);
          }
        } finally {
          isClosed = true;
        }
      })(),
    )) {
      expect(event.content).toBe("a");
      break;
    }
    await expect.poll(() => isClosed).toBe(true);
  });
});

describe("joinedFrame", () => {
  it("joins the text of the three formats", () => {
    expect(joinedFrame(chat("a"), chat("b"))).toEqual(chat("ab"));
    expect(
      joinedFrame(
        { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "a" } },
        { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "b" } },
      ),
    ).toEqual({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "ab" } });
    expect(
      joinedFrame(
        {
          type: "response.output_text.delta",
          item_id: "m",
          delta: "a",
          sequence_number: 4,
          obfuscation: "xx",
        },
        {
          type: "response.output_text.delta",
          item_id: "m",
          delta: "b",
          sequence_number: 5,
          obfuscation: "y",
        },
      ),
    ).toEqual({
      type: "response.output_text.delta",
      item_id: "m",
      delta: "ab",
      sequence_number: 5,
      obfuscation: "y",
    });
  });

  it("leaves frames alone that differ in more than text", () => {
    expect(joinedFrame(chat("a"), chat("b", { finish_reason: "stop" }))).toBeUndefined();
    expect(joinedFrame(chat("a"), { ...chat("b"), usage: { total_tokens: 1 } })).toBeUndefined();
    expect(
      joinedFrame(
        chat("a", { logprobs: { content: [1] } }),
        chat("b", { logprobs: { content: [2] } }),
      ),
    ).toBeUndefined();
    expect(
      joinedFrame(
        { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "a" } },
        { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "b" } },
      ),
    ).toBeUndefined();
    expect(joinedFrame({ type: "message_start" }, { type: "ping" })).toBeUndefined();
  });
});
