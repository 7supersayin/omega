import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ModelSigns } from "../held-request.js";
import { createRunTally, type RunTally } from "./run-status.js";

const NOON = new Date(2026, 11, 25, 12, 0, 0).getTime();
let tally: RunTally;
let signs: ModelSigns | undefined;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOON);
  signs = undefined;
  tally = createRunTally({ modelName: () => "Opus 5.6", signs: () => signs });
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
  signs = { askedAt: NOON, thinks: false, ...signs, lastAt: Date.now(), ...more };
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
    expect(row()).toBe("Opus 5.6 works on your message · 13s · Esc stops");
    expect(rowNow()?.isQuiet).toBeUndefined();
    passes(4);
    expect(below()).toBe("The service is there: last sign of life 5s ago");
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

  it("says that it thinks when the service says so, and not for ever", () => {
    send();
    alive({ thinks: true });
    passes(5);
    expect(row()).toBe("Thinking · 5s · Esc stops");
    passes(6);
    expect(row()).toBe("No sign from Opus 5.6 for 11s, still waiting · Esc stops");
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
    expect(row()).toBe("Opus 5.6 works on the next step · 5s · Esc stops");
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
