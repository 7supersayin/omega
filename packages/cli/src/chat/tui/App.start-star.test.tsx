/**
 * The first rows of a chat in a real window: two or three of them in every size, in the same place until somebody speaks, and the message box
 * stays where it is. The star of the start gave its rows to the chat.
 */
import { messageBoxAt } from "./message-box.test-helper.js";
import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** Ink reads both once: whether it runs in CI, where it paints nothing, and whether this terminal folds its rows when it becomes narrower. */
const saved = vi.hoisted(() => {
  const before = {
    CI: process.env.CI,
    CONTINUOUS_INTEGRATION: process.env.CONTINUOUS_INTEGRATION,
    KITTY_WINDOW_ID: process.env.KITTY_WINDOW_ID,
    TMUX: process.env.TMUX,
  };
  Object.assign(process.env, {
    CI: "false",
    CONTINUOUS_INTEGRATION: "false",
    KITTY_WINDOW_ID: "1",
  });
  delete process.env.TMUX;
  return before;
});

import { Terminal } from "@xterm/headless";
import { render } from "ink";
import { TRUSTED_FROM_NOW_ON } from "../trust-answer-kept.js";
import { ChatApp } from "./App.js";
import { forgetStar } from "./components/StartStar.js";
import { createMockTuiController } from "./mock-controller.js";
import { rowsAboveStart, starSize } from "./start-picture.js";
import { setTuiColourDepth, tuiColourDepth } from "./theme.js";
import type { TuiEventHandlers, TuiMessage } from "./types.js";

/** A window: all that Ink writes goes to a terminal without a screen, which folds its rows as a real one does. */
class Window extends EventEmitter {
  readonly isTTY = true;
  readonly terminal: Terminal;
  constructor(
    public columns: number,
    public rows: number,
  ) {
    super();
    this.terminal = new Terminal({
      cols: columns,
      rows,
      scrollback: 5000,
      allowProposedApi: true,
      convertEol: true,
    });
  }
  write = (chunk: string): boolean => {
    this.terminal.write(chunk);
    return true;
  };
  private unseen: { readonly columns: number; readonly rows: number } | undefined;
  /** The window has another size, and the program has not heard of it yet. What was written before stands in it by then. */
  resize(columns: number, rows: number): void {
    this.terminal.write("", () => {
      this.terminal.resize(columns, rows);
      this.unseen = { columns, rows };
      setTimeout(() => this._refreshSize(), 300);
    });
  }
  _refreshSize(): void {
    if (this.unseen === undefined) return;
    Object.assign(this, this.unseen);
    this.unseen = undefined;
    this.emit("resize");
  }
  /** Every row, also those that went out at the top. */
  all(): string[] {
    const { active } = this.terminal.buffer;
    return Array.from(
      { length: active.length },
      (_, row) => active.getLine(row)?.translateToString(true) ?? "",
    );
  }
}

class Keys extends EventEmitter {
  readonly isTTY = true;
  private pending: string | null = null;
  setRawMode(): void {}
  setEncoding(): void {}
  ref(): void {}
  unref(): void {}
  resume(): void {}
  pause(): void {}
  read(): string | null {
    const chunk = this.pending;
    this.pending = null;
    return chunk;
  }
  press(chunk: string): void {
    this.pending = chunk;
    this.emit("readable");
  }
}

const STATUS = { model: "stand-in", branch: "main" } as unknown as Parameters<
  typeof ChatApp
>[0]["initialStatus"];
const NEWS = [
  "You always see what runs and what Omega may do",
  "Down lists what runs, with a line to stop it",
  "In many terminals a named file is a link",
];
const STAR = /[▖▗▘▙▚▛▜▝▞▟▀▄▌▐█\u{1fb00}-\u{1fb3b}]/u;
const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
/** Not the half rows above and below a surface. */
const starRows = (rows: readonly string[]): number =>
  rows.filter((row) => STAR.test(row) && !/^ *(?:▄+|▀+) *$/u.test(row)).length;
/** The place of the last one of which this is true. */
const lastAt = (all: readonly string[], is: (one: string) => boolean): number =>
  all.map(is).lastIndexOf(true);
const boxAt = (rows: readonly string[]): number => messageBoxAt(rows);

