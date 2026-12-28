import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { goesOnRow, startLimitWait, usedUpAgain, waitChoice, wentOnLine } from "./limit-wait.js";

/** 12:10 on 15 June 2026, a Monday, on the clock of the computer that runs the test. */
const NOW = new Date(2026, 5, 15, 12, 10).getTime();
const at = (day: number, hour: number, minute = 0) =>
  new Date(2026, 5, day, hour, minute).getTime();
const MINUTE = 60_000;
const cutOff = { isCutOff: true, isOnPlan: true, needsPerson: false };
const plan = (until?: number) =>
  ({ why: "plan used up", ...(until === undefined ? {} : { until }) }) as const;

describe("the way on that waits", () => {
  it("is marked and happens by itself when a plan works again within 12 hours", () => {
    expect(waitChoice(plan(at(15, 14, 30)), cutOff, NOW)).toEqual({
      kind: "wait",
      label: "Go on by itself at 14:30",
      until: at(15, 14, 30),
      marked: true,
      byItself: true,
    });
    expect(waitChoice(plan(at(16, 0, 10)), cutOff, NOW)).toMatchObject({
      label: "Go on by itself tomorrow at 00:10",
      marked: true,
    });
  });

  it("stands there unmarked up to 8 days, and not at all beyond or without a time", () => {
    expect(waitChoice(plan(at(18, 9)), cutOff, NOW)).toEqual({
      kind: "wait",
      label: "Go on by itself on Thursday at 09:00",
      until: at(18, 9),
    });
    expect(waitChoice(plan(at(23, 12, 10)), cutOff, NOW)?.label).toBe(
      "Go on by itself on 23 June at 12:10",
    );
    for (const until of [at(23, 12, 11), undefined])
      expect(waitChoice(plan(until), cutOff, NOW)).toBeUndefined();
  });

  it("waits for the person where each request costs, and when it already went on alone", () => {
    const until = at(15, 14, 30);
    for (const work of [
      { ...cutOff, isOnPlan: false },
      { ...cutOff, needsPerson: true },
    ]) {
      const choice = waitChoice({ why: "limit used up", until }, work, NOW);
      expect(choice).toMatchObject({ marked: true });
      expect(choice).not.toHaveProperty("byItself");
    }
  });

  it("asks a person to say so once the time is over", () => {
    const choice = waitChoice(plan(NOW - 1), cutOff, NOW);
    expect(choice).toEqual({ kind: "wait", label: "Go on now", until: NOW - 1, marked: true });
  });

  it("is not offered after a finished answer, nor for an end that no time heals", () => {
    const until = at(15, 14, 30);
    expect(waitChoice(plan(until), { ...cutOff, isCutOff: false }, NOW)).toBeUndefined();
    for (const why of ["no credit", "revoked", "no answer"] as const)
      expect(waitChoice({ why, until }, cutOff, NOW)).toBeUndefined();
  });

  it("says what happens in plain words", () => {
    expect(goesOnRow(at(15, 14, 30), NOW)).toBe("goes on at 14:30");
    expect(usedUpAgain(at(15, 16, 10))).toBe(
      "Used up again at 16:10. I stopped here so that your new plan time is not spent while you are away.",
    );
    expect(wentOnLine(undefined, at(15, 14, 31))).toBe("Going on at 14:31.");
    expect(wentOnLine(at(15, 15, 5), at(15, 15, 5) + 20_000)).toBe(
      "I was asleep until 15:05, going on now.",
    );
  });
});

describe("the wait", () => {
  beforeEach(() => vi.useFakeTimers({ now: NOW }));
  afterEach(() => vi.useRealTimers());

  const start = (random = 0, notedEnd: () => number | undefined = () => undefined) => {
    const onTime = vi.fn();
    const onLater = vi.fn();
    const wait = startLimitWait({
      until: at(15, 14, 30),
      notedEnd,
      onLater,
      onTime,
      random: () => random,
    });
    return { wait, onTime, onLater };
  };

  it("goes on a little behind the time, each window at a moment of its own", () => {
    const [first, last] = [start(0), start(0.999)];
    vi.advanceTimersByTime(140 * MINUTE);
    expect(first.onTime).not.toHaveBeenCalled();
    vi.advanceTimersByTime(15_000);
    expect(first.onTime).toHaveBeenCalledExactlyOnceWith({});
    expect(last.onTime).not.toHaveBeenCalled();
    vi.advanceTimersByTime(60_000);
    expect(last.onTime).toHaveBeenCalledExactlyOnceWith({});
    vi.advanceTimersByTime(60 * MINUTE);
    expect(first.onTime).toHaveBeenCalledTimes(1);
  });

  it("goes on when a computer that slept over the time wakes, and says so", () => {
    const { onTime } = start();
    vi.advanceTimersByTime(10 * MINUTE);
    vi.setSystemTime(at(15, 15, 5)); // no timer ran meanwhile
    vi.advanceTimersByTime(15_000);
    expect(onTime).not.toHaveBeenCalled();
    vi.advanceTimersByTime(15_000);
    expect(onTime).toHaveBeenCalledExactlyOnceWith({ sleptUntil: at(15, 15, 5) + 15_000 });
  });

  it("does not go on in the minute before the one that it named", () => {
    const onTime = vi.fn();
    startLimitWait({
      until: at(15, 14, 29) + 5_000,
      notedEnd: () => undefined,
      onLater: vi.fn(),
      onTime,
      random: () => 0,
    });
    vi.advanceTimersByTime(140 * MINUTE);
    expect(onTime).not.toHaveBeenCalled();
    vi.advanceTimersByTime(15_000);
    expect(onTime).toHaveBeenCalledTimes(1);
  });

  it("does not speak of a sleep that ended before the time", () => {
    const { onTime } = start();
    vi.setSystemTime(at(15, 14, 0));
    vi.advanceTimersByTime(31 * MINUTE);
    expect(onTime).toHaveBeenCalledExactlyOnceWith({});
  });

  it("waits on, without asking, when another window has noted a later time", () => {
    let noted: number | undefined = at(15, 19, 30);
    const { wait, onTime, onLater } = start(0, () => noted);
    vi.advanceTimersByTime(142 * MINUTE);
    expect(onLater).toHaveBeenCalledExactlyOnceWith(at(15, 19, 30));
    expect(wait.until).toBe(at(15, 19, 30));
    noted = undefined;
    vi.advanceTimersByTime(297 * MINUTE);
    expect(onTime).not.toHaveBeenCalled();
    vi.advanceTimersByTime(4 * MINUTE);
    expect(onTime).toHaveBeenCalledExactlyOnceWith({});
  });

  it("ends for good when it is stopped", () => {
    const { wait, onTime } = start();
    wait.stop();
    vi.advanceTimersByTime(24 * 60 * MINUTE);
    expect(onTime).not.toHaveBeenCalled();
  });
});
