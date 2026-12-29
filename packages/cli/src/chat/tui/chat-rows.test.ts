import { expect, it } from "vitest";
import { ChatRows, type PaintedBar } from "./chat-rows.js";
import type { MouseButtonEvent } from "./mouse.js";

const event = (
  kind: MouseButtonEvent["kind"],
  row: number,
  button: MouseButtonEvent["button"] = "left",
): MouseButtonEvent => ({ kind, row, button, col: 9 });

it("a click on the own message at the top goes there, one on the line below to the end, and nothing else is theirs", () => {
  const went: string[] = [];
  let top: number | undefined = 0;
  const rows = new ChatRows({
    ownMessage: () => top,
    below: () => 20,
    goToOwnMessage: () => went.push("message"),
    goToEnd: () => went.push("end"),
  });
  expect([
    rows.mouse(event("press", 1)),
    rows.mouse(event("drag", 1)),
    rows.mouse(event("release", 1)),
  ]).toEqual([true, true, true]);
  expect([rows.mouse(event("press", 21)), rows.mouse(event("release", 21))]).toEqual([true, true]);
  expect(went).toEqual(["message", "end"]);
  // Let go elsewhere: nobody meant it, and it is no mark either.
  expect([
    rows.mouse(event("press", 1)),
    rows.mouse(event("drag", 7)),
    rows.mouse(event("release", 7)),
  ]).toEqual([true, true, true]);
  // A button that went down in the text belongs to the marks, wherever it comes up.
  expect([
    rows.mouse(event("press", 5)),
    rows.mouse(event("drag", 1)),
    rows.mouse(event("release", 1)),
  ]).toEqual([false, false, false]);
  expect([
    rows.mouse(event("press", 1, "right")),
    rows.mouse(event("release", 1, "right")),
  ]).toEqual([false, false]);
  top = undefined;
  expect(rows.mouse(event("press", 1))).toBe(false);
  expect(went).toEqual(["message", "end"]);
});

it("the thumb of the scroll bar goes with the hand, a press beside it brings it there, and a row that it crosses is not clicked", () => {
  const parts: number[] = [];
  const went: string[] = [];
  let bar: PaintedBar | undefined = { column: 8, top: 2, rows: 20, from: 10, to: 14 };
  const rows = new ChatRows({
    ownMessage: () => 2,
    below: () => 22,
    goToOwnMessage: () => went.push("message"),
    goToEnd: () => went.push("end"),
    bar: () => bar,
    goToPart: (part) => parts.push(part * 16),
  });
  // Held in its second row it stays under the hand, and no further than the bar.
  expect(rows.mouse(event("press", 14))).toBe(true);
  expect(parts, "nothing moves until the hand does").toEqual([]);
  for (const row of [13, 15, 1, 40]) expect(rows.mouse(event("drag", row))).toBe(true);
  expect(parts).toEqual([9, 11, 0, 16]);
  // At the end there is no bar any more; the hand still has it.
  bar = undefined;
  expect(rows.mouse(event("drag", 14))).toBe(true);
  expect(parts.at(-1)).toBe(10);
  expect(rows.mouse(event("release", 3))).toBe(true);
  expect(rows.mouse(event("drag", 9)), "let go").toBe(false);
  bar = { column: 8, top: 2, rows: 20, from: 10, to: 14 };
  expect([rows.mouse(event("press", 5)), rows.mouse(event("release", 5))]).toEqual([true, true]);
  expect(parts.at(-1)).toBe(0);
  // Beside its column the text and the two rows have the button, and another button is not for the bar.
  expect(rows.mouse({ ...event("press", 14), col: 8 })).toBe(false);
  expect(rows.mouse(event("press", 14, "right"))).toBe(false);
  expect(went).toEqual([]);
});

it("guards against NaN when the thumb fills the entire bar and clears held state on resize", () => {
  const parts: number[] = [];
  const bar: PaintedBar = { column: 8, top: 2, rows: 2, from: 0, to: 2 };
  const rows = new ChatRows({
    ownMessage: () => undefined,
    below: () => undefined,
    goToOwnMessage: () => {},
    goToEnd: () => {},
    bar: () => bar,
    goToPart: (part) => parts.push(part),
  });
  expect(rows.mouse(event("press", 3))).toBe(true);
  expect(rows.mouse(event("drag", 4))).toBe(true);
  expect(parts).toEqual([0]);
  expect(Number.isNaN(parts[0])).toBe(false);
  rows.clear();
  expect(rows.mouse(event("drag", 4))).toBe(false);
});

it("keeps a held scrollbar drag when bar height shifts (e.g. agent row appears) and drops it on clear() after resize", () => {
  const parts: number[] = [];
  let bar: PaintedBar = { column: 171, top: 0, rows: 30, from: 0, to: 10 };
  const rows = new ChatRows({
    ownMessage: () => undefined,
    below: () => undefined,
    goToOwnMessage: () => {},
    goToEnd: () => {},
    bar: () => bar,
    goToPart: (part) => parts.push(part),
  });
  expect(rows.mouse({ kind: "press", button: "left", col: 172, row: 2 })).toBe(true);
  // An agent row or sticky header appears while dragging: drag continues smoothly
  bar = { column: 171, top: 1, rows: 28, from: 0, to: 10 };
  expect(rows.mouse({ kind: "drag", button: "left", col: 172, row: 12 })).toBe(true);
  expect(parts).toEqual([0.5]);
  // Actual terminal resize clears active drag cleanly
  rows.clear();
  expect(rows.mouse({ kind: "drag", button: "left", col: 120, row: 15 })).toBe(false);
  expect(parts).toEqual([0.5]);
});
