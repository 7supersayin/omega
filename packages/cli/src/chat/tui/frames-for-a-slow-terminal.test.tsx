/** A terminal takes the frames more slowly than they come: the next one waits until it has the last, and shows the newest state then. */
import { EventEmitter } from "node:events";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

/** In CI Ink draws no frame. It looks once, when it is loaded. */
const saved = vi.hoisted(() => {
  const was = { CI: process.env.CI, CONTINUOUS_INTEGRATION: process.env.CONTINUOUS_INTEGRATION };
  process.env.CI = "false";
  process.env.CONTINUOUS_INTEGRATION = "false";
  return was;
});

import { Box, render, Static, Text, useStdout } from "ink";

afterAll(() => {
  for (const [key, value] of Object.entries(saved))
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
});
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const [COLUMNS, ROWS] = [40, 8];
const FRAME_START = "\u001b[?2026h";

/** `writableLength` is what a stream says of the bytes that the terminal has not taken. The test sets it. */
class Terminal extends EventEmitter {
  readonly isTTY = true;
  readonly columns = COLUMNS;
  readonly rows = ROWS;
  written = "";
  waits = 0;
  looks = 0;
  get writableLength(): number {
    this.looks += 1;
    return this.waits;
  }
  write = (chunk: string, done?: () => void): boolean => {
    this.written += chunk;
    done?.();
    return true;
  };
  take(): string {
    const { written } = this;
    this.written = "";
    return written;
  }
}
type Paint = ReturnType<typeof useStdout>["paintPending"];

function open(rows = ROWS) {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  const terminal = new Terminal();
  let paint: Paint = () => true;
  let print: (text: string) => void = () => {};
  const View = ({
    says,
    printed = [],
  }: {
    readonly says: string;
    readonly printed?: readonly string[];
  }) => {
    ({ paintPending: paint, write: print } = useStdout());
    return (
      <>
        {printed.length > 0 && (
          <Static items={[...printed]}>{(line) => <Text key={line}>{line}</Text>}</Static>
        )}
        <Box height={rows} width={COLUMNS}>
          <Text>{says}</Text>
        </Box>
      </>
    );
  };
  const app = render(<View says="state 0" />, {
    stdout: terminal as unknown as NodeJS.WriteStream,
    exitOnCtrlC: false,
    patchConsole: false,
  });
  cleanups.push(() => {
    app.unmount();
    app.cleanup();
  });
  const say = (says: string, printed?: readonly string[]) =>
    app.rerender(<View says={says} {...(printed !== undefined ? { printed } : {})} />);
  // Ink owns the screen from the second frame on, and none rests any more.
  say("state 1");
  vi.advanceTimersByTime(2_000);
  expect(terminal.take()).toContain("state 1");
  return {
    terminal,
    app,
    say,
    paint: (now?: boolean | "soon") => paint(now),
    print: (text: string) => print(text),
  };
}
const frames = (written: string): number => written.split(FRAME_START).length - 1;

describe("a terminal that has not taken the last frame", () => {
  it("gets one frame afterwards, with the newest state", () => {
    const { terminal, say } = open();
    terminal.waits = 5_000;
    for (let state = 2; state <= 11; state += 1) {
      say(`state ${state}`);
      vi.advanceTimersByTime(5);
    }
    expect(terminal.take(), "while it is behind").toBe("");
    terminal.waits = 0;
    vi.advanceTimersByTime(4);
    const written = terminal.take();
    expect(frames(written)).toBe(1);
    expect(written).toContain("state 11");
    vi.advanceTimersByTime(1_000);
    expect(terminal.take()).toBe("");
  });

  it("gets the frame for a key as soon as it can take one, however many keys come", () => {
    const { terminal, say, paint } = open();
    terminal.waits = 5_000;
    for (let key = 1; key <= 30; key += 1) {
      say(`key ${key}`);
      paint("soon");
      vi.advanceTimersByTime(1);
    }
    expect(terminal.take(), "while it is behind").toBe("");
    terminal.waits = 0;
    vi.advanceTimersByTime(4);
    const written = terminal.take();
    expect(frames(written)).toBe(1);
    expect(written).toContain("key 30");
    say("key 31"); // right behind that frame, before its turn
    paint("soon");
    expect(terminal.take()).toContain("key 31");
  });

  it("gets what somebody decides on at once, as before", () => {
    for (const now of [undefined, true] as const) {
      const { terminal, say, paint } = open();
      terminal.waits = 5_000;
      say("may it run?");
      expect(terminal.take()).toBe("");
      expect(paint(now)).toBe(true);
      expect(terminal.take()).toContain("may it run?");
    }
  });

  it("gets the last frame of the program before the program ends", () => {
    const { terminal, say, app } = open();
    terminal.waits = 5_000;
    say("goodbye");
    expect(terminal.take()).toBe("");
    app.unmount();
    expect(terminal.take()).toContain("goodbye");
  });

  it("gets what is printed for good at once", () => {
    const { terminal, say, print } = open(3);
    terminal.waits = 5_000;
    say("state 2", ["an answer that stays"]);
    expect(terminal.take()).toContain("an answer that stays");
    print("a line from outside\n");
    expect(terminal.take()).toContain("a line from outside");
  });

  it("is looked at less often when it takes nothing for long", () => {
    const { terminal, say } = open();
    terminal.waits = 5_000;
    say("state 2");
    vi.advanceTimersByTime(200);
    terminal.looks = 0;
    vi.advanceTimersByTime(10_000);
    expect(terminal.looks).toBeLessThanOrEqual(400);
    expect(terminal.take()).toBe("");
    terminal.waits = 0;
    vi.advanceTimersByTime(25);
    expect(terminal.take()).toContain("state 2");
  });
});

it("a terminal that keeps up gets each frame as before", () => {
  const { terminal, say, paint } = open();
  say("state 2");
  expect(terminal.take()).toContain("state 2");
  say("state 3");
  expect(terminal.take(), "it waits for its turn").toBe("");
  vi.advanceTimersByTime(34);
  expect(terminal.take()).toContain("state 3");
  say("state 4");
  expect(paint("soon")).toBe(true);
  expect(terminal.take()).toContain("state 4");
});
