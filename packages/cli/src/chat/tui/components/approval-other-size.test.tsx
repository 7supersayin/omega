/**
 * The window changes its size while a question is open. Who has read all of it is not asked to read it again, however small the
 * window becomes. A text that has only just come up is shown first, as in a window that was small from the beginning.
 */
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTrackedInkRenderer } from "../ink-test-renderer.test-helper.js";
import { noAnswerBefore, ownPromptTime } from "../prompt-ready.test-helper.js";
import { defaultTuiTheme } from "../theme.js";
import type { TuiApprovalDecision, TuiApprovalRequest } from "../types.js";
import { ApprovalOverlay } from "./ApprovalOverlay.js";

vi.setConfig({ testTimeout: 60_000 });
const { render, cleanup } = createTrackedInkRenderer();
beforeEach(() => {
  ownPromptTime();
  noAnswerBefore();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const ESC = String.fromCharCode(27);
const ANSI = new RegExp(`${ESC}\\[[0-9;]*m`, "gu");
const DIGIT_ALONE = 900;
const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const LINES = Array.from({ length: 11 }, (_, line) => `step ${line + 1} of the work`);
const COMMAND: TuiApprovalRequest = {
  id: "command",
  command: LINES.map((line) => `echo ${line}`).join("\n"),
  risk: "moderate",
  fromLocalGate: true,
  allowedDecisions: ["deny", "once"],
};
const KINDS: Readonly<Record<string, TuiApprovalRequest>> = {
  "a command": COMMAND,
  // Programs load this file by themselves, so all of the change is read before a yes to it.
  "a change to a file": {
    ...COMMAND,
    id: "change",
    command: "write steps.txt",
    kind: "file_edit",
    factor: "file_edit",
    detail: ["@@ new file · 11 lines @@", ...LINES.map((line) => `+${line}`)].join("\n"),
    yes: { brief: "all edits in shop", loadedAlone: true },
    workspaceContained: true,
  },
  "a web page": {
    ...COMMAND,
    id: "page",
    kind: "network",
    factor: "network",
    command: `https://example.com/prices?${LINES.map((line) => `part=${line.replaceAll(" ", "-")}-and-so-on-and-on-and-on-and-on-to-the-end-of-the-row`).join("&")}`,
  },
};

const WHOLE = [110, 36] as const;
/** The same width with fewer rows, and other widths. */
const SMALLER = [
  [110, 16],
  [80, 12],
  [60, 10],
] as const;

async function show(request: TuiApprovalRequest, [columns, rows]: readonly [number, number]) {
  const onDecide = vi.fn();
  let now = { request, columns, rows };
  const element = (): ReactElement => (
    <ApprovalOverlay theme={defaultTuiTheme} onDecide={onDecide} motion="off" {...now} />
  );
  const view = render(element());
  await pause(20);
  const card = {
    frame: () => (view.lastFrame() ?? "").replace(ANSI, "").replace(/\s+/gu, " "),
    decided: () => onDecide.mock.calls.map(([decision]) => decision as TuiApprovalDecision),
    stands: (ms: number) => vi.advanceTimersByTime(ms),
    press: async (key: string): Promise<void> => {
      vi.advanceTimersByTime(2_000);
      view.stdin.write(key);
      await pause(DIGIT_ALONE);
    },
    change: async (next: Partial<typeof now>): Promise<void> => {
      now = { ...now, ...next };
      view.rerender(element());
      await pause(20);
    },
    resize: async ([wide, high]: readonly [number, number]): Promise<void> =>
      await card.change({ columns: wide, rows: high }),
  };
  return card;
}
type Shown = Awaited<ReturnType<typeof show>>;

/** The line that stands in the place of a yes until the text was read. */
const TO_BE_SHOWN = /Show the (?:next|rest)/u;
const isAsked = (card: Shown): boolean => card.frame().includes("Show the rest first");

/** 1 shows the text, and Space goes on in it until the last lines stand there. */
async function readToItsEnd(card: Shown): Promise<void> {
  await card.press("1");
  for (let page = 0; page < 20 && TO_BE_SHOWN.test(card.frame()); page += 1) await card.press(" ");
  expect(card.decided()).toEqual([]);
  expect(card.frame()).not.toMatch(TO_BE_SHOWN);
  card.stands(1_000);
}

describe.each(Object.entries(KINDS))("%s", (_name, request) => {
  it.each(SMALLER)("that was read keeps its yes at %i by %i", async (...size) => {
    const card = await show(request, WHOLE);
    expect(card.frame()).toContain("Yes");
    card.stands(4_000);
    await card.resize(size);
    expect(isAsked(card)).toBe(false);
    await card.press("1");
    expect(card.decided()).toEqual(["once"]);
  });

  it.each(SMALLER)("that has only just come up is shown first at %i by %i", async (...size) => {
    const card = await show(request, WHOLE);
    card.stands(50);
    await card.resize(size);
    card.stands(4_000);
    expect(isAsked(card)).toBe(true);
    await readToItsEnd(card);
    // Now it was read, at this size and at every other one.
    for (const next of [[90, 14], [70, 11], size] as const) {
      await card.resize(next);
      expect(card.frame()).toContain("Yes");
      expect(card.frame()).not.toMatch(TO_BE_SHOWN);
    }
    // The first key behind another size of an opened text only says that it came early.
    await card.press("1");
    expect(card.decided()).toEqual([]);
    card.stands(4_000);
    await card.press("1");
    expect(card.decided()).toEqual(["once"]);
  });
});

it("a text that never stood there whole is shown first, also when the window becomes wider only", async () => {
  const card = await show(COMMAND, [80, 12]);
  card.stands(4_000);
  for (const size of [
    [110, 12],
    [130, 13],
    [80, 13],
  ] as const) {
    await card.resize(size);
    card.stands(4_000);
    expect(isAsked(card), size.join("x")).toBe(true);
  }
  await card.press("1");
  expect(card.decided()).toEqual([]);
});

it.each([4_000, 50])(
  "the longest text that has room at both sizes is answered with the first key, %i ms after it came",
  async (ms) => {
    const page = (parts: number): TuiApprovalRequest => ({
      ...KINDS["a web page"]!,
      command: `https://example.com/prices?${"part=abcdefgh&".repeat(parts)}`,
    });
    let parts = 60;
    while (isAsked(await show(page(parts), [110, 16]))) parts -= 2;
    const card = await show(page(parts), WHOLE);
    card.stands(ms);
    await card.resize([110, 16]);
    expect(isAsked(card)).toBe(false);
    await card.press("1");
    expect(card.decided()).toEqual(["once"]);
  },
);

it("goes away and comes back with the window, and is not asked for again", async () => {
  const card = await show(COMMAND, WHOLE);
  card.stands(4_000);
  for (const size of [[80, 12], WHOLE, [110, 16], [60, 10], WHOLE, [110, 14]] as const) {
    await card.resize(size);
    card.stands(700);
    expect(isAsked(card), size.join("x")).toBe(false);
  }
  await card.press("1");
  expect(card.decided()).toEqual(["once"]);
});

it("a large window for a moment between two small ones changes nothing, however often it comes", async () => {
  const card = await show(COMMAND, [110, 16]);
  card.stands(4_000);
  for (let time = 0; time < 5; time += 1) {
    await card.resize(WHOLE);
    card.stands(100);
    await card.resize([110, 16]);
    card.stands(4_000);
    expect(isAsked(card)).toBe(true);
  }
});

it.each<[string, Partial<TuiApprovalRequest>]>([
  ["another command behind it", { command: `${COMMAND.command}\nrm -rf build` }],
  ["another first line", { command: COMMAND.command.replace("step 1 ", "step one ") }],
  ["a detail", { detail: "It was changed by the server.\nAsk again." }],
])("%s is another text, and nothing of it was read", async (_what, more) => {
  const card = await show(COMMAND, WHOLE);
  card.stands(4_000);
  await card.resize([110, 14]);
  expect(isAsked(card)).toBe(false);
  await card.change({ request: { ...COMMAND, ...more } });
  card.stands(4_000);
  expect(isAsked(card)).toBe(true);
  await card.press("1");
  expect(card.decided()).toEqual([]);
});

it("a text that was read in part begins anew at another width, and goes on at the same one", async () => {
  const card = await show(COMMAND, [110, 14]);
  card.stands(4_000);
  await card.press("1");
  const left = (): number => Number(/(\d+) (?:is|are) left/u.exec(card.frame())?.[1] ?? 0);
  const before = left();
  expect(before).toBeGreaterThan(0);
  await card.press(" ");
  const after = left();
  expect(after).toBeLessThan(before);
  await card.resize([110, 13]);
  expect(left()).toBeLessThanOrEqual(after);
  await card.resize([84, 13]);
  card.stands(4_000);
  await card.press("1");
  expect(card.decided()).toEqual([]);
});
