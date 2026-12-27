import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import path from "node:path";
import { suspendTuiToShell } from "./suspend-to-shell.js";
import {
  consumeKeyboardEnhanceRestore,
  disableKeyboardEnhance,
  enableKeyboardEnhance,
  KEYBOARD_ENHANCE_DISABLE,
  stopWhenWritten,
  type TtyControlStream,
  whenWritten,
  writeTtyControlSequence,
} from "./terminal-input.js";

/** What the terminal has taken, and how much it takes at each try: nothing means that it is full. */
const terminal = vi.hoisted(() => ({ took: "", room: [] as number[] }));

const { readFileSync } = await vi.importActual<typeof import("node:fs")>("node:fs");
vi.mock("node:tty", async (original) => ({
  ...(await original<typeof import("node:tty")>()),
  isatty: () => true,
}));
vi.mock("node:fs", async (original) => ({
  ...(await original<typeof import("node:fs")>()),
  writeSync: (_fd: number, data: Uint8Array, from = 0): number => {
    const room = terminal.room.shift() ?? Number.POSITIVE_INFINITY;
    if (room === 0) throw Object.assign(new Error("full"), { code: "EAGAIN" });
    const piece = Buffer.from(data).subarray(from, from + room);
    terminal.took += piece.toString("latin1");
    return piece.length;
  },
}));

/** A terminal that waits for nothing: what it did not take at once goes to its stream. */
function output(): TtyControlStream & { readonly later: string[] } {
  const later: string[] = [];
  return {
    later,
    isTTY: true,
    fd: 1,
    write: (value) => later.push(Buffer.from(value).toString("latin1")),
  };
}

/** A terminal on a slow line: a large frame is on its way, and what comes behind it waits until `goOn`. */
function slowTerminal() {
  const queue: string[] = [];
  const dones: (() => void)[] = [];
  const goOn = () => dones.splice(0).forEach((done) => void done());
  slow.push(goOn);
  const out = Object.assign(
    Object.create({
      write: (text: string, done: () => void) => {
        queue.push(text);
        dones.push(done);
      },
    }) as TtyControlStream,
    { isTTY: true, fd: 1, writableLength: 9_000, _handle: { writeQueueSize: 9_000 } },
  );
  return { out, queue, goOn };
}
const slow: (() => void)[] = [];
afterEach(() => {
  for (const goOn of slow.splice(0)) goOn();
});

beforeEach(() => {
  terminal.took = "";
  terminal.room = [];
  consumeKeyboardEnhanceRestore();
});

describe("a terminal that is full for a moment", () => {
  it("takes the rest of a mode later, and never only its beginning", () => {
    const out = output();
    enableKeyboardEnhance(out);
    terminal.took = "";
    terminal.room = [3];
    writeTtyControlSequence(out, "[mouse off]");
    expect(terminal.took).toBe("[mo");
    expect(out.later).toEqual(["use off]"]);
    terminal.room = [0];
    writeTtyControlSequence(out, "[mouse on]");
    expect(out.later.at(-1)).toBe("[mouse on]");
  });

  it("gets every mode off before the shell has it: a stopped process writes nothing later", () => {
    const out = output();
    enableKeyboardEnhance(out);
    terminal.took = "";
    terminal.room = [0, 2, 0, 0];
    disableKeyboardEnhance(out, true);
    terminal.room = [0, 5, 0];
    writeTtyControlSequence(out, "[own screen off]");
    expect(terminal.took).toBe(`${KEYBOARD_ENHANCE_DISABLE}[own screen off]`);
    expect(out.later).toEqual([]);
  });

  it("is not waited for without end, and all the last orders have one limit together", () => {
    const out = output();
    enableKeyboardEnhance(out);
    terminal.room = Array(5_000).fill(0);
    const began = performance.now();
    disableKeyboardEnhance(out, true);
    const orders = ["[paste off]", "[mouse off]", "[own screen off]", "[cursor on]"];
    for (const order of orders) writeTtyControlSequence(out, order);
    expect(performance.now() - began).toBeLessThan(600); // each of them waited 300 ms
    expect(out.later).toEqual([KEYBOARD_ENHANCE_DISABLE, ...orders]);
  });

  it("gets nothing behind an order that it has only half: the rest would stand in the shell as letters", () => {
    const { out, queue } = slowTerminal();
    enableKeyboardEnhance(out);
    disableKeyboardEnhance(out); // out of the way
    Object.assign(out, { writableLength: 0 });
    enableKeyboardEnhance(out);
    queue.length = 0;
    terminal.took = "";
    terminal.room = [4, ...Array(5_000).fill(0)];
    const later: string[] = [];
    Object.assign(out, {
      write: (rest: Uint8Array) => {
        later.push(Buffer.from(rest).toString("latin1"));
        Object.assign(out, { writableLength: rest.length });
      },
    });
    disableKeyboardEnhance(out, true);
    terminal.room = [];
    writeTtyControlSequence(out, "[mouse off]");
    expect(terminal.took + later.join("") + queue.join("")).toBe(
      `${KEYBOARD_ENHANCE_DISABLE}[mouse off]`,
    );
    expect(terminal.took).toHaveLength(4);
  });
});

