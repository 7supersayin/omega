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
    expect(row()).toBe("Asking Opus 5.6 · Esc stops");
    const seen = new Set<string>();
    for (let second = 3; second < 10; second += 1) {
      passes(1);
      seen.add(row());
    }
    expect([...seen][0]).toBe("Asking Opus 5.6 · 3s · Esc stops");
    expect(seen.size).toBe(7);
  });

  it("does not say the same of a service that is slow and of one that is dead", () => {
    send();
    passes(12);
    expect(row()).toBe("No answer from Opus 5.6 for 12s, still waiting · Esc stops");
    expect(rowNow()?.isQuiet).toBe(true);
    expect(below()).toBe("");
    alive();
    passes(1);
    // Only signs of life came: nobody knows whether it has begun.
    expect(row()).toBe("Anthropic has your message · 13s · Esc stops");
    expect(rowNow()?.isQuiet).toBeUndefined();
    passes(4);
    expect(below()).toBe("No words yet. Last sign 5s ago");
    passes(8);
    expect(row()).toBe("No sign from Opus 5.6 for 13s, still waiting · Esc stops");
    expect(below()).toBe("");
  });

  it("says that it asks again by itself, when its time begins anew", () => {
    send();
    passes(60);
    signs = { askedAt: Date.now(), thinks: false, tries: 2 };
    passes(1);
    expect(row()).toBe("Asking Opus 5.6 again, try 2 · 1m 01s · Esc stops");
    passes(11);
    expect(row()).toBe("No answer from Opus 5.6 for 12s, try 2, still waiting · Esc stops");
  });

  it("has the words for the detailed view, and none while a step runs", () => {
    expect(tally.aboutModel()).toBeUndefined();
    send();
    expect(tally.aboutModel()).toBe("Asking Opus 5.6");
    passes(12);
    expect(tally.aboutModel()).toBe("No answer from Opus 5.6 for 12s, still waiting");
    tally.step({ id: "1", name: "file_read", detail: "a.ts", state: "running" });
    expect(tally.aboutModel()).toBeUndefined();
  });

  it("says in the detailed view itself for how long no sign has come: no row stands below it", () => {
    send();
    alive({ thinks: true });
    passes(59);
    expect(tally.aboutModel()).toBe("Opus 5.6 is thinking");
    passes(6);
    expect(tally.aboutModel()).toBe("Opus 5.6 is thinking, no sign for 1m 05s");
    expect(tally.aboutModel(44)).toBe("Thinking, no sign for 1m 05s");
  });

  it("says that it thinks for as long as the service said so last, and when the last sign came", () => {
    send();
    alive({ thinks: true });
    passes(11);
    expect(row()).toBe("Opus 5.6 is thinking · 11s · Esc stops");
    expect(below()).toBe("Its thoughts are not shown. Last sign 11s ago");
    passes(30);
    expect(below()).toBe("Its thoughts are not shown, and long ones can take minutes. Last sign 41s ago");
    passes(18);
    expect(row()).toBe("Opus 5.6 is thinking · 59s · Esc stops");
    expect(rowNow()?.isQuiet).toBeUndefined();
    passes(6);
    expect(rowNow()?.isQuiet).toBe(true);
    expect(below()).toBe("Its thoughts are not shown. No sign for 1m 05s");
    passes(105);
    expect(row()).toBe("Opus 5.6 is thinking · 2m 50s · Esc stops");
    expect(below()).toBe("Its thoughts are not shown. No sign for 2m 50s");
    alive({ thinks: true });
    passes(1);
    expect(rowNow()?.isQuiet).toBeUndefined();
  });

  it("gives no advice to stop at any second after the service has begun", () => {
    send();
    alive({ begun: true });
    for (let second = 0; second < 80; second += 1) {
      passes(1);
      expect(row()).toMatch(/^Opus 5\.6 works on your message(?: · [\dms ]+)? · Esc stops$/u);
      expect(below()).not.toMatch(/Esc|Nothing|still waiting/u);
    }
    expect(below()).toBe("No words yet. No sign for 1m 20s");
  });

  it("says also after /access on that no sign came for a minute, and changes that once a minute", () => {
    tally.fitTo({ columns: 100, rows: 40, calm: true, key: true });
    send();
    alive({ thinks: true });
    passes(50);
    expect([row(), below()]).toEqual(["Opus 5.6 is thinking · Esc stops", ""]);
    const seen = new Set<string>();
    for (let step = 0; step < 13; step += 1) {
      passes(10);
      seen.add(below());
    }
    expect([...seen].filter((it) => it !== "")).toEqual([
      "Its thoughts are not shown. No sign for 1m",
      "Its thoughts are not shown. No sign for 2m",
      "Its thoughts are not shown. No sign for 3m",
    ]);
  });

  it("still says that it is the second try when the service has begun again", () => {
    send();
    alive({ thinks: true, tries: 2 });
    passes(9);
    expect(row()).toBe("Opus 5.6 is thinking, try 2 · 9s · Esc stops");
    signs = { ...signs!, thinks: false, begun: true };
    passes(1);
    expect(row()).toBe("Opus 5.6 works on your message, try 2 · 10s · Esc stops");
    signs = { ...signs!, begun: false };
    passes(1);
    expect(row()).toContain("No sign from Opus 5.6 for 11s, try 2");
    alive();
    passes(1);
    expect(row()).toBe("Anthropic has your message, try 2 · 12s · Esc stops");
    signs = { ...signs!, thinks: true, lastAt: Date.now() - 65_000 };
    passes(55);
    expect(tally.aboutModel()).toMatch(/^Opus 5\.6 is thinking, try 2, no sign for \d+m \d\ds$/u);
  });

  it("never says that a service works on it when only signs of life come", () => {
    send();
    for (let second = 0; second < 40; second += 1) {
      alive();
      passes(1);
      expect(row()).toMatch(/^Anthropic has your message/u);
    }
  });

  it("cuts none of these words in a narrow window", () => {
    tally.fitTo({ columns: 53, rows: 20, calm: false, key: true });
    send();
    alive({ thinks: true });
    passes(45);
    expect([row(), below()]).toEqual([
      "Opus 5.6 is thinking · 45s · Esc stops",
      "Long thoughts can take minutes. Last sign 45s ago",
    ]);
    passes(20);
    expect(below()).toBe("Its thoughts are not shown. No sign for 1m 05s");
    signs = { ...signs!, thinks: false, begun: true, lastAt: Date.now() - 45_000 };
    passes(1);
    expect(below()).toBe("That can take minutes. Last sign 46s ago");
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

  it("says what is safe when nobody answers, and names no key that has another job", () => {
    const taken = { columns: 100, rows: 40, calm: false, key: true, escIsTaken: true };
    send();
    notice = "no data for 15s";
    passes(15);
    expect(below()).toBe("Nothing has come back yet. Esc stops, then Up and Enter ask again");
    tally.fitTo(taken);
    expect(below()).toBe("Nothing has come back yet");
    tally.fitTo({ ...taken, escIsTaken: false });
    notice = undefined;
    const step = { id: "1", name: "shell", detail: "npm test" };
    tally.step({ ...step, state: "running" });
    passes(2);
    tally.step({ ...step, state: "ok", output: "a", summary: "1 line", elapsedMs: 2_000 });
    signs = { askedAt: Date.now(), thinks: false };
    alive();
    passes(1);
    expect(row()).toContain("Anthropic has the result of npm test");
    signs = { askedAt: Date.now(), thinks: false };
    notice = "no data for 15s";
    passes(15);
    expect(row()).toContain("No answer from Opus 5.6 for 15s, still waiting");
    expect(below()).toBe("Nothing since npm test. Esc stops, /continue goes on");
    tally.fitTo(taken);
    expect(below()).toBe("Nothing since npm test");
    tally.fitTo({ ...taken, escIsTaken: false });
    tally.delta("It is slow because ");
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
    passes(5);
    expect(row()).toBe("No new words for 6s, still waiting for the rest · Esc stops");
    tally.delta("twelve ");
    passes(1);
    expect(row()).toBe("Writing, 10 words · 7s · Esc stops");
  });

  it("asks what comes next after a step", () => {
    send();
    const step = { id: "1", name: "file_read", detail: "src/cart.js" };
    tally.step({ ...step, state: "running" });
    passes(2);
    tally.step({ ...step, state: "ok", output: "a", summary: "1 line", elapsedMs: 2_000 });
    signs = { askedAt: Date.now(), thinks: false };
    passes(2);
    expect(row()).toBe("Asking Opus 5.6 what comes next · 4s · Esc stops");
    alive();
    passes(1);
    expect(row()).toBe("Anthropic has the last result · 5s · Esc stops");
    alive({ begun: true });
    passes(1);
    expect(row()).toBe("Opus 5.6 works on the next step · 6s · Esc stops");
  });

  it("cuts no word in a narrow window", () => {
    tally.fitTo({ columns: 52, rows: 20, calm: false, key: true });
    send();
    passes(12);
    expect(row()).toBe("No answer for 12s, still waiting · Esc stops");
    signs = { askedAt: Date.now(), thinks: false, tries: 2 };
    passes(62);
    expect(row()).toBe("No answer for 1m 02s, try 2 · Esc stops");
    alive();
    tally.delta("one two three ");
    passes(6);
    expect(row()).toBe("No new words for 6s, still waiting · Esc stops");
    expect(tally.aboutModel(20)).toBe("No new words for 6s");
  });

  it("keeps its words in the detailed view between two requests", () => {
    send();
    expect(tally.aboutModel()).toBe("Asking Opus 5.6");
    for (const word of ["one two three four five six ", "seven eight nine ten eleven "])
      tally.delta(word);
    signs = undefined;
    expect(tally.aboutModel()).toBe("Writing, 10 words");
  });
});
