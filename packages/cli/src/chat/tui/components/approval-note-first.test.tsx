/** The answer for the chat on the card of a web page: what it lets out of this computer stands there before that answer counts. */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTrackedInkRenderer } from "../ink-test-renderer.test-helper.js";
import { noAnswerBefore } from "../prompt-ready.test-helper.js";
import { defaultTuiTheme } from "../theme.js";
import type { TuiApprovalRequest } from "../types.js";
import { ApprovalOverlay } from "./ApprovalOverlay.js";
import { cardsOfTheGate } from "./approval-small-window.test-helper.js";
import { cardText } from "./card-rows.test-helper.js";

vi.setConfig({ testTimeout: 40_000 });
const { render, cleanup } = createTrackedInkRenderer();
beforeEach(noAnswerBefore);
afterEach(cleanup);
const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const DOWN = "\u001b[B";
const UP = "\u001b[A";
const ENTER = "\r";
/** Longer than a card is too new for an Enter, and than a digit waits to be alone. */
const STOOD_MS = 1_400;

let page: TuiApprovalRequest;
beforeAll(async () => {
  page = (await cardsOfTheGate())["web page"];
});

const card = (columns: number, rows: number, request = page) => {
  const onDecide = vi.fn();
  const view = render(
    <ApprovalOverlay
      theme={defaultTuiTheme}
      request={request}
      onDecide={onDecide}
      columns={columns}
      rows={rows}
      onStrayInput={() => {}}
    />,
  );
  const raw = (): string => cardText(view.lastFrame(), columns);
  return {
    raw,
    /** The words of the card, wherever its rows end. */
    words: () => raw().replace(/[│▏]/gu, " ").replace(/\s+/gu, " "),
    decided: () => onDecide.mock.calls.map(([decision]) => decision),
    press: async (...keys: readonly string[]) => {
      for (const key of keys) {
        view.stdin.write(key);
        await wait(80);
      }
    },
  };
};
const marksWide = /❯ Yes, for searches and public pages/u;

describe("what the answer for the chat covers", () => {
  it.each([
    [80, 24],
    [60, 20],
    [120, 40],
  ])(
    "stands whole on the card while that answer is marked, in %i columns and %i rows",
    async (columns, rows) => {
      const note = page.yes!.note!;
      const { raw, words, decided, press } = card(columns, rows);
      await wait(STOOD_MS);
      expect(words()).not.toContain(note);
      const height = raw().split("\n").length;
      for (let left = 0; left < 4 && !marksWide.test(words()); left += 1) await press(DOWN);
      expect(words()).toMatch(marksWide);
      expect(words()).toContain(note);
      expect(raw().split("\n")).toHaveLength(height); // nothing moves with the mark
      await press(ENTER);
      expect(decided()).toEqual(["session"]);
    },
  );

  it("goes away with the mark, and the other answers need nothing", async () => {
    const { words, decided, press } = card(80, 24);
    await wait(STOOD_MS);
    for (let left = 0; left < 4 && !marksWide.test(words()); left += 1) await press(DOWN);
    await press(UP);
    expect(words()).not.toContain(page.yes!.note!);
    for (let left = 0; left < 4 && !/❯ Yes(?!, for)/u.test(words()); left += 1) await press(UP);
    await press(ENTER);
    expect(decided()).toEqual(["once"]);
  });

  it("stands there too when a digit marked it", async () => {
    const { words, decided, press } = card(80, 24);
    await wait(STOOD_MS);
    await press("2");
    await wait(STOOD_MS);
    expect(words()).toMatch(marksWide);
    expect(words()).toContain(page.yes!.note!);
    await press(ENTER);
    expect(decided()).toEqual(["session"]);
  });

  it.each([
    [80, 14],
    [80, 12],
    [60, 14],
    [60, 12],
    [44, 16],
    [44, 12],
  ])(
    "is shown first where the card has no room for it, in %i columns and %i rows",
    async (columns, rows) => {
      const note = page.yes!.note!.split(" ");
      const { words, decided, press } = card(columns, rows);
      await wait(STOOD_MS);
      const seen = new Set<string>();
      const look = (): void => {
        const now = words();
        note.forEach((_, at) => {
          const three = note.slice(at, at + 3).join(" ");
          if (now.includes(three)) seen.add(three);
        });
      };
      look();
      await press("2");
      await wait(STOOD_MS);
      look();
      for (let left = 0; left < 12 && decided().length === 0; left += 1) {
        await press(ENTER);
        if (decided().length === 0) look();
        await wait(STOOD_MS);
      }
      expect(decided()).toEqual(["session"]);
      // Every three words of it stood on the screen in one piece, or where a row or a page ends in between.
      expect(seen.size).toBeGreaterThan((note.length - 2) * 0.7);
    },
  );

  it("a card without such a sentence asks for nothing more", async () => {
    const { noteFirst: _first, ...yes } = page.yes!;
    const { words, decided, press } = card(80, 24, { ...page, yes });
    await wait(STOOD_MS);
    for (let left = 0; left < 4 && !marksWide.test(words()); left += 1) await press(DOWN);
    expect(words()).not.toContain(page.yes!.note!);
    await press(ENTER);
    expect(decided()).toEqual(["session"]);
  });
});