const cleanups: (() => void)[] = [];
const depth = tuiColourDepth();
beforeEach(() => {
  forgetStar();
  setTuiColourDepth("truecolor");
});
afterEach(() => cleanups.splice(0).forEach((clean) => clean()));
afterAll(() => {
  setTuiColourDepth(depth);
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

/** The first start after an update, in a window of this size. */
async function start(
  columns: number,
  rows: number,
  {
    more = {},
    atBottom = false,
    status = {},
  }: {
    readonly more?: Readonly<Record<string, string>>;
    readonly atBottom?: boolean;
    readonly status?: object;
  } = {},
) {
  const home = mkdtempSync(path.join(tmpdir(), "omega-star-"));
  writeFileSync(
    path.join(home, "chat-input-history.jsonl"),
    `${JSON.stringify({ at: "2026-01-01T00:00:00.000Z", text: "hello" })}\n`,
  );
  const window = new Window(columns, rows),
    keys = new Keys();
  let handlers: TuiEventHandlers | undefined;
  const base = createMockTuiController({ schedule: () => {} });
  const controller = {
    ...base,
    start(h: TuiEventHandlers) {
      handlers = h;
      base.start(h);
    },
  };
  const app = render(
    <ChatApp
      controller={controller}
      initialStatus={{ ...STATUS, ...status }}
      workspaceRoot={home}
      version="1.14.2"
      news={NEWS}
      show="arrives"
      fullscreen={atBottom}
      env={{
        OMEGA_HOME: home,
        HOME: home,
        TERM: "xterm-kitty",
        COLORTERM: "truecolor",
        LANG: "en_US.UTF-8",
        ...more,
      }}
    />,
    {
      stdout: window as unknown as NodeJS.WriteStream,
      stderr: window as unknown as NodeJS.WriteStream,
      stdin: keys as unknown as NodeJS.ReadStream,
      exitOnCtrlC: false,
      patchConsole: false,
    },
  );
  cleanups.push(() => {
    app.unmount();
    app.cleanup();
    window.terminal.dispose();
    rmSync(home, { recursive: true, force: true });
  });
  await vi.waitFor(() => expect(boxAt(window.all())).toBeGreaterThan(0), { timeout: 8_000 });
  await pause(400);
  return {
    window,
    home,
    keys,
    say: (message: TuiMessage) => handlers!.onMessage(message),
    above: () => window.terminal.buffer.active.baseY,
  };
}

const headOf = (rows: readonly string[]): number => rows.findIndex((row) => row.includes("Omega 1.14.2"));

describe("the model in the first row", () => {
  it.each([
    [" · no model yet", "while no account is connected", { model: "echo", keylessFallback: true }],
    [" · Opus 5.6", "once a model answers", { model: "claude-opus-5-6" }],
    ["", "before it is known", { model: "echo" }],
  ])("ends with '%s' %s", async (says, _when, status) => {
    const { window } = await start(120, 34, { atBottom: true, status });
    await vi.waitFor(
      () => expect(window.all()[headOf(window.all())]!.trimEnd()).toMatch(new RegExp(`Omega 1\\.14\\.2 in omega-star-\\w+, main${says}$`, "u")),
      { timeout: 5_000 },
    );
  }, 30_000);
});

describe("the first rows of a chat", () => {
  const SIZES = [
    [221, 61],
    [160, 45],
    [120, 36],
    [80, 24],
    [59, 24],
  ] as const;

  it.each(SIZES)(
    "are the name and what is new in a window of %i by %i, with nothing drawn beside or above them, and stay when a key comes",
    async (columns, rows) => {
      for (const atBottom of [true, false]) {
        const { window, keys, above } = await start(columns, rows, { atBottom });
        const before = window.all();
        expect(above()).toBe(0);
        expect(starRows(before)).toBe(0);
        const head = headOf(before);
        expect(head).toBeLessThanOrEqual(rowsAboveStart(starSize("arrives", columns, rows, atBottom), columns, rows));
        const filled = before.slice(0, boxAt(before) - 1).filter((row) => row.trim() !== "");
        expect(filled.length).toBeLessThanOrEqual(3);
        expect(before[head + 1]! + before[head + 2]!).toContain("New  You always see what runs");
        keys.press("h");
        await vi.waitFor(() => expect(window.all().some((row) => /^[ │]*(?:You +)?h/u.test(row))).toBe(true), { timeout: 8_000 });
        expect(above()).toBe(0);
        expect(window.all().filter((row) => row.includes("Omega 1.14.2"))).toHaveLength(1);
        expect(boxAt(window.all())).toBe(boxAt(before));
      }
    },
    40_000,
  );

  it.each(SIZES)(
    "stay in a window of %i by %i with the message box at the bottom when somebody speaks, and what is new goes",
    async (columns, rows) => {
      const { window, say, above } = await start(columns, rows, { atBottom: true });
      const before = window.all();
      expect(before).toHaveLength(rows);
      expect(boxAt(before)).toBeGreaterThan(rows - 6);
      say({ id: "u1", role: "user", text: "hello" });
      await vi.waitFor(() => expect(window.all().join("\n")).toMatch(/You {2}.*hello/u), { timeout: 8_000 });
      const after = window.all();
      expect(above()).toBe(0);
      expect(boxAt(after)).toBe(boxAt(before));
      // The chat begins at the top of the window, below its first line.
      expect(headOf(after)).toBeLessThanOrEqual(1);
      expect(after.findIndex((row) => row.includes("hello"))).toBeLessThan(5);
      expect(after.join("\n")).not.toContain("You always see what runs"); // what is new belongs to the start
    },
    30_000,
  );

  it("stay where they are while a list stands over the message box", async () => {
    const { window, keys } = await start(80, 24, { atBottom: true });
    const before = window.all();
    keys.press("\u001b[B");
    await vi.waitFor(() => expect(window.all().join("\n")).toContain("All steps of this chat"), { timeout: 8_000 });
    expect(headOf(window.all())).toBe(headOf(before));
    keys.press("\u001b");
    await vi.waitFor(() => expect(window.all().join("\n")).not.toContain("All steps of this chat"), { timeout: 8_000 });
    expect(headOf(window.all())).toBe(headOf(before));
  }, 30_000);

  it("have the answer about trust below them, once", async () => {
    const { window, keys, say } = await start(80, 24);
    say({ id: "trust-1", role: "system", text: TRUSTED_FROM_NOW_ON });
    await vi.waitFor(() => expect(window.all().join("\n")).toContain(TRUSTED_FROM_NOW_ON), { timeout: 2_000 });
    keys.press("h");
    await vi.waitFor(() => expect(window.all().some((row) => /^[ │]*(?:You +)?h/u.test(row))).toBe(true), { timeout: 8_000 });
    await pause(300);
    expect(window.all().filter((row) => row.includes(TRUSTED_FROM_NOW_ON))).toHaveLength(1);
  }, 30_000);

  it("are there once when the window becomes narrower, also when the program hears of it late", async () => {
    const { window } = await start(140, 45, { atBottom: true });
    window.resize(90, 45);
    await vi.waitFor(() => expect(window.columns).toBe(90), { timeout: 8_000 });
    await pause(1_000);
    expect(window.all().filter((row) => row.includes("Omega 1.14.2"))).toHaveLength(1);
  }, 30_000);
});

describe("the first screen of a home that has not been told about usage data", () => {
  const more = {
    OMEGA_POSTHOG_KEY: "test-fixture-public-project-key",
    OMEGA_POSTHOG_HOST: "http://127.0.0.1:9",
  };
  const told = (home: string): unknown =>
    (
      JSON.parse(readFileSync(path.join(home, "telemetry.json"), "utf8")) as Record<string, unknown>
    )["noticeShown"];
  const words = (rows: readonly string[]): string => rows.join(" ").replace(/\s+/gu, " ");

  it.each([
    [160, 45],
    [80, 24],
    [70, 24],
    [59, 24],
  ])(
    "says below the first lines that it is sent and how to turn it off, and keeps that it was said, in a window of %i by %i",
    async (columns, rows) => {
      const { window, home, above } = await start(columns, rows, { more });
      const all = window.all();
      expect(words(all)).toContain(
        "It sends usage and crash data, no text or files. To stop that, in a terminal: omega telemetry off",
      );
      expect(told(home)).toBe(true);
      expect(above()).toBe(0);
      expect(lastAt(all, (row) => row !== "") + 1).toBeLessThan(rows);
    },
    30_000,
  );

  it.each([{ OMEGA_TELEMETRY: "0" }, { DO_NOT_TRACK: "1" }, { OMEGA_POSTHOG_KEY: "" }])(
    "says nothing with %j",
    async (off) => {
      const { window } = await start(80, 24, { more: { ...more, ...off } });
      expect(window.all().join(" ")).not.toContain("usage and crash data");
    },
    30_000,
  );
});
