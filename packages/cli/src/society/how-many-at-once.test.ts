import { expect, it } from "vitest";
import { atOnceSet, howManyAtOnce, MOST_AT_ONCE, usuallyAtOnce } from "./how-many-at-once.js";

const SET = "OMEGA_SOCIETY_FAN_OUT_CONCURRENCY";

it("gives every named part its place, 16 of many, and up to 1,000 when more are asked for", () => {
  expect(howManyAtOnce({ parts: 5 }, {})).toEqual({ atOnce: 5, why: "all" });
  expect(howManyAtOnce({ parts: 200 }, {})).toEqual({ atOnce: 16, why: "usual" });
  expect(howManyAtOnce({ parts: 25, asked: 25 }, {})).toEqual({ atOnce: 25, why: "all" });
  expect(howManyAtOnce({ parts: 500, asked: 200 }, {})).toEqual({ atOnce: 200, why: "asked" });
  expect(howManyAtOnce({ parts: 500, asked: 24 }, {})).toEqual({ atOnce: 24, why: "asked" });
  expect(howManyAtOnce({ parts: 50, asked: 3 }, {})).toEqual({ atOnce: 3, why: "asked" });
  expect(MOST_AT_ONCE).toBe(1_000);
  expect(howManyAtOnce({ parts: 9_000, asked: 9_000 }, {})).toEqual({
    atOnce: MOST_AT_ONCE,
    why: "most",
  });
  expect(howManyAtOnce({}, {})).toEqual({ atOnce: 16, why: "usual" });
  for (const no of [Number.NaN, Number.POSITIVE_INFINITY, undefined])
    expect(howManyAtOnce({ parts: 200, asked: no }, {}).atOnce).toBe(16);
});

it("keeps few at work under a limit of money, whatever is asked for", () => {
  expect(howManyAtOnce({ parts: 200, hasMoneyLimit: true }, {})).toEqual({
    atOnce: 4,
    why: "money",
  });
  expect(howManyAtOnce({ parts: 200, asked: 200, hasMoneyLimit: true }, {}).atOnce).toBe(4);
  expect(howManyAtOnce({ parts: 200, asked: 2, hasMoneyLimit: true }, {}).atOnce).toBe(2);
});

it("asks a model on this computer for a few answers at a time, and for more when the person wants it", () => {
  expect(howManyAtOnce({ parts: 200, isOnThisComputer: true }, {})).toEqual({
    atOnce: 4,
    why: "computer",
  });
  expect(howManyAtOnce({ parts: 200, asked: 20, isOnThisComputer: true }, {}).atOnce).toBe(20);
});

it("holds to a width that was set before the chat, and refuses one that is none", () => {
  expect(howManyAtOnce({ parts: 200, asked: 200 }, { [SET]: "2" })).toEqual({
    atOnce: 2,
    why: "set",
  });
  expect(howManyAtOnce({ parts: 200, hasMoneyLimit: true }, { [SET]: "24" }).atOnce).toBe(24);
  for (const no of ["0", "-1", "1.5", "wide"])
    expect(() => atOnceSet({ [SET]: no }), no).toThrow(/must be an integer between 1 and 1000/u);
  expect(atOnceSet({ [SET]: " " })).toBeUndefined();
  expect(() => atOnceSet({ [SET]: "5000" })).toThrow(/must be an integer between 1 and 32/u);
  expect(usuallyAtOnce({ [SET]: "wide" })).toEqual({ atOnce: 16, why: "usual" });
});
