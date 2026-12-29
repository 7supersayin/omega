import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ModelSigns } from "../held-request.js";
import { createRunTally, type RunTally } from "./run-status.js";

const NOON = new Date(2026, 11, 25, 12, 0, 0).getTime();
let tally: RunTally;
let signs: ModelSigns | undefined;
let notice: string | undefined;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOON);
  signs = undefined;
  notice = undefined;
  tally = createRunTally({
    modelName: () => "Opus 5.6",
    signs: () => signs,
    model: () => ({
      tone: "working",
      phase: "thinking",
      elapsed: "1s",
      hint: "",
      ...(notice === undefined ? {} : { notice }),
    }),
  });
  tally.fitTo({ columns: 100, rows: 40, calm: false, key: true });
});
afterEach(() => {
  tally.dispose();
  vi.useRealTimers();
});

const rowNow = () => tally.getSnapshot().rows.find(({ first }) => first);
const row = (): string => rowNow()?.text ?? "";
const below = (): string => tally.getSnapshot().rows.at(-1)?.text ?? "";
const passes = (seconds: number): void => void vi.advanceTimersByTime(seconds * 1_000);
/** The message goes out, and the request a moment later. */
const send = (): void => {
  tally.asked("why is the cart slow?");
  tally.status({ busy: true, statusLabel: "thinking" });
  signs = { askedAt: Date.now(), thinks: false };
};
const alive = (more: Partial<ModelSigns> = {}): void => {
  signs = { askedAt: NOON, thinks: false, from: "Anthropic", ...signs, lastAt: Date.now(), ...more };
};

