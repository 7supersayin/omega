import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WheelByKeys } from "./wheel-by-keys.js";

const UP = "\u001B[A";
const DOWN = "\u001B[B";

describe("a wheel that arrives as arrow keys", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  function chat() {
    const seen = { rows: 0, keys: [] as string[], isHere: true };
    const wheel = new WheelByKeys(
      { isHere: () => seen.isHere, scroll: (rows) => void (seen.rows += rows) },
      (key) => void seen.keys.push(key),
    );
    /** The keys, so many milliseconds apart; what is not taken goes on, as in the guard. */
    const press = (keys: readonly string[], ms = 0): void => {
      for (const key of keys) {
        if (!wheel.takes(key)) seen.keys.push(key);
        if (ms > 0) vi.advanceTimersByTime(ms);
      }
    };
    return { seen, wheel, press };
  }

  it("scrolls a row for each key when they come together, and no key gets through", () => {
    const { seen, press } = chat();
    press([UP, UP, UP]);
    expect(seen).toMatchObject({ rows: 3, keys: [] });
    vi.advanceTimersByTime(1_000);
    press(["\u001BOB", "\u001BOB"]);
    vi.advanceTimersByTime(1_000);
    expect(seen).toMatchObject({ rows: 1, keys: [] });
  });

  it("goes on while the wheel turns slowly", () => {
    const { seen, press } = chat();
    press([UP, UP]);
    press([UP, UP, UP, DOWN], 60);
    expect(seen).toMatchObject({ rows: 4, keys: [] });
  });

  it("gives a key that a person presses on, a moment later", () => {
    const { seen, press } = chat();
    press([UP]);
    expect(seen.keys).toEqual([]);
    vi.advanceTimersByTime(25);
    expect(seen.keys).toEqual([UP]);
    // A key that is held down comes again after 30 ms at the earliest.
    press([UP, UP, UP, UP], 33);
    expect(seen).toMatchObject({ rows: 0, keys: [UP, UP, UP, UP, UP] });
  });

  it("keeps the order when another key comes right behind", () => {
    const { seen, press } = chat();
    press([UP, "x"]);
    press([DOWN, UP]);
    vi.advanceTimersByTime(25);
    expect(seen).toMatchObject({ rows: 0, keys: [UP, "x", DOWN, UP] });
  });

  it("takes nothing where a question or a list has the keys", () => {
    const { seen, press } = chat();
    seen.isHere = false;
    press([DOWN, DOWN, DOWN]);
    expect(seen).toMatchObject({ rows: 0, keys: [DOWN, DOWN, DOWN] });
  });

  it("gives nothing on after the end", () => {
    const { seen, wheel, press } = chat();
    press([UP]);
    wheel.forget();
    vi.advanceTimersByTime(1_000);
    expect(seen.keys).toEqual([]);
  });
});
