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

describe("a swipe that still runs when a key sets the place", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());
  /** The rows that the chat goes, and what sends reports with a pause behind each. */
  const chat = () => {
    let [now, rows] = [1000, 0];
    const wheel = new WheelRows(
      (moved) => void (rows += moved),
      () => 40,
      () => now,
    );
    const pass = (ms: number): void => {
      for (let i = 0; i < ms; i += 1) {
        now += 1;
        vi.advanceTimersByTime(1);
      }
    };
    /** Omega does something else, and nothing is looked at. */
    const isBusy = (ms: number): void => void (now += ms);
    const swipe = (gaps: readonly number[], moved = 1): void => {
      for (const gap of gaps) {
        wheel.add(moved);
        pass(gap);
      }
    };
    /** What moved since it was last asked, with all that was still to come. */
    const went = (): number => {
      pass(20);
      const all = rows;
      rows = 0;
      return all;
    };
    return { wheel, pass, isBusy, swipe, went };
  };
  const times = (count: number, gap: number): number[] => Array.from({ length: count }, () => gap);
  /** The fingers are up, and what comes gets slower and slower. */
  const runOut = [
    ...times(6, 10),
    11,
    12,
    13,
    14,
    16,
    17,
    21,
    24,
    27,
    33,
    41,
    50,
    66,
    84,
    120,
    170,
  ];

  it("moves nothing any more, however long it runs on", () => {
    const { wheel, swipe, went } = chat();
    swipe(times(30, 10));
    expect(went()).toBe(30);
    swipe(times(30, 10));
    wheel.settle();
    went();
    swipe(runOut);
    expect(went()).toBe(0);
  });

  it("moves nothing either when Omega was busy meanwhile, whether the reports waited together or not", () => {
    for (const busy of [30, 70, 150, 400])
      for (const gap of [10, 40])
        for (const waited of [0, Math.floor(busy / gap)]) {
          const { wheel, isBusy, swipe, went } = chat();
          swipe(times(30, 10));
          wheel.settle();
          went();
          swipe(times(5, gap));
          isBusy(busy);
          swipe([...times(waited, 0), ...times(20, gap)]);
          expect(went(), `${busy} ms, then ${waited} at once, one each ${gap} ms`).toBe(0);
        }
  });

  it("is over when the fingers rest", () => {
    for (const rest of [200, 215, 5000]) {
      const { wheel, pass, swipe, went } = chat();
      swipe(times(30, 10));
      wheel.settle();
      went();
      swipe(times(20, 10));
      pass(rest - 10);
      swipe(times(5, 17));
      expect(went(), `${rest} ms`).toBe(5);
    }
  });

  it("is over with the first report in the other direction", () => {
    const { wheel, swipe, went } = chat();
    swipe(times(30, 10));
    wheel.settle();
    went();
    swipe(times(4, 10), -1);
    expect(went()).toBe(-4);
    swipe(times(4, 10));
    expect(went()).toBe(4);
  });

  it("does not hold a swipe that begins after a key that nothing ran before", () => {
    for (const before of [0, 1]) {
      const { wheel, pass, swipe, went } = chat();
      swipe(times(before, 10));
      pass(200);
      went();
      wheel.settle();
      swipe(times(5, 17));
      expect(went()).toBe(5);
    }
  });

  it("holds a new swipe that follows at once for a few reports, not for the whole of it", () => {
    for (const rest of [90, 120, 180])
      for (const gap of [8, 17]) {
        const { wheel, swipe, went } = chat();
        swipe(times(30, 10));
        wheel.settle();
        went();
        swipe([...times(9, 12), rest]);
        const count = Math.ceil(200 / gap);
        swipe(times(count, gap));
        expect(went(), `${rest} ms of rest, then one each ${gap} ms`).toBeGreaterThanOrEqual(
          count - 5,
        );
      }
  });
});
