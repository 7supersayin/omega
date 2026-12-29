/**
 * The scrolling chat: how many of its messages are there at a time and what a scrolled picture costs in a long chat, the way back to its newest
 * row, and quiet sentences that stand together.
 */
import { EventEmitter } from "node:events";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

const saved = vi.hoisted(() => {
  // Ink draws nothing between where it takes itself for a build machine, and chalk looks once whether colours are wanted.
  const env = {
    CI: process.env.CI,
    CONTINUOUS_INTEGRATION: process.env.CONTINUOUS_INTEGRATION,
    FORCE_COLOR: process.env.FORCE_COLOR,
  };
  Object.assign(process.env, { CI: "false", CONTINUOUS_INTEGRATION: "false", FORCE_COLOR: "3" });
  return env;
});
const work = vi.hoisted(() => ({ laidOut: 0, coloured: 0 }));
vi.mock("../markdown-format.js", async (original) => {
  const real = await original<typeof import("../markdown-format.js")>();
  return {
    ...real,
    withEvenGaps: (lines: readonly string[]) => ((work.laidOut += 1), real.withEvenGaps(lines)),
  };
});
vi.mock("../syntax-highlight.js", async (original) => {
  const real = await original<typeof import("../syntax-highlight.js")>();
  const highlightLines: typeof real.highlightLines = (lines, language) => (
    (work.coloured += 1), real.highlightLines(lines, language)
  );
  return { ...real, highlightLines };
});

import { Box, type DOMElement, render, renderToString, Text, useStdout } from "ink";
import { createRef, useRef } from "react";
import type { MouseButtonEvent } from "../mouse.js";
import type { WaysDown } from "../scroll-rows.js";
import { defaultTuiTheme } from "../theme.js";
import type { TuiMessage } from "../types.js";
import {
  useFullscreenTranscript,
  type FullscreenTranscript as Transcript,
} from "../use-fullscreen-transcript.js";
import {
  FullscreenTranscript,
  JumpToBottom,
  type JumpPill,
  jumpWords,
} from "./FullscreenTranscript.js";
import { Kept } from "./markdown-kept.js";

afterAll(() => {
  for (const [key, value] of Object.entries(saved))
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
});
const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()));

