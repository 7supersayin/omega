/**
 * While somebody reads further up, only the text moves. Every picture is read from a real terminal screen and compared with the same chat
 * drawn at once in a window that holds all of it, which says what stands in which row and who said it.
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

import { Terminal } from "@xterm/headless";
import { Box, render, Text, type DOMElement } from "ink";
import { useRef } from "react";
import { FullscreenTranscript } from "./components/FullscreenTranscript.js";
import type { WaysDown } from "./scroll-rows.js";
import { defaultTuiTheme } from "./theme.js";
import type { TuiMessage } from "./types.js";
import {
  useFullscreenTranscript,
  type FullscreenTranscript as Transcript,
} from "./use-fullscreen-transcript.js";
import { omegaBegins } from "./who-speaks.js";

afterAll(() => {
  for (const [key, value] of Object.entries(saved))
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
});

const MARK = /\bq\d{5}\b/u;
let marks = 0;
const mark = (): string => `q${String((marks += 1)).padStart(5, "0")}`;
const rowsOf = (count: number, row: (at: number) => string): string =>
  Array.from({ length: count }, (_, at) => row(at)).join("\n");

/** Questions, sentences, the output of commands, tables, code and lists. */
const turns = (count: number): readonly TuiMessage[] =>
  Array.from({ length: count }, (_, at): readonly TuiMessage[] => [
    { id: `u${at}`, role: "user", text: `${mark()} what about part ${at}?` },
    {
      id: `a${at}`,
      role: "assistant",
      text: `${mark()} I look at it.\n\n${rowsOf(3, (i) => `${mark()} sentence ${i}\n`)}`,
    },
    {
      id: `t${at}`,
      role: "tool",
      text: "",
      tool: {
        name: "shell",
        state: "ok",
        detail: "ls",
        output: rowsOf(9 + at * 4, () => `${mark()} output`),
      },
    },
    {
      id: `b${at}`,
      role: "assistant",
      text: [
        `| Name | What |\n| --- | --- |\n${rowsOf(4, () => `| ${mark()} | a price |`)}`,
        `\`\`\`ts\n${rowsOf(7, (i) => `const ${mark()} = ${i};`)}\n\`\`\``,
        rowsOf(5, (i) => `- ${mark()} point ${i}`),
      ].join("\n\n"),
    },
  ]).flat();

function Chat({
  messages,
  columns,
  rows,
  api,
}: {
  readonly messages: readonly TuiMessage[];
  readonly columns: number;
  readonly rows: number;
  readonly api: { now?: Transcript };
}) {
  const regionRef = useRef<DOMElement | null>(null);
  const liveRef = useRef<DOMElement | null>(null);
  const waysDown = useRef<WaysDown>({
    hasKeys: true,
    escGoesDown: true,
    escStops: false,
    hasMouse: true,
    findKey: undefined,
  });
  const chat = useFullscreenTranscript({
    enabled: true,
    messages,
    columns,
    layoutKey: "",
    fallbackViewportRows: rows - 6,
    windowHeight: rows,
    regionRef,
    liveRef,
    theme: defaultTuiTheme,
    isRead: false,
    motion: "off",
    waysDown,
    copy: () => [],
    copySaid: () => {},
  });
  api.now = chat;
  return (
    <Box flexDirection="column" height={rows} width={columns}>
      <FullscreenTranscript
        theme={defaultTuiTheme}
        messages={chat.visible}
        gap={chat.gap}
        below={chat.below}
        regionRef={regionRef}
        viewportRef={chat.viewportRef}
        contentRef={chat.contentRef}
        columns={columns}
        outputMax={1000}
        begins={omegaBegins(messages, () => true)}
      />
      <Box height={5} flexShrink={0} flexDirection="column">
        {[1, 2, 3, 4, 5].map((at) => (
          <Text key={at}>under the chat</Text>
        ))}
      </Box>
    </Box>
  );
}

const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()));

type Picture = readonly string[];
const LOW = /\bScrolled up\b|\blines? below\b/u;
const lowRow = (picture: Picture): number => picture.findIndex((row) => LOW.test(row));
const linesBelow = (picture: Picture): number =>
  Number(/([\d,]+) lines? below/u.exec(picture[lowRow(picture)] ?? "")?.[1]?.replaceAll(",", ""));

