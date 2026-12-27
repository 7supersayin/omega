import { expect, it } from "vitest";
import { ChatRows } from "./chat-rows.js";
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
