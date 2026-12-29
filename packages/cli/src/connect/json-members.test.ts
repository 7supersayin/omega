import { describe, expect, it } from "vitest";
import { jsonMembers } from "./json-members.js";

const all = (): boolean => true;
const read = (text: string, isWanted: (key: string) => boolean = all) =>
  jsonMembers(Buffer.from(text), isWanted);

describe("some members of a big JSON object", () => {
  const object = {
    plain: "a word",
    'a "quoted" \\ key': { deep: [1, [2, { three: "}]," }], "\\\\"], none: null, yes: true },
    signs: 'ends with a slash \\ and " then { [ ü 漢 😀',
    empty: {},
    list: [],
    number: -1.5e3,
  };

  it("are what JSON.parse makes of them, also with blanks between", async () => {
    for (const text of [
      JSON.stringify(object),
      JSON.stringify(object, null, 2),
      `\ufeff ${JSON.stringify(object, null, "\t")}\r\n`,
    ])
      expect(await read(text)).toEqual(object);
    expect(await read(" { } ")).toEqual({});
  });

  it("are only those that somebody wants, inside one member too", async () => {
    expect(await read(JSON.stringify(object), (key) => key === "list")).toEqual({ list: [] });
    const saved = { fetchedAt: 7, api: { openai: { models: {} }, other: { models: {} } } };
    expect(
      await jsonMembers(Buffer.from(JSON.stringify(saved)), all, {
        api: (key) => key === "openai",
      }),
    ).toEqual({ fetchedAt: 7, api: { openai: { models: {} } } });
  });

  it("are refused where the text is cut off or is no object", async () => {
    const text = JSON.stringify(object);
    for (let end = 0; end < Buffer.byteLength(text); end += 1)
      await expect(
        jsonMembers(Buffer.from(text).subarray(0, end), all),
        `cut at ${end}`,
      ).rejects.toThrow(SyntaxError);
    for (const wrong of [
      "[1]",
      '"a"',
      "1",
      "<html>",
      '{"a":1}}',
      '{"a" 1}',
      '{"a":1,}',
      "{a:1}",
      '{"a":}',
    ])
      await expect(read(wrong), wrong).rejects.toThrow(SyntaxError);
  });

  it("let waiting keys be read between two slices", async () => {
    const big = Object.fromEntries(
      Array.from({ length: 200 }, (_, at) => [`p${at}`, { text: "x".repeat(40_000) }]),
    );
    let turns = 0;
    let isDone = false;
    const count = (): void => {
      turns += 1;
      if (!isDone) setImmediate(count);
    };
    setImmediate(count);
    await read(JSON.stringify(big), (key) => key === "p7");
    isDone = true;
    expect(turns).toBeGreaterThan(20); // 8 MB in slices of 256 KB
  });
});
