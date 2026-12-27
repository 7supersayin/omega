import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sanitizeTuiPreferences } from "./preferences.js";
import { rowsOfReport, scrollSpeedIn, WheelRows } from "./wheel-step.js";

describe("the rows for a report of the wheel", () => {
  it("are one, however slow or quick, and three where a terminal sends one report for a whole notch", () => {
    for (const TERM_PROGRAM of [
      "iTerm.app",
      "Apple_Terminal",
      "ghostty",
      "WezTerm",
      "tmux",
      undefined,
    ])
      for (const platform of ["darwin", "linux"] as const)
        expect(rowsOfReport({ TERM_PROGRAM }, platform), `${TERM_PROGRAM} ${platform}`).toBe(1);
    expect(rowsOfReport({ TERM_PROGRAM: "vscode" }, "darwin")).toBe(3);
    expect(rowsOfReport({}, "win32")).toBe(3);
    expect(rowsOfReport({ WT_SESSION: "a-window" }, "linux")).toBe(3);
  });

  it("are what the person has set, everywhere", () => {
    expect(rowsOfReport({ TERM_PROGRAM: "vscode" }, "darwin", 1)).toBe(1);
    expect(rowsOfReport({}, "darwin", 5)).toBe(5);
    expect(sanitizeTuiPreferences({ scrollSpeed: 5 }).scrollSpeed).toBe(5);
    for (const wrong of [0, 11, 2.5, "3", null, -1, Number.NaN]) {
      expect(scrollSpeedIn(wrong)).toBeUndefined();
      expect(sanitizeTuiPreferences({ scrollSpeed: wrong })).toEqual({});
    }
  });
});

describe("the rows for one picture", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());
  const chat = (rows = 40) => {
    const given: number[] = [];
    let now = 1000;
    const wheel = new WheelRows(
      (moved) => void given.push(moved),
      () => rows,
      () => now,
    );
    const pass = (ms: number): void => {
      now += ms;
      vi.advanceTimersByTime(ms);
    };
    const report = (moved: number, count = 1): void => {
      for (let i = 0; i < count; i += 1) wheel.add(moved);
    };
    return { given, wheel, pass, report };
  };

  it("go at once, are added up while one is drawn, and end when the fingers do", () => {
    const { given, pass, report } = chat();
    report(1);
    expect(given).toEqual([1]);
    pass(3);
    report(1, 4);
    expect(given).toEqual([1]);
    pass(13);
    expect(given).toEqual([1, 4]);
    pass(1000);
    expect(given, "nothing moves any more").toEqual([1, 4]);
  });

  it("are one for each report of a slow finger, whatever the pauses", () => {
    for (const gap of [17, 45, 75, 100, 240, 1000]) {
      const { given, pass, report } = chat();
      for (let i = 0; i < 12; i += 1) {
        report(-1);
        pass(gap);
      }
      expect(given, `${gap} ms`).toEqual(Array.from({ length: 12 }, () => -1));
    }
  });

  it("take up and down together", () => {
    const { given, pass, report } = chat();
    report(1);
    report(1, 3);
    report(-1, 5);
    pass(20);
    expect(given).toEqual([1, -2]);
  });

  it("are never more than half of the window, and the rest is not made up for later", () => {
    const { given, pass, report } = chat(21);
    report(1);
    report(1, 60);
    pass(16);
    pass(1000);
    expect(given).toEqual([1, 10]);
  });

  it("are not wanted any more when somebody goes elsewhere", () => {
    const { given, wheel, pass, report } = chat();
    report(1, 5);
    wheel.forget();
    pass(100);
    expect(given).toEqual([1]);
  });
});