describe("the time in which the model is awaited", () => {
  it("counts from the third second on, and then every second", () => {
    send();
    passes(2);
    expect(row()).toBe("Waiting for Opus 5.6 · Esc stops");
    const seen = new Set<string>();
    for (let second = 3; second < 10; second += 1) {
      passes(1);
      seen.add(row());
    }
    expect([...seen][0]).toBe("Waiting for Opus 5.6 · 3s · Esc stops");
    expect(seen.size).toBe(7);
  });

  it("keeps one quiet waiting line and marks quietness cleanly without premature advice", () => {
    send();
    passes(12);
    expect(row()).toBe("Waiting for Opus 5.6 · 12s · Esc stops");
    expect(rowNow()?.isQuiet).toBe(true);
    expect(below()).toBe("");
    alive();
    passes(1);
    expect(row()).toBe("Waiting for Opus 5.6 · 13s · Esc stops");
    expect(rowNow()?.isQuiet).toBeUndefined();
    passes(4);
    expect(below()).toBe("");
    passes(8);
    expect(row()).toBe("Waiting for Opus 5.6 · 25s · Esc stops");
    expect(rowNow()?.isQuiet).toBe(true);
    expect(below()).toBe("");
  });

  it("says that it asks again by itself, when its time begins anew", () => {
    send();
    passes(60);
    signs = { askedAt: Date.now(), thinks: false, tries: 2 };
    passes(1);
    expect(row()).toBe("Waiting for Opus 5.6, try 2 · 1m 01s · Esc stops");
    passes(11);
    expect(row()).toBe("Waiting for Opus 5.6, try 2 · 1m 12s · Esc stops");
  });

  it("has the words for the detailed view, and none while a step runs", () => {
    expect(tally.aboutModel()).toBeUndefined();
    send();
    expect(tally.aboutModel()).toBe("Waiting for Opus 5.6");
    passes(12);
    expect(tally.aboutModel()).toBe("Waiting for Opus 5.6");
    tally.step({ id: "1", name: "file_read", detail: "a.ts", state: "running" });
    expect(tally.aboutModel()).toBeUndefined();
  });

  it("keeps the detailed view clean while thinking without appending noisy silence suffixes", () => {
    send();
    alive({ thinks: true });
    passes(59);
    expect(tally.aboutModel()).toBe("Opus 5.6 is thinking");
    passes(6);
    expect(tally.aboutModel()).toBe("Opus 5.6 is thinking");
    expect(tally.aboutModel(20)).toBe("Thinking");
  });

  it("says that it thinks only when thinking, stays silent below for 3 minutes, then shows one quiet sentence", () => {
    send();
    alive({ thinks: true });
    passes(11);
    expect(row()).toBe("Opus 5.6 is thinking · 11s · Esc stops");
    expect(below()).toBe("");
    passes(30);
    expect(below()).toBe("");
    passes(18);
    expect(row()).toBe("Opus 5.6 is thinking · 59s · Esc stops");
    expect(rowNow()?.isQuiet).toBeUndefined();
    passes(6);
    expect(rowNow()?.isQuiet).toBe(true);
    expect(below()).toBe("");
    passes(105);
    expect(row()).toBe("Opus 5.6 is thinking · 2m 50s · Esc stops");
    expect(below()).toBe("");
    passes(10);
    expect(row()).toBe("Opus 5.6 is thinking · 3m 00s");
    expect(below()).toBe("A long thought can take minutes. Esc stops.");
    alive({ thinks: true });
    passes(1);
    expect(rowNow()?.isQuiet).toBeUndefined();
    expect(below()).toBe("");
  });

  it("gives no premature advice to stop under 3 minutes after the service has begun", () => {
    send();
    alive({ begun: true });
    for (let second = 0; second < 80; second += 1) {
      passes(1);
      expect(row()).toMatch(/^Waiting for Opus 5\.6(?: · [\dms ]+)? · Esc stops$/u);
      expect(below()).toBe("");
    }
  });

  it("shows the quiet 3-minute sentence in /access on mode too", () => {
    tally.fitTo({ columns: 100, rows: 40, calm: true, key: true });
    send();
    alive({ thinks: true });
    passes(170);
    expect(below()).toBe("");
    passes(10);
    expect(below()).toBe("A long thought can take minutes. Esc stops.");
  });

  it("still says that it is the second try when the service has begun again", () => {
    send();
    alive({ thinks: true, tries: 2 });
    passes(9);
    expect(row()).toBe("Opus 5.6 is thinking, try 2 · 9s · Esc stops");
    signs = { ...signs!, thinks: false, begun: true };
    passes(1);
    expect(row()).toBe("Waiting for Opus 5.6, try 2 · 10s · Esc stops");
    signs = { ...signs!, begun: false };
    passes(1);
    expect(row()).toBe("Waiting for Opus 5.6, try 2 · 11s · Esc stops");
    alive();
    passes(1);
    expect(row()).toBe("Waiting for Opus 5.6, try 2 · 12s · Esc stops");
    signs = { ...signs!, thinks: true, lastAt: Date.now() - 65_000 };
    passes(55);
    expect(tally.aboutModel()).toBe("Opus 5.6 is thinking, try 2");
  });

  it("never claims the model is thinking when only keep-alive signs arrive", () => {
    send();
    for (let second = 0; second < 40; second += 1) {
      alive();
      passes(1);
      expect(row()).toMatch(/^Waiting for Opus 5\.6/u);
      expect(row()).not.toContain("is thinking");
    }
  });

  it("keeps the quiet sentence clean in a narrow window after 3 minutes", () => {
    tally.fitTo({ columns: 53, rows: 20, calm: false, key: true });
    send();
    alive({ thinks: true });
    passes(45);
    expect([row(), below()]).toEqual([
      "Opus 5.6 is thinking · 45s · Esc stops",
      "",
    ]);
    passes(135);
    expect(below()).toBe("A long thought can take minutes. Esc stops.");
  });

  it("names what Omega does itself, and nothing that is over at once", () => {
    send();
    const step = { id: "1", name: "run_task_tree", detail: "" };
    tally.step({ ...step, state: "running" });
    passes(0.5);
    expect(row()).not.toContain("Planning");
    passes(1);
    expect(row()).toBe("Planning the work · Esc stops");
    expect(below()).toBe("Omega splits it into parts first");
    passes(23);
    expect(row()).toBe("Planning the work · 24s · Esc stops");
    tally.step({ ...step, state: "ok", output: "a", summary: "done", elapsedMs: 24_500 });
    signs = { askedAt: Date.now(), thinks: false };
    passes(1);
    expect(row()).not.toContain("Planning");
    for (const [name, words] of [
      ["continue_task_tree", "Going on with the plan"],
      ["inspect_task_tree", "Checking the plan"],
      ["inspect_background_tasks", "Handling background work"],
      ["harness_status", "Looking something up"],
    ] as const) {
      tally.step({ id: name, name, detail: "", state: "running" });
      passes(2);
      expect(row()).toContain(words);
      tally.step({ id: name, name, detail: "", state: "ok", output: "a", summary: "done", elapsedMs: 2_000 });
      passes(1);
    }
  });

  it("omits premature 30s advice, omits Esc when Esc is taken at 3m, and keeps written-text reassurance", () => {
    const taken = { columns: 100, rows: 40, calm: false, key: true, escIsTaken: true };
    send();
    notice = "no data for 30s";
    passes(30);
    expect(below()).toBe("");
    passes(150);
    expect(below()).toBe("A long thought can take minutes. Esc stops.");
    tally.fitTo(taken);
    expect(below()).toBe("A long thought can take minutes.");
    tally.fitTo({ ...taken, escIsTaken: false });
    notice = undefined;
    tally.delta("It is slow because ");
    notice = "no data for 15s";
    passes(15);
    expect(below()).toBe("What is written stays when you press Esc");
  });

  it("writes only while words come, and counts them", () => {
    send();
    alive();
    for (const piece of ["one two three four fi", "ve six seven eight nine ten eleven "])
      tally.delta(piece);
    passes(1);
    expect(row()).toBe("Writing, 10 words · Esc stops");
    // Normal 21s pause during Opus streaming stays calm instead of flashing premature stall text
    passes(21);
    expect(row()).toBe("Writing, 10 words · 22s · Esc stops");
    passes(40);
    expect(row()).toBe("No new words for 1m 02s, still waiting for the rest · Esc stops");
    tally.delta("twelve ");
    passes(1);
    expect(row()).toBe("Writing, 10 words · 1m 03s · Esc stops");
  });

  it("waits cleanly for the model after a step", () => {
    send();
    const step = { id: "1", name: "file_read", detail: "src/cart.js" };
    tally.step({ ...step, state: "running" });
    passes(2);
    tally.step({ ...step, state: "ok", output: "a", summary: "1 line", elapsedMs: 2_000 });
    signs = { askedAt: Date.now(), thinks: false };
    passes(2);
    expect(row()).toBe("Waiting for Opus 5.6 · 4s · Esc stops");
    alive();
    passes(1);
    expect(row()).toBe("Waiting for Opus 5.6 · 5s · Esc stops");
    alive({ begun: true });
    passes(1);
    expect(row()).toBe("Waiting for Opus 5.6 · 6s · Esc stops");
  });

  it("cuts no word in a narrow window", () => {
    tally.fitTo({ columns: 52, rows: 20, calm: false, key: true });
    send();
    passes(12);
    expect(row()).toBe("Waiting for Opus 5.6 · 12s · Esc stops");
    signs = { askedAt: Date.now(), thinks: false, tries: 2 };
    passes(62);
    expect(row()).toBe("Waiting for Opus 5.6, try 2 · 1m 14s · Esc stops");
    alive();
    tally.delta("one two three ");
    passes(61);
    expect(row()).toBe("No new words for 1m 01s, still waiting · Esc stops");
    expect(tally.aboutModel(23)).toBe("No new words for 1m 01s");
  });

  it("keeps its words in the detailed view between two requests", () => {
    send();
    expect(tally.aboutModel()).toBe("Waiting for Opus 5.6");
    for (const word of ["one two three four five six ", "seven eight nine ten eleven "])
      tally.delta(word);
    signs = undefined;
    expect(tally.aboutModel()).toBe("Writing, 10 words");
  });
});