/** `asked`: the height that the program is told, by which it decides whether surfaces have edges. */
async function open(
  messages: readonly TuiMessage[],
  columns: number,
  rows: number,
  asked: number = rows,
) {
  const terminal = new Terminal({ cols: columns, rows, allowProposedApi: true, convertEol: true });
  const pictures: Picture[] = [];
  const read = (): Picture => {
    const { active } = terminal.buffer;
    const all = Array.from(
      { length: rows },
      (_, at) =>
        active
          .getLine(active.baseY + at)
          ?.translateToString(true)
          .replace(/\u2590$/u, "")
          .trimEnd() ?? "",
    );
    const end = all.findIndex((row) => row.trim() === "under the chat");
    return end < 0 ? [] : all.slice(0, end);
  };
  const stdout = Object.assign(new EventEmitter(), {
    isTTY: true,
    columns,
    rows: asked,
    write: (chunk: string): boolean => {
      terminal.write(chunk, () => {
        const now = read();
        if (now.length > 0 && now.join("\n") !== pictures.at(-1)?.join("\n")) pictures.push(now);
      });
      return true;
    },
  }) as unknown as NodeJS.WriteStream;
  const api: { now?: Transcript } = {};
  const instance = render(<Chat messages={messages} columns={columns} rows={rows} api={api} />, {
    stdout,
    stderr: stdout,
    exitOnCtrlC: false,
    patchConsole: false,
  });
  cleanups.push(() => {
    instance.unmount();
    instance.cleanup();
    terminal.dispose();
  });
  const last = messages.at(-1)!.text;
  const end = [...last.matchAll(/\bq\d{5}\b/gu)].at(-1)![0];
  const isAtEnd = (picture: Picture | undefined): boolean =>
    picture?.some((row) => row.includes(end)) === true && lowRow(picture) < 0;
  const until = async (isThere: (picture: Picture) => boolean, what: string): Promise<Picture> =>
    vi.waitFor(
      () => {
        const picture = pictures.at(-1);
        if (picture === undefined || !isThere(picture))
          throw new Error(`${what}\n${picture?.join("\n")}`);
        return picture;
      },
      { timeout: 10_000, interval: 5 },
    );
  await until(isAtEnd, "the newest line");
  return { pictures, api, until, isAtEnd };
}
type Opened = Awaited<ReturnType<typeof open>>;

interface Whole {
  readonly rows: Picture;
  readonly at: ReadonlyMap<string, number>;
  /** Whether Omega said what stands in this row. */
  readonly isOmegas: (row: number) => boolean;
}

/** A name in the margin, or alone in its row. */
const NAME = /^ *(?:◆ )?(Omega|You)(?= {2}|$)/u;
const words = (row: string): string =>
  row
    .replace(NAME, "")
    .replace(/^ *begins further up$/u, "")
    .trim();

async function wholeOf(
  messages: readonly TuiMessage[],
  columns: number,
  height: number,
): Promise<Whole> {
  const { pictures } = await open(messages, columns, 1500, height);
  const all = pictures.at(-1)!;
  // The window is higher than the chat: it begins at the first row with something in it.
  const rows = all.slice(all.findIndex((row) => row.trim() !== ""));
  const at = new Map(
    rows.flatMap((row, place) => (MARK.test(row) ? [[MARK.exec(row)![0], place] as const] : [])),
  );
  const speakers: (string | undefined)[] = [];
  let speaker: string | undefined;
  rows.forEach((row, place) => {
    speaker = NAME.exec(row)?.[1] ?? speaker;
    speakers[place] = speaker;
    // The edge above the words of the person belongs to them.
    if (speaker === "You" && /▄{2}/u.test(rows[place - 1] ?? "")) speakers[place - 1] = "You";
  });
  return { rows, at, isOmegas: (row) => speakers[row] === "Omega" };
}

/** The row of the chat that stands at the top of a picture. The first two rows do not count: the own message can stand there. */
function topOf(picture: Picture, whole: Whole): number | undefined {
  const votes = new Map<number, number>();
  picture.forEach((row, at) => {
    const place = at < 2 ? undefined : whole.at.get(MARK.exec(row)?.[0] ?? "");
    if (place !== undefined) votes.set(place - at, (votes.get(place - at) ?? 0) + 1);
  });
  return [...votes].sort((one, other) => other[1] - one[1])[0]?.[0];
}

/** What is wrong in a picture further up: a row that is not the text of the chat, a name in a wrong row or at words that are not its own. */
function wrongIn(picture: Picture, whole: Whole, hangs: boolean): readonly string[] {
  const top = topOf(picture, whole);
  const low = lowRow(picture);
  if (top === undefined) return ["no row of the chat is there"];
  if (low < 0) return ["no row about the lines below"];
  const wrong: string[] = [];
  const hasOwn = picture[0]!.includes("Shift+Up");
  // The own message and the empty row below it, unless the next one begins right there.
  const from = !hasOwn ? 0 : words(picture[1]!) === "" ? 2 : 1;
  if (picture[low - 1]!.trim() !== "") wrong.push(`row ${low - 1} is not empty`);
  /** The one row in which a name may stand that the chat itself does not have there. */
  const stands = !hasOwn ? -1 : hangs ? from : from === 2 ? 1 : -1;
  for (let at = hasOwn ? 1 : 0; at < low - 1; at += 1) {
    const row = picture[at]!;
    const inChat = at < from ? "" : (whole.rows[top + at] ?? "");
    if (words(row) !== words(inChat)) wrong.push(`row ${at}: "${row}" for "${inChat}"`);
    const [name, itsOwn] = [NAME.exec(row)?.[1], NAME.exec(inChat)?.[1]];
    if (name === itsOwn) continue;
    if (at !== stands || name !== "Omega") wrong.push(`row ${at}: the name ${name}, not ${itsOwn}`);
    else if (!whole.isOmegas(top + from)) wrong.push(`row ${at}: Omega at words of the person`);
  }
  // It does not go before the last word of the answer has: who speaks is always said.
  const isAnswer = whole.isOmegas(top + from) && words(whole.rows[top + from] ?? "") !== "";
  if (stands >= 0 && isAnswer && ![1, 2, 3].some((at) => NAME.exec(picture[at]!)?.[1] === "Omega"))
    wrong.push("nothing says that Omega speaks");
  return wrong;
}

