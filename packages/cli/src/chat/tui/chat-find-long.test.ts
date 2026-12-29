/** Ctrl+F in a very long chat, and in one very long message: it looks at no more lines than it has to. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ChatFind } from "./chat-find.js";
import { placesOf, type DrawnRows, type TextPoint } from "./drawn-text.js";
import type { TuiMessage } from "./types.js";

vi.mock("./drawn-text.js", async (original) => {
  const real = await original<typeof import("./drawn-text.js")>();
  return { ...real, placesOf: vi.fn(real.placesOf) };
});
const lookedThrough = vi.mocked(placesOf);
beforeEach(() => {
  lookedThrough.mockClear();
});

const settle = async (): Promise<void> => {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
};
const rowsOf = (text: string): DrawnRows =>
  text.split("\n").map((line) => [{ x: 2, text: line, goesOn: false }]);

/** Only the message that was shown last is laid out. */
function chatOf(texts: readonly string[], drawn: (text: string) => DrawnRows = rowsOf) {
  const messages = texts.map(
    (text, at) => ({ id: `m${at}`, role: "assistant", text }) as TuiMessage,
  );
  const ids = [...messages.map(({ id }) => id), "running"];
  const shown: string[] = [];
  let near = messages.at(-1)!.id;
  let place: TextPoint | undefined;
  const find = new ChatFind({
    messages: () => messages,
    ids: () => ids,
    textOf: (id) =>
      id === "running" ? [] : id === near ? drawn(texts[ids.indexOf(id)]!) : undefined,
    lastSeen: () => ({ id: messages.at(-1)!.id, row: 1e6 }),
    show: (id) => {
      near = id;
      shown.push(id);
      queueMicrotask(() => find.placed());
      return true;
    },
    remember: () => () => {},
    hold: () => {},
    mark: (from) => {
      place = from;
    },
  });
  find.open();
  const said = async () => {
    await settle();
    return [
      find.snapshot().result,
      place === undefined ? undefined : `${place.id}:${place.row}:${place.col}`,
    ];
  };
  return {
    shown,
    type: (words: string) => (find.type(words), said()),
    go: (up: boolean) => (find.next(up), said()),
  };
}

describe("finding words in a long chat", () => {
  it("goes over 5,000 messages at once, whatever the capitals, and draws only the one that holds them", async () => {
    const { shown, type } = chatOf(
      Array.from({ length: 5_000 }, (_, at) => (at === 7 ? "one\na Zebra" : "a fox and a dog")),
    );
    expect(await type("zEBRA")).toEqual(["only", "m7:1:4"]);
    expect(new Set(shown)).toEqual(new Set(["m7"]));
    expect(await type("zebras")).toEqual(["none", undefined]);
  });

  it("looks through a few lines of a message of 5,000, not all of them, for a word that stands in each", async () => {
    const { type, go } = chatOf([
      Array.from({ length: 5_000 }, () => "a fox and a Fox").join("\n"),
    ]);
    expect(await type("fox")).toEqual(["found", "m0:4999:14"]);
    expect(await go(true)).toEqual(["found", "m0:4999:4"]);
    expect(await go(true)).toEqual(["found", "m0:4998:14"]);
    expect(await go(false)).toEqual(["found", "m0:4999:4"]);
    expect(await go(false)).toEqual(["found", "m0:4999:14"]);
    const lines = lookedThrough.mock.calls.reduce((sum, [rows]) => sum + rows.length, 0);
    expect(lines).toBeLessThan(20);
    expect((await go(false))[0]).toBe("end");
  });

  it("says that a place in a long message is the only one, and goes over a break of the window", async () => {
    const broken = (text: string): DrawnRows =>
      rowsOf(text).flatMap(([line]) =>
        line!.text === "red pear"
          ? [[{ x: 2, text: "red ", goesOn: true }], [{ x: 2, text: "pear", goesOn: false }]]
          : [[line!]],
      );
    const lines = Array.from({ length: 5_000 }, (_, at) => (at === 3 ? "red pear" : "a fox"));
    const { type, go } = chatOf([lines.join("\n")], broken);
    expect(await type("RED PEAR")).toEqual(["only", "m0:3:2"]);
    expect(await go(true)).toEqual(["only", "m0:3:2"]);
  });
});