describe("a chat that closes behind a large frame", () => {
  it("switches the mouse off last: nothing goes past a mouse on that still waits", () => {
    const { out, queue, goOn } = slowTerminal();
    enableKeyboardEnhance(out);
    writeTtyControlSequence(out, "[mouse on]"); // a list was closed just now
    disableKeyboardEnhance(out);
    writeTtyControlSequence(out, "[mouse off]");
    expect(terminal.took).toBe("");
    expect(queue.slice(1)).toEqual(["[mouse on]", KEYBOARD_ENHANCE_DISABLE, "[mouse off]"]);
    goOn();
  });

  it("nor does it when the shell gets the terminal", () => {
    const { out, queue, goOn } = slowTerminal();
    enableKeyboardEnhance(out);
    writeTtyControlSequence(out, "[mouse on]");
    disableKeyboardEnhance(out, true);
    writeTtyControlSequence(out, "[mouse off]");
    expect(terminal.took).toBe("");
    expect(queue.at(-1)).toBe("[mouse off]");
    goOn();
  });

  it("nor when the process ends before the terminal has the frame: what waits is written first, once", () => {
    const { out, goOn } = slowTerminal();
    enableKeyboardEnhance(out);
    goOn();
    writeTtyControlSequence(out, "[mouse on]");
    terminal.took = "";
    const listeners = process.listeners("exit");
    const ending = process as { _exiting?: boolean };
    ending._exiting = true;
    try {
      disableKeyboardEnhance(out);
      writeTtyControlSequence(out, "[mouse off]");
      // Node goes on through the list it began with.
      (listeners.at(-1) as () => void)();
    } finally {
      ending._exiting = false;
    }
    expect(terminal.took).toBe(`[mouse on]${KEYBOARD_ENHANCE_DISABLE}[mouse off]`);
    expect(process.listeners("exit")).toHaveLength(listeners.length - 1);
  });
});

describe("who gives the terminal to others", () => {
  it("Ctrl+Z writes its last orders directly when the terminal stands still: a stopped process writes nothing later", () => {
    vi.useFakeTimers();
    try {
      const { out, queue, goOn } = slowTerminal();
      enableKeyboardEnhance(out);
      goOn(); // that one is through, a large frame is not
      queue.length = 0;
      const stop = vi.fn(() => true);
      suspendTuiToShell({
        stdout: out,
        isRawModeSupported: true,
        setRawMode: () => {},
        holdFrames: () => {},
        canResume: () => true,
        fullscreen: true,
        onResume: () => {},
        process: { prependOnceListener: () => {}, off: () => {}, kill: stop },
      });
      expect(terminal.took).toBe("");
      vi.advanceTimersByTime(300);
      expect(stop).toHaveBeenCalledTimes(1);
      expect(terminal.took).toContain(KEYBOARD_ENHANCE_DISABLE);
      expect(terminal.took).toContain("\u001b[?1049l");
      expect(queue).toEqual(["\u000f"]);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it("the editor for the message says so as well, and the chat that closes does not", () => {
    const app = readFileSync(path.join(import.meta.dirname, "App.tsx"), "utf8");
    const giving = app.slice(app.indexOf("const suspendTerminalForEditor ="));
    expect(giving.slice(0, 300)).toContain("disableKeyboardEnhance(stdout, true)");
    expect(app.match(/disableKeyboardEnhance\(\w+, true\)/gu)).toHaveLength(1);
    expect(app).toMatch(/whenWritten\(stdout, go\)[^\n]*suspendTerminalForEditor\(\)/u);
  });
});

describe("what waits for the terminal", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("goes on at once when nothing is held back, and after a third of a second when the terminal takes nothing", () => {
    const then = vi.fn();
    whenWritten(output(), then);
    expect(then).toHaveBeenCalledTimes(1);
    whenWritten(slowTerminal().out, then);
    vi.advanceTimersByTime(275);
    expect(then).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(25);
    expect(then).toHaveBeenCalledTimes(2);
  });

  it("waits longer on a slow line, for as long as the terminal goes on taking, and not without end", () => {
    const { out, goOn } = slowTerminal();
    const then = vi.fn();
    whenWritten(out, then);
    for (let at = 0; at < 6; at += 1) {
      vi.advanceTimersByTime(250);
      out._handle.writeQueueSize -= 100;
    }
    expect(then).not.toHaveBeenCalled();
    goOn();
    expect(then).toHaveBeenCalledTimes(1);
    whenWritten(out, then);
    for (let at = 0; at < 13; at += 1) {
      vi.advanceTimersByTime(250);
      out._handle.writeQueueSize -= 100;
    }
    expect(then).toHaveBeenCalledTimes(2);
  });

  it("does not wait once more for room in a terminal that stands still", () => {
    const { out } = slowTerminal();
    enableKeyboardEnhance(out);
    whenWritten(out, () => {
      terminal.room = Array(5_000).fill(0);
      disableKeyboardEnhance(out, true);
    });
    vi.advanceTimersByTime(300);
    expect(terminal.room.length).toBeGreaterThan(4_990);
  });

  it("is one stop for a key that is pressed again meanwhile, and none when the chat closes before that", () => {
    const { out, goOn } = slowTerminal();
    enableKeyboardEnhance(out);
    const stop = vi.fn(() => true);
    expect(stopWhenWritten(out, stop)).toBe(true);
    expect(stopWhenWritten(out, stop)).toBe(true);
    expect(stop).not.toHaveBeenCalled();
    goOn();
    expect(stop).toHaveBeenCalledTimes(1);
    expect(stopWhenWritten(output(), () => false)).toBe(false);
    stopWhenWritten(out, stop);
    disableKeyboardEnhance(out);
    goOn();
    vi.advanceTimersByTime(3_000);
    expect(stop).toHaveBeenCalledTimes(1);
  });
});