const isAt = (top: number, whole: Whole) => (picture: Picture) => topOf(picture, whole) === top;

/** Once up to the first row and back: then every message was drawn, and no height is a guess. */
async function drawnOnce(chat: Opened, whole: Whole): Promise<void> {
  chat.api.now!.scrollBy(1);
  await chat.until((picture) => lowRow(picture) >= 0, "the end is left");
  for (let top = whole.rows.length; top > 0; ) {
    chat.api.now!.scrollBy(8);
    const was = top;
    await chat.until((picture) => (topOf(picture, whole) ?? was) < was, `further up than ${was}`);
    top = topOf(chat.pictures.at(-1)!, whole)!;
  }
  chat.api.now!.toLatest();
  await chat.until(chat.isAtEnd, "the newest line again");
}

describe.each([
  [120, 34],
  [80, 24],
  [200, 50],
])("reading further up in a window of %i by %i", (columns, rows) => {
  it("each row up moves the text by one row and nothing else, and the lines below are one more", async () => {
    const messages = turns(5);
    const whole = await wholeOf(messages, columns, rows);
    const hangs = !whole.rows.some((row) => /^ *◆ Omega$/u.test(row));
    const chat = await open(messages, columns, rows);
    await drawnOnce(chat, whole);
    chat.api.now!.scrollBy(1);
    let last = await chat.until((picture) => lowRow(picture) >= 0, "the end is left");
    let top = topOf(last, whole)!;
    const wrong: string[] = [];
    chat.pictures.length = 0;
    for (const by of [...Array<number>(60).fill(1), ...Array<number>(40).fill(-1)]) {
      chat.api.now!.scrollBy(by);
      const next = await chat.until(isAt(top - by, whole), `${by} from ${top}`);
      if (linesBelow(next) !== linesBelow(last) + by)
        wrong.push(`${top}: ${linesBelow(last)} lines below, then ${linesBelow(next)}`);
      for (const picture of chat.pictures.splice(0, Infinity))
        wrong.push(
          ...wrongIn(picture, whole, hangs).map((one) => `${topOf(picture, whole)}, ${one}`),
        );
      chat.pictures.push(next);
      last = next;
      top -= by;
    }
    expect(wrong.slice(0, 12), `${wrong.length} things`).toEqual([]);
  }, 60_000);
});

it.each([
  [60, 20],
  [80, 24],
  [120, 40],
])(
  "a page up and a page down skip no line in a window of %i by %i",
  async (columns, rows) => {
    const messages = turns(4);
    const whole = await wholeOf(messages, columns, rows);
    const chat = await open(messages, columns, rows);
    await drawnOnce(chat, whole);
    const place = (picture: Picture): number =>
      chat.isAtEnd(picture) ? whole.rows.length : (topOf(picture, whole) ?? Number.NaN);
    for (const [direction, isThere] of [
      ["up", (picture: Picture) => (topOf(picture, whole) ?? 1) <= 0],
      ["down", chat.isAtEnd],
    ] as const) {
      const seen = new Set<string>();
      for (let picture = chat.pictures.at(-1)!; ; ) {
        for (const row of picture.slice(picture[0]!.includes("Shift+Up") ? 1 : 0))
          if (MARK.test(row)) seen.add(MARK.exec(row)![0]);
        if (isThere(picture)) break;
        const was = place(picture);
        chat.api.now!.page(direction);
        picture = await chat.until((now) => Math.abs(place(now) - was) > 0, `a page ${direction}`);
      }
      expect(
        [...whole.at.keys()].filter((one) => !seen.has(one)),
        direction,
      ).toEqual([]);
    }
  },
  60_000,
);

it("a button that is pressed at the newest line leaves the name of Omega where it stands", async () => {
  const chat = await open(turns(3), 120, 34);
  const nameRow = (picture: Picture): number =>
    picture.findIndex((row) => NAME.exec(row)?.[1] === "Omega");
  const before = await chat.until((picture) => nameRow(picture) > 0, "the name at the top");
  chat.pictures.length = 0;
  const { selection } = chat.api.now!;
  selection.mouse({ kind: "press", button: "left", col: 20, row: 12 });
  selection.mouse({ kind: "drag", button: "left", col: 30, row: 14 });
  selection.mouse({ kind: "release", button: "left", col: 30, row: 14 });
  chat.api.now!.scrollBy(1);
  await chat.until((picture) => lowRow(picture) >= 0, "the end is left");
  for (const picture of chat.pictures.filter((one) => lowRow(one) < 0))
    expect(nameRow(picture), picture.join("\n")).toBe(nameRow(before));
});
