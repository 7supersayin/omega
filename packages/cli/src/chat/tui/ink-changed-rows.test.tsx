/**
 * What our copy of Ink writes for a new frame: only the rows that changed. A key changes one row of twenty; over a slow line the
 * whole frame would make every letter wait. And what a key does is drawn right behind the key, not with the next frame.
 */
import { EventEmitter } from "node:events";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** Ink paints nothing when it believes it runs in CI (read once at import), so it is pinned off before Ink loads. */
const savedCiEnv = vi.hoisted(() => {
  const saved = { CI: process.env.CI, CONTINUOUS_INTEGRATION: process.env.CONTINUOUS_INTEGRATION };
  process.env.CI = "false";
  process.env.CONTINUOUS_INTEGRATION = "false";
  return saved;
});

import { Terminal } from "@xterm/headless";
import { useState } from "react";
import { Box, render, Static, Text, useCursor, useInput, useStdout } from "ink";
import { useTerminalInputGuard } from "./use-terminal-input-guard.js";

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const clean of cleanups.splice(0)) clean();
});
afterAll(() => {
  for (const [key, value] of Object.entries(savedCiEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

const COLUMNS = 40;
const ROWS = 16;

class Window extends EventEmitter {
  readonly isTTY = true;
  readonly columns = COLUMNS;
  readonly rows = ROWS;
  written = "";
  readonly terminal = new Terminal({
    cols: COLUMNS,
    rows: ROWS,
    scrollback: 2_000,
    allowProposedApi: true,
    convertEol: true,
  });
  write = (chunk: string): boolean => {
    this.written += chunk;
    this.terminal.write(chunk);
    return true;
  };
  /** Another program writes over the window. */
  scribble = (text: string) => new Promise<void>((resolve) => this.terminal.write(text, resolve));
  async lines(): Promise<string[]> {
    await this.scribble("");
    const { active } = this.terminal.buffer;
    return Array.from(
      { length: active.length },
      (_, row) => active.getLine(row)?.translateToString(true) ?? "",
    );
  }
  async cursor(): Promise<{ x: number; y: number }> {
    await this.scribble("");
    const { active } = this.terminal.buffer;
    return { x: active.cursorX, y: active.baseY + active.cursorY };
  }
}

class Keys extends EventEmitter {
  readonly isTTY = true;
  readonly isRaw = true;
  private pending = "";
  setRawMode(): void {}
  setEncoding(): void {}
  ref(): void {}
  unref(): void {}
  resume(): void {}
  pause(): void {}
  read(): string | null {
    const chunk = this.pending;
    this.pending = "";
    return chunk === "" ? null : chunk;
  }
  press(chunk: string): void {
    this.pending += chunk;
    this.emit("readable");
  }
}

/** Draws what waits for its turn, so that no test waits for a clock. */
let paintPending: () => boolean = () => true;

interface Shown {
  readonly printed: readonly string[];
  readonly frame: readonly string[];
  /** Where the cursor stands in the frame, or nowhere. */
  readonly cursor: { readonly x: number; readonly y: number } | undefined;
}

function Chat({ printed, frame, cursor }: Shown) {
  ({ paintPending } = useStdout());
  useCursor().setCursorPosition(cursor);
  return (
    <>
      <Static items={[...printed]}>{(line) => <Text key={line}>{line}</Text>}</Static>
      <Box flexDirection="column">
        {frame.map((line, row) => (
          <Text key={row} wrap="truncate">
            {line === "" ? " " : line}
          </Text>
        ))}
      </Box>
    </>
  );
}

function open(first: Shown) {
  const window = new Window();
  const app = render(<Chat {...first} />, {
    stdout: window as unknown as NodeJS.WriteStream,
    stdin: new Keys() as unknown as NodeJS.ReadStream,
    patchConsole: false,
    exitOnCtrlC: false,
  });
  cleanups.push(() => {
    app.unmount();
    window.terminal.dispose();
  });
  const show = (next: Shown): string => {
    window.written = "";
    app.rerender(<Chat {...next} />);
    paintPending();
    return window.written;
  };
  return { window, show };
}

const frameOf = (count: number, change: Readonly<Record<number, string>> = {}): string[] =>
  Array.from({ length: count }, (_, row) => change[row] ?? `frame row ${row}`);

describe("the rows of a frame that are written", () => {
  it("are the changed ones", async () => {
    const cursor = { x: 3, y: 10 };
    const { window, show } = open({ printed: ["one", "two"], frame: frameOf(12), cursor });
    await pause(10);
    const written = show({
      printed: ["one", "two"],
      frame: frameOf(12, { 10: "typed" }),
      cursor: { x: 5, y: 10 },
    });
    expect(written).toContain("typed");
    expect(written).not.toContain("frame row");
    expect(written.length).toBeLessThan(80);
    expect((await window.lines()).slice(0, 14)).toEqual([
      "one",
      "two",
      ...frameOf(12, { 10: "typed" }),
    ]);
    expect(await window.cursor()).toEqual({ x: 5, y: 12 });
  });

  it("are all from the first changed one on when the frame gets higher", async () => {
    const { window, show } = open({ printed: ["one"], frame: frameOf(8), cursor: { x: 0, y: 7 } });
    await pause(10);
    const next = [...frameOf(6), "a new row", "frame row 6", "frame row 7"];
    const written = show({ printed: ["one"], frame: next, cursor: { x: 2, y: 8 } });
    expect(written).not.toContain("frame row 5");
    expect((await window.lines()).slice(0, 10)).toEqual(["one", ...next]);
    expect(await window.cursor()).toEqual({ x: 2, y: 9 });
  });

  it("stand right when an empty row and more come below the frame at the bottom of the window", async () => {
    const printed = Array.from({ length: 20 }, (_, index) => `printed ${index}`);
    const { window, show } = open({ printed, frame: frameOf(4), cursor: { x: 2, y: 1 } });
    await pause(10);
    const more = [...frameOf(4), "", "a hint"];
    show({ printed, frame: more, cursor: { x: 2, y: 1 } });
    expect((await window.lines()).slice(0, 26)).toEqual([...printed, ...more]);
    const typed = [...frameOf(4, { 1: "typed" }), "", "a hint"];
    show({ printed, frame: typed, cursor: { x: 5, y: 1 } });
    expect((await window.lines()).slice(0, 26)).toEqual([...printed, ...typed]);
    expect(await window.cursor()).toEqual({ x: 5, y: 21 });
  });

  it("are all of them after a second, because something else may have written over one", async () => {
    const { window, show } = open({ printed: [], frame: frameOf(6), cursor: { x: 0, y: 5 } });
    await pause(10);
    await window.scribble("\u001B7\u001B[2;1Hwritten by somebody else\u001B8");
    show({ printed: [], frame: frameOf(6, { 5: "a" }), cursor: { x: 1, y: 5 } });
    await pause(950);
    show({ printed: [], frame: frameOf(6, { 5: "ab" }), cursor: { x: 2, y: 5 } });
    expect((await window.lines()).slice(0, 6)).toEqual(frameOf(6, { 5: "ab" }));
  });

  it("leave the terminal as whole frames would, whatever changes", async () => {
    let seed = 11;
    const random = (below: number): number => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return Math.floor((seed / 2_147_483_648) * below);
    };
    const words = [
      "",
      "short",
      "a row with some words",
      "x".repeat(COLUMNS),
      "x".repeat(COLUMNS - 1),
      "wide 漢字 signs",
      "\u001B[31mred\u001B[39m and plain",
      "y".repeat(COLUMNS + 9),
    ];
    let printed: string[] = [];
    let frame = frameOf(5);
    let cursor: Shown["cursor"] = { x: 0, y: 4 };
    const { window, show } = open({ printed, frame, cursor });
    await pause(10);
    for (let step = 0; step < 300; step += 1) {
      const what = random(10);
      frame = [...frame];
      if (what < 5) frame[random(frame.length)] = words[random(words.length)]!;
      else if (what === 5 && frame.length < ROWS - 2)
        frame.splice(random(frame.length + 1), 0, words[random(words.length)]!);
      else if (what === 6 && frame.length > 2) frame.splice(random(frame.length), 1);
      else if (what === 7) printed = [...printed, `printed ${printed.length}`];
      cursor = random(8) === 0 ? undefined : { x: random(COLUMNS - 1), y: random(frame.length) };
      show({ printed, frame, cursor });
      const lines = await window.lines();
      const seen = frame.map((line) =>
        line === "y".repeat(COLUMNS + 9)
          ? "y".repeat(COLUMNS - 1) + "…"
          : line.replaceAll(/\u001B\[\d+m/gu, ""),
      );
      expect(lines.slice(0, printed.length + frame.length), `step ${step}`).toEqual([
        ...printed,
        ...seen,
      ]);
      expect(lines.slice(printed.length + frame.length).join(""), `below, step ${step}`).toBe("");
      if (cursor !== undefined)
        expect(await window.cursor(), `cursor, step ${step}`).toEqual({
          x: cursor.x,
          y: printed.length + cursor.y,
        });
    }
  });
});

describe("what a key does", () => {
  // Only the clock the frames are paced by is a test's own: a paint takes no time on it, so a busy host does not make the
  // key painter wait for the cost of its last paint. The pauses between keys move it on as much as the real clock.
  beforeEach(() => void vi.useFakeTimers({ toFake: ["performance"] }));
  afterEach(() => void vi.useRealTimers());
  /** A box that takes letters, and something beside it that changes. */
  function Typed({ clock }: { readonly clock: number }) {
    const [text, setText] = useState("");
    useTerminalInputGuard({
      exitWindowMs: 1_000,
      onExit: () => undefined,
      takesText: () => true,
      onMouse: () => {
        setText((before) => `${before}^`);
        return true;
      },
    });
    useInput((input) => setText((before) => before + input));
    return <Text>{`> ${text} ${clock}`}</Text>;
  }

  function openTyped() {
    const window = new Window();
    const keys = new Keys();
    const app = render(<Typed clock={0} />, {
      stdout: window as unknown as NodeJS.WriteStream,
      stdin: keys as unknown as NodeJS.ReadStream,
      patchConsole: false,
      exitOnCtrlC: false,
    });
    cleanups.push(() => {
      app.unmount();
      window.terminal.dispose();
    });
    /** Another frame is drawn at once, so the next one is 34 ms away, and then the key comes. */
    const press = async (key: string, clock: number): Promise<string | undefined> => {
      await pause(60);
      vi.advanceTimersByTime(60);
      app.rerender(<Typed clock={clock} />);
      keys.press(key);
      for (let turn = 0; turn < 4; turn += 1) {
        await new Promise((resolve) => setImmediate(resolve));
      }
      return (await window.lines())[0];
    };
    return { press };
  }

  it("is drawn right behind the key, also when a frame was drawn just before", async () => {
    const { press } = openTyped();
    let typed = "";
    for (const [index, letter] of [..."quick"].entries()) {
      typed += letter;
      expect(await press(letter, index + 1)).toBe(`> ${typed} ${index + 1}`);
    }
  });

  it("is drawn right behind a turn of the wheel here, and at the pace of the other frames over ssh", async () => {
    const wheel = "\u001B[<64;20;12M";
    vi.stubEnv("SSH_CONNECTION", undefined);
    vi.stubEnv("SSH_TTY", undefined);
    try {
      const { press } = openTyped();
      expect(await press(wheel, 1)).toBe("> ^ 1");
      vi.stubEnv("SSH_CONNECTION", "10.0.0.1 50000 10.0.0.2 22");
      expect(await press(wheel, 2)).toBe("> ^ 2");
      expect(await press("a", 3)).toBe("> ^^a 3");
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