const plain = (picture: string): string => picture.replace(/\u001b\[[\d;:?]*[A-Za-z]/gu, "");
const nothing = (): void => {};

class Screen extends EventEmitter {
  readonly isTTY = true;
  writes = 0;
  constructor(
    readonly columns: number,
    readonly rows: number,
  ) {
    super();
  }
  write = (): boolean => {
    this.writes += 1;
    return true;
  };
}

const [COLUMNS, ROWS] = [120, 36];

interface Api {
  now?: Transcript;
  paint?: () => void;
}

function Chat({ messages, api }: { readonly messages: readonly TuiMessage[]; readonly api: Api }) {
  const { paintPending } = useStdout();
  api.paint = paintPending;
  const [regionRef, boxRef, liveRef] = [
    useRef<DOMElement>(null),
    useRef<DOMElement>(null),
    useRef<DOMElement>(null),
  ];
  const waysDown = useRef<WaysDown>({ hasKeys: true, escStops: false, hasMouse: true });
  const chat = useFullscreenTranscript({
    enabled: true,
    messages,
    columns: COLUMNS,
    layoutKey: "",
    fallbackViewportRows: ROWS - 6,
    windowHeight: ROWS,
    boxRef,
    liveRef,
    theme: defaultTuiTheme,
    isRead: false,
    motion: "off",
    waysDown,
    copy: () => [],
    copySaid: nothing,
  });
  api.now = chat;
  return (
    <Box flexDirection="column" height={ROWS} width={COLUMNS}>
      <FullscreenTranscript
        theme={defaultTuiTheme}
        messages={chat.visible}
        gap={chat.gap}
        regionRef={regionRef}
        viewportRef={chat.viewportRef}
        contentRef={chat.contentRef}
        columns={COLUMNS}
      />
      <Box height={5} flexShrink={0}>
        <Text>below</Text>
      </Box>
    </Box>
  );
}

const answer = (at: number): string =>
  [
    `## Part ${at}`,
    "",
    `The handler number ${at} reads the **cookie** and checks \`session.age\` against the limit in the settings.`,
    "",
    "1. first it reads the file",
    "2. then it checks `src/login.ts`",
    "",
    "```ts",
    `export const part${at} = (token: string) => serialize(token);`,
    `const again${at} = part${at}("x");`,
    "```",
    "",
    "| a | b |",
    "| --- | --- |",
    `| ${at} | two |`,
    "",
    "That is all of it.",
    "",
    "And a last line.",
  ].join("\n");
/** 500 messages, and more than 5,000 lines in them. */
const LONG_CHAT: readonly TuiMessage[] = Array.from(
  { length: 500 },
  (_, at): TuiMessage =>
    at % 2 === 0
      ? { id: `m${at}`, role: "user", text: `question ${at}\nand a second line of it` }
      : { id: `m${at}`, role: "assistant", text: answer(at) },
);

async function open(messages: readonly TuiMessage[]) {
  const stdout = new Screen(COLUMNS, ROWS);
  const api: Api = {};
  const instance = render(<Chat messages={messages} api={api} />, {
    stdout: stdout as unknown as NodeJS.WriteStream,
    patchConsole: false,
    maxFps: 0,
  });
  cleanups.push(() => {
    instance.unmount();
    instance.cleanup();
  });
  const settled = async (): Promise<void> => {
    for (let still = 0; still < 3; ) {
      const before = stdout.writes;
      await new Promise((resolve) => setTimeout(resolve, 5));
      api.paint?.();
      still = stdout.writes === before ? still + 1 : 0;
    }
  };
  await settled();
  /** One step of the wheel, from the call to the picture that was written, in ms; undefined when none was. */
  const step = async (rows: number): Promise<number | undefined> => {
    const { writes } = stdout;
    const began = performance.now();
    api.now!.scrollBy(rows);
    await Promise.resolve();
    api.paint?.();
    const took = performance.now() - began;
    if (stdout.writes > writes) return took;
    await settled();
    return undefined;
  };
  const mounted = (): number =>
    (api.now!.contentRef.current?.childNodes ?? []).filter((node) => node.nodeName === "ink-box")
      .length;
  return { api, step, settled, mounted };
}

describe("a chat of 500 messages and more than 5,000 lines", () => {
  it("has only the messages around the window, wherever one reads", async () => {
    expect(
      LONG_CHAT.reduce((lines, { text }) => lines + text.split("\n").length, 0),
    ).toBeGreaterThan(5_000);
    const { api, settled, mounted } = await open(LONG_CHAT);
    expect(mounted()).toBeLessThan(30);
    for (const rows of [900, 900, 900, -400]) {
      api.now!.scrollBy(rows);
      await settled();
      expect(api.now!.atEnd()).toBe(false);
      expect(mounted()).toBeLessThan(30);
    }
  }, 60_000);

  it("takes no message apart again that was on the screen before", async () => {
    const { step, settled } = await open(LONG_CHAT);
    for (let at = 0; at < 60; at += 1) await step(6);
    await settled();
    Object.assign(work, { laidOut: 0, coloured: 0 });
    // The way back and up again: messages leave the window and come back.
    for (const rows of [-6, 6]) for (let at = 0; at < 50; at += 1) await step(rows);
    await settled();
    expect(work).toEqual({ laidOut: 0, coloured: 0 });
  }, 60_000);

  it("writes a scrolled picture in less than 5 ms", async () => {
    const { step } = await open(LONG_CHAT);
    for (let at = 0; at < 60; at += 1) await step(3);
    // Another program can take the processor for a moment, so the middle one of a round counts, and the quickest of the rounds.
    const middles: number[] = [];
    for (let round = 0; round < 5 && !middles.some((ms) => ms < 5); round += 1) {
      const times: number[] = [];
      for (let at = 0; at < 60; at += 1)
        times.push((await step(round % 2 === 0 ? 3 : -3)) ?? Number.NaN);
      const written = times.filter((ms) => !Number.isNaN(ms)).sort((a, b) => a - b);
      expect(written.length).toBeGreaterThan(50);
      middles.push(written[written.length >> 1]!);
    }
    expect(Math.min(...middles)).toBeLessThan(5);
  }, 60_000);
});

describe("what was worked out from a text", () => {
  it("is kept until so many characters came after it, and what was asked for last stays longest", () => {
    const seen: string[] = [];
    const kept = new Kept((text, about) => {
      seen.push(`${about}:${text}`);
      return text.toUpperCase();
    }, 12);
    expect([kept.of("aaaa"), kept.of("bbbb"), kept.of("aaaa")]).toEqual(["AAAA", "BBBB", "AAAA"]);
    expect(seen).toEqual([":aaaa", ":bbbb"]);
    kept.of("cccc"); // the b goes, a was asked for after it
    kept.of("aaaa");
    kept.of("bbbb");
    expect(seen).toEqual([":aaaa", ":bbbb", ":cccc", ":bbbb"]);
    expect(kept.of("aaaa", "ts")).toBe("AAAA");
    expect(seen.at(-1)).toBe("ts:aaaa");
    kept.of("x".repeat(40)); // longer than all that is kept: it pushes nothing out
    expect(kept.size).toBeGreaterThan(0);
  });
});

describe("the way back to the newest row", () => {
  const click = (kind: MouseButtonEvent["kind"], col: number, row: number): MouseButtonEvent => ({
    kind,
    button: "left",
    col,
    row,
  });

  function Page({
    isUp,
    said,
    onJump,
    pill,
    columns = 80,
  }: {
    readonly isUp: boolean;
    readonly said: number;
    readonly onJump: () => void;
    readonly pill?: React.RefObject<JumpPill | null>;
    readonly columns?: number;
  }) {
    return (
      <Box flexDirection="column" width={columns}>
        <Text>the last row</Text>
        <JumpToBottom
          theme={defaultTuiTheme}
          isUp={isUp}
          said={said}
          columns={columns}
          onScrollToBottom={onJump}
          pillRef={pill}
        />
        <Box marginTop={1}>
          <Text>the message box</Text>
        </Box>
      </Box>
    );
  }
  async function pageOf(first: { readonly isUp: boolean; readonly said: number }) {
    const [onJump, pill, stdout] = [vi.fn(), createRef<JumpPill>(), new Screen(80, 24)];
    let picture = "";
    const instance = render(<Page {...first} onJump={onJump} pill={pill} />, {
      stdout: stdout as unknown as NodeJS.WriteStream,
      patchConsole: false,
      debug: true,
    });
    stdout.write = ((chunk: string) => {
      picture = chunk;
      return true;
    }) as unknown as typeof stdout.write;
    cleanups.push(() => {
      instance.unmount();
      instance.cleanup();
    });
    const show = (next: { readonly isUp: boolean; readonly said: number }): readonly string[] => {
      instance.rerender(<Page {...next} onJump={onJump} pill={pill} />);
      return plain(picture)
        .split("\n")
        .map((row) => row.trimEnd());
    };
    return { onJump, pill, show };
  }

  it("is there only while one reads further up, says when something new came, and moves no row", async () => {
    const { show } = await pageOf({ isUp: false, said: 1 });
    const rows = (words: string): readonly unknown[] => [
      "the last row",
      words === "" ? "" : expect.stringMatching(new RegExp(`^ +${words}$`, "u")),
      "the message box",
    ];
    expect(show({ isUp: false, said: 2 }).slice(0, 3)).toEqual(rows(""));
    expect(show({ isUp: true, said: 2 }).slice(0, 3)).toEqual(rows("↓ Jump to bottom \\(End\\)"));
    expect(show({ isUp: true, said: 3 }).slice(0, 3)).toEqual(
      rows("↓ New messages · Jump to bottom \\(End\\)"),
    );
    expect(show({ isUp: false, said: 3 }).slice(0, 3)).toEqual(rows(""));
    // What was seen at the end is not new any more.
    expect(show({ isUp: true, said: 3 }).slice(0, 3)).toEqual(rows("↓ Jump to bottom \\(End\\)"));
  });

  /** A window of 20 rows, and a column with a question of 2 rows and an answer of 50, which begins in it or below it. */
  const place = (top: number, answerAt: number) => {
    const node = (at: number, height: number, childNodes: readonly unknown[] = []) => ({
      nodeName: "ink-box",
      childNodes,
      yogaNode: { getComputedTop: () => at, getComputedHeight: () => height },
    });
    const as = (value: unknown) => ({ current: value as DOMElement });
    return {
      viewportRef: as(node(0, 20)),
      contentRef: as(node(top, answerAt + 50, [node(0, 2), node(answerAt, 50)])),
    };
  };
  const ASKED: TuiMessage = { id: "u", role: "user", text: "?" };
  const ANSWERED: TuiMessage = { id: "a", role: "assistant", text: "!" };

  it.each([
    ["is no news when it is finished for who reads it", -5, 2, "↓ Jump to bottom"],
    ["is news when it is finished for who reads further up", 0, 40, "↓ New messages"],
  ] as const)(
    "an answer that was seen while it was written %s",
    async (_, top, answerAt, words) => {
      const listeners = new Set<() => void>();
      let isWriting = false;
      const writing = {
        subscribe: (listener: () => void) => {
          listeners.add(listener);
          return () => void listeners.delete(listener);
        },
        isOn: () => isWriting,
      };
      const write = (on: boolean): void => {
        isWriting = on;
        for (const listener of listeners) listener();
      };
      const stdout = new Screen(80, 24);
      let picture = "";
      stdout.write = ((chunk: string) => {
        picture = chunk;
        return true;
      }) as unknown as typeof stdout.write;
      const page = (isUp: boolean, drawn: readonly TuiMessage[]) => (
        <Box flexDirection="column" width={80}>
          <JumpToBottom
            theme={defaultTuiTheme}
            isUp={isUp}
            said={drawn.length}
            writing={writing}
            drawn={drawn}
            columns={80}
            onScrollToBottom={nothing}
            {...(isUp ? place(top, answerAt) : place(20 - answerAt - 50, answerAt))}
          />
          <Box marginTop={1}>
            <Text>the message box</Text>
          </Box>
        </Box>
      );
      const instance = render(page(false, [ASKED]), {
        stdout: stdout as unknown as NodeJS.WriteStream,
        patchConsole: false,
        debug: true,
      });
      cleanups.push(() => {
        instance.unmount();
        instance.cleanup();
      });
      const rest = () => new Promise((resolve) => setTimeout(resolve, 20));
      write(true); // its first words come while the newest row is seen
      await rest();
      instance.rerender(page(true, [ASKED]));
      await rest();
      expect(plain(picture), "it only grows").toContain("↓ Jump to bottom");
      write(false);
      instance.rerender(page(true, [ASKED, ANSWERED]));
      await rest();
      expect(plain(picture)).toContain(words);
      write(true); // the next one begins below
      await rest();
      expect(plain(picture)).toContain("↓ New messages");
    },
  );

  it("is not there while the last rows are marked: the chat stands still then, and nothing is out of sight", async () => {
    const box = (top: number, height: number) => ({
      current: {
        yogaNode: { getComputedTop: () => top, getComputedHeight: () => height },
      } as unknown as DOMElement,
    });
    const drawn = async (top: number): Promise<string> => {
      const stdout = new Screen(80, 24);
      let picture = "";
      stdout.write = ((chunk: string) => {
        picture = chunk;
        return true;
      }) as unknown as typeof stdout.write;
      const instance = render(
        <Box flexDirection="column" width={80}>
          <JumpToBottom
            theme={defaultTuiTheme}
            isUp
            said={1}
            columns={80}
            onScrollToBottom={nothing}
            viewportRef={box(0, 20)}
            contentRef={box(top, 100)}
          />
          <Box marginTop={1}>
            <Text>the message box</Text>
          </Box>
        </Box>,
        { stdout: stdout as unknown as NodeJS.WriteStream, patchConsole: false, debug: true },
      );
      cleanups.push(() => {
        instance.unmount();
        instance.cleanup();
      });
      await new Promise((resolve) => setTimeout(resolve, 20));
      return plain(picture);
    };
    expect(await drawn(-80)).not.toContain("↓"); // the last row of the column is the last row of the window
    expect(await drawn(-79)).toContain("↓ Jump to bottom");
  });

  it("goes there when it is clicked, and for nothing beside it", async () => {
    const { show, pill, onJump } = await pageOf({ isUp: false, said: 1 });
    const at = show({ isUp: true, said: 1 })[1]!.indexOf("↓") + 1;
    for (const [col, row] of [
      [at, 1],
      [at, 3],
      [2, 2],
      [at + 40, 2],
    ] as const) {
      expect(pill.current!.clicked(click("press", col, row))).toBe(false);
      expect(pill.current!.clicked(click("release", col, row))).toBe(false);
    }
    // Pressed on it and let go elsewhere is no click, as with every button.
    expect(pill.current!.clicked(click("press", at, 2))).toBe(true);
    expect(pill.current!.clicked(click("release", at, 9))).toBe(true);
    expect(onJump).not.toHaveBeenCalled();
    expect(pill.current!.clicked({ ...click("press", at, 2), button: "right" })).toBe(false);
    expect(pill.current!.clicked(click("press", at, 2))).toBe(true);
    expect(pill.current!.clicked(click("release", at + 3, 2))).toBe(true);
    expect(onJump).toHaveBeenCalledTimes(1);
    show({ isUp: false, said: 1 });
    expect(pill.current!.clicked(click("press", at, 2))).toBe(false);
  });

  it("is one row in every window", () => {
    for (const columns of [20, 30, 40, 60, 80, 120, 221])
      for (const hasNew of [false, true]) {
        const words = jumpWords(hasNew, columns - 8);
        expect(words.startsWith("↓")).toBe(true);
        expect(words.length).toBeLessThanOrEqual(columns - 8);
        const picture = renderToString(<Page isUp said={1} onJump={nothing} columns={columns} />, {
          columns,
        });
        expect(plain(picture).split("\n")).toHaveLength(3);
        expect(plain(picture).split("\n")[1]).toMatch(/^ *↓ [^\n]*\) *$/u);
      }
  });
});

describe("quiet sentences of Omega", () => {
  const drawn = (messages: readonly TuiMessage[]): readonly string[] => {
    const none = createRef<DOMElement>();
    const picture = renderToString(
      <Box height={20} width={80}>
        <FullscreenTranscript
          theme={defaultTuiTheme}
          messages={messages}
          gap={0}
          regionRef={none}
          viewportRef={none}
          contentRef={none}
          columns={80}
        />
      </Box>,
      { columns: 80 },
    );
    return plain(picture)
      .split("\n")
      .map((row) => row.trim());
  };
  const notice = (id: string, text: string): TuiMessage => ({ id, role: "system", text });

  it("stand without an empty row between them, and apart from everything else", () => {
    const rows = drawn([
      notice("sys-1", "The first setting is not known."),
      notice("sys-2", "The second one is not used."),
      { id: "a1", role: "assistant", text: "Here is the answer." },
      notice("sys-3", "The third one is late."),
    ])
      .join("\n")
      .trim()
      .split("\n");
    expect(rows).toEqual([
      expect.stringContaining("The first setting"),
      expect.stringContaining("The second one"),
      "",
      "Here is the answer.",
      "",
      expect.stringContaining("The third one"),
    ]);
  });
});
