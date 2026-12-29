import { closeSync, mkdtempSync, openSync, readFileSync, rmSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { WriteStream } from "node:tty";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OutputMaskStream } from "../../output-mask-stream.js";
import { WIDTH_QUERY } from "./sign-widths.js";
import {
  DA1_QUERY,
  nodeTerminalBackgroundIo,
  OSC11_QUERY,
  writeToTerminal,
} from "./terminal-background.js";
import {
  consumeKeyboardEnhanceRestore,
  disableKeyboardEnhance,
  enableKeyboardEnhance,
  KEYBOARD_ENHANCE_DISABLE,
  KEYBOARD_ENHANCE_ENABLE,
  writeTtyControlSequence,
} from "./terminal-input.js";

// A file stands for the terminal, so what reached it can be read.
vi.mock("node:tty", async (original) => ({
  ...(await original<typeof import("node:tty")>()),
  isatty: () => true,
}));

const QUESTION = OSC11_QUERY + DA1_QUERY;

describe("the question for the terminal's background", () => {
  let folder: string;
  let file: string;
  let fd: number;
  beforeEach(() => {
    folder = mkdtempSync(path.join(tmpdir(), "omega-terminal-question-"));
    file = path.join(folder, "terminal");
    fd = openSync(file, "w");
  });
  afterEach(() => {
    closeSync(fd);
    rmSync(folder, { recursive: true, force: true });
  });

  /** The chat's stdout: every write goes through the mask, which holds back what can be the start of a key. */
  function maskedStdout(): NodeJS.WriteStream {
    const mask = new OutputMaskStream({
      always: ["c0ffee-made-up-value"],
      triggers: [],
      gated: () => [],
      placeholder: "[hidden]",
    });
    const write = (text: string): boolean => {
      writeSync(fd, mask.push(text));
      return true;
    };
    return { isTTY: true, fd, write } as unknown as NodeJS.WriteStream;
  }

  it("reaches the terminal whole at once, with its last letter", () => {
    const stdin = { isTTY: true } as unknown as NodeJS.ReadStream;
    nodeTerminalBackgroundIo(stdin, maskedStdout()).write(QUESTION);
    expect(readFileSync(file, "latin1")).toBe(QUESTION);
  });

  it("goes out as text of the stream itself on Windows, whose console reads bytes in its own code page", () => {
    const written = vi.spyOn(WriteStream.prototype, "write").mockReturnValue(true);
    const over = vi.fn();
    const stdout: NodeJS.WriteStream = Object.create(WriteStream.prototype, { fd: { value: fd } });
    stdout.write = over;
    try {
      writeToTerminal(stdout, WIDTH_QUERY, "win32");
      expect(written.mock.calls).toEqual([[WIDTH_QUERY]]);
      expect(readFileSync(file, "utf8")).toBe("");
      writeToTerminal(stdout, WIDTH_QUERY, "linux");
      expect(readFileSync(file, "utf8")).toBe(WIDTH_QUERY);
      expect(written).toHaveBeenCalledTimes(1);
      expect(over).not.toHaveBeenCalled();
    } finally {
      written.mockRestore();
    }
  });

  it("a mode waits behind a picture on its way, but not once the shell or an editor gets the terminal", () => {
    const queue: string[] = [];
    const taken: (() => void)[] = [];
    const busy = Object.assign(
      Object.create({
        write: (text: string, done: () => void) => {
          queue.push(text);
          taken.push(done);
        },
      }) as NodeJS.WriteStream,
      { isTTY: true, fd, writableLength: 9_000 },
    );
    const exits = process.listenerCount("exit");
    writeTtyControlSequence(busy, "[paste on]"); // the first ones come before the keys are asked for
    enableKeyboardEnhance(busy);
    writeTtyControlSequence(busy, "[mouse off]");
    expect(queue).toEqual(["[paste on]", KEYBOARD_ENHANCE_ENABLE, "[mouse off]"]);
    expect(readFileSync(file, "utf8")).toBe("");
    for (const done of taken.splice(0)) done(); // the terminal has them; another part of the picture is still on its way
    disableKeyboardEnhance(busy, true);
    writeTtyControlSequence(busy, "[own screen off]");
    expect(readFileSync(file, "utf8")).toBe(`${KEYBOARD_ENHANCE_DISABLE}[own screen off]`);
    enableKeyboardEnhance(busy);
    expect(queue).toHaveLength(4);
    consumeKeyboardEnhanceRestore();
    for (const listener of process.listeners("exit").slice(exits)) process.off("exit", listener);
  });

  it("control: the masked stream alone holds the last letter back", () => {
    maskedStdout().write(QUESTION);
    expect(readFileSync(file, "latin1")).toBe(QUESTION.slice(0, -1));
  });
});
