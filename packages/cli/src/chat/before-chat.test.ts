import { afterEach, describe, expect, it, vi } from "vitest";
import {
  chatTells,
  keepBeforeChat,
  neverSaid,
  nothingIsKept,
  sayInChat,
  toldInChat,
} from "./before-chat.js";

describe("what a start says before the chat stands", () => {
  const written: string[] = [];
  const own = process.stderr.write;
  const start = (): void => {
    written.length = 0;
    process.stderr.write = ((text: string) =>
      written.push(text) > 0) as typeof process.stderr.write;
    keepBeforeChat();
  };
  afterEach(() => {
    nothingIsKept();
    process.stderr.write = own;
  });

  it("goes to the terminal as always, and the chat says it again in its order", () => {
    start();
    const plain = process.stderr.write;
    process.stderr.write("omega chat: the limit is not in force.\n");
    process.stderr.write("\u001B[33mtwo rows\u001B[39m\nof one text\n");
    const said: string[] = [];
    chatTells((text) => said.push(text));
    expect(written).toHaveLength(2);
    expect(said).toEqual(["omega chat: the limit is not in force.", "two rows\nof one text"]);
    expect(process.stderr.write).not.toBe(plain);
    process.stderr.write("later\n");
    expect(said).toHaveLength(2);
  });

  it("keeps no clock, no empty row and no warning of Node", () => {
    start();
    for (const text of [
      "\r\u001B[2K  starting Omega… 1.2s",
      "\n",
      "(node:12) ExperimentalWarning: x\n",
      "(Use `node --trace-warnings ...`)\n",
    ])
      process.stderr.write(text);
    const said = vi.fn();
    chatTells(said);
    expect(said).not.toHaveBeenCalled();
  });

  it("gives back only what no screen shows when the start ends without a chat", () => {
    start();
    process.stderr.write("stands in the shell\n");
    sayInChat("only on the second screen");
    expect(neverSaid()).toBe("only on the second screen\n");
    expect(neverSaid()).toBe("");
  });

  it("tells the chat at once while it stands, and leaves a line to the terminal while none does", () => {
    expect(toldInChat("a new version\n")).toBe(false);
    const said: string[] = [];
    chatTells((text) => said.push(text));
    expect(said).toEqual([]); // nobody was keeping
    expect(toldInChat("a new version\n")).toBe(true);
    sayInChat("and this");
    expect(said).toEqual(["a new version", "and this"]);
  });
});
