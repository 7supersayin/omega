/** The list of `/forget` in windows of different sizes: a fact that its row cannot hold, and a low window. */
import { afterEach, expect, it, vi } from "vitest";
import { createTrackedInkRenderer } from "../ink-test-renderer.test-helper.js";
import { defaultTuiTheme } from "../theme.js";
import { ForgetList, forgottenText, foundIn } from "./ForgetList.js";

const { render, cleanup } = createTrackedInkRenderer();
afterEach(cleanup);
const DOWN = "\u001b[B";
const UP = "\u001b[A";
const LONG = `the tea stands on the shelf beside the blue cups that my grandmother gave me, ${"and so on, ".repeat(6)}and it ends here`;

function open(rows: number, facts: readonly string[], onForget: () => void = () => undefined) {
  const asked = foundIn(
    "tea",
    facts.map((content, at) => ({ id: `t${at}`, content, derived: false })),
    false,
  );
  const nothing = (): void => undefined;
  const app = render(
    <ForgetList
      theme={defaultTuiTheme}
      asked={asked}
      columns={60}
      rows={rows}
      onForget={onForget}
      onClose={nothing}
      onText={nothing}
    />,
  );
  return { app, frame: () => (app.lastFrame() ?? "").replace(/[\s│╭╮╰╯─]+/gu, " ") };
}
const FACTS = [LONG, ...Array.from({ length: 12 }, (_, at) => `tea number ${at}`)];

it("shows the marked fact in full where the window has the rows for it", async () => {
  const { app, frame } = open(40, FACTS);
  const height = (): number => (app.lastFrame() ?? "").split("\n").length;
  const before = height();
  expect(frame()).not.toContain("it ends here");
  app.stdin.write(DOWN);
  await vi.waitFor(() => expect(frame()).toContain("it ends here"));
  expect(height()).toBe(before); // nothing jumps
  app.stdin.write(DOWN);
  await vi.waitFor(() => expect(frame()).not.toContain("it ends here"));
  expect(height()).toBe(before);
});

it("keeps rows for the facts in a low window", () => {
  const { app } = open(20, FACTS);
  const rows = (app.lastFrame() ?? "").split("\n").filter((row) => row.includes("[ ]"));
  expect(rows.length).toBeGreaterThanOrEqual(4);
});

it("opens with the first fact, and its last lines do not move it", async () => {
  const { app, frame } = open(20, FACTS.slice(1));
  const shown = (): readonly string[] => frame().match(/tea number \d+/gu) ?? [];
  const first = shown();
  expect(first[0]).toBe("tea number 0");
  expect(frame()).toContain("❯ Keep them all");
  app.stdin.write(UP);
  await vi.waitFor(() => expect(frame()).toContain("❯ Forget all 12"));
  expect(shown()).toEqual(first);
  app.stdin.write(UP);
  await vi.waitFor(() => expect(frame()).toContain("❯ [ ] tea number 11"));
  app.stdin.write(DOWN);
  await vi.waitFor(() => expect(frame()).toContain("❯ Forget all 12"));
  expect(shown()).toContain("tea number 11");
});

it("one long fact leaves room for the question in a low window", () => {
  const low = open(12, [LONG]);
  expect(low.frame()).toContain("Forget this? “the tea stands on the shelf");
  expect(low.frame()).toContain("…”");
  expect((low.app.lastFrame() ?? "").trim().split("\n").length).toBeLessThanOrEqual(9);
  const high = open(40, [LONG]);
  expect(high.frame()).toContain("it ends here”");
});

it("keys that came together with the question forget nothing", async () => {
  const onForget = vi.fn();
  const { app, frame } = open(40, ["I like tea"], onForget);
  app.stdin.write(DOWN);
  app.stdin.write("\r");
  await vi.waitFor(() => expect(frame()).toContain("❯ Yes, forget it"));
  expect(onForget).not.toHaveBeenCalled();
  await vi.waitFor(
    () => {
      app.stdin.write("\r");
      expect(onForget).toHaveBeenCalledTimes(1);
    },
    { timeout: 5_000, interval: 700 },
  );
});

it("does not call a fact forgotten when only the notes of it went", () => {
  const text = forgottenText(["x"], [{ content: "a note", verified: true }]);
  expect(text).toBe(
    "Omega did not find this any more: x\nWhat it had noted down from it is gone. /forget undo brings that back.",
  );
});

it("names ten of many that are gone, and counts the others", () => {
  const facts = Array.from({ length: 13 }, (_, at) => `tea number ${at}`);
  const text = forgottenText(
    facts,
    facts.map((content) => ({ content, verified: true })),
  );
  expect(text).toContain("✓ Forgotten, 13 facts:");
  expect(text).toContain("  and 3 more\n/forget undo brings them back.");
  expect(forgottenText(["x"], [])).toContain("Nothing was forgotten");
  expect(forgottenText(["x"], [{ content: "x", verified: false, isInOthers: true }])).toBe(
    "✓ Forgotten: x. /forget undo brings it back.",
  );
});
