/**
 * How many members of a step's team ask a model at once: 16, or the number that was asked for, and never more than a width
 * that was set (`OMEGA_SOCIETY_FAN_OUT_CONCURRENCY`), on every route that takes one (run, drive, advance and elastic all
 * read it through `modelElasticConcurrency`).
 */
import { describe, expect, it } from "vitest";
import { modelElasticConcurrency } from "./task-tree-elastic/input.js";

describe("a model's elastic width", () => {
  it("a model asking for 10000 at once gets the width that was set, else the most that work at once", () => {
    expect(modelElasticConcurrency(10_000, {})).toBe(1_000);
    expect(modelElasticConcurrency(24, {})).toBe(24);
    expect(modelElasticConcurrency(10_000, { OMEGA_SOCIETY_FAN_OUT_CONCURRENCY: "16" })).toBe(16);
    expect(modelElasticConcurrency(10_000, { OMEGA_SOCIETY_FAN_OUT_CONCURRENCY: "2" })).toBe(2);
    expect(modelElasticConcurrency(Number.POSITIVE_INFINITY, {})).toBe(16); // not a number it can ask for: the default
  });

  it("keeps a smaller request, and has the same default as every other team", () => {
    expect(modelElasticConcurrency(undefined, {})).toBe(16);
    expect(modelElasticConcurrency(5, {})).toBe(5);
    expect(modelElasticConcurrency(0, {})).toBe(1);
    expect(modelElasticConcurrency(undefined, { OMEGA_SOCIETY_FAN_OUT_CONCURRENCY: "2" })).toBe(2);
  });

  it("is the width of every other team: what was set and at most 1,000, few under a limit of money and on this computer", () => {
    for (const [set, most] of [["33", 33], ["200", 200], ["5000", 1_000]] as const)
      for (const asked of [undefined, 10_000])
        expect(modelElasticConcurrency(asked, { OMEGA_SOCIETY_FAN_OUT_CONCURRENCY: set })).toBe(most);
    expect(modelElasticConcurrency(undefined, {}, { hasMoneyLimit: true })).toBe(4);
    expect(modelElasticConcurrency(undefined, {}, { isOnThisComputer: true })).toBe(4);
    expect(modelElasticConcurrency(20, {}, { isOnThisComputer: true })).toBe(20);
    // A width that was set holds, for a named team and for the team of a step.
    expect(
      modelElasticConcurrency(
        undefined,
        { OMEGA_SOCIETY_FAN_OUT_CONCURRENCY: "8" },
        { hasMoneyLimit: true },
      ),
    ).toBe(8);
  });

  it("ignores a value that is no whole number: the variable never makes a call throw", () => {
    for (const bad of ["lots", "0", "-2", "1.5", "4x"])
      expect(modelElasticConcurrency(4, { OMEGA_SOCIETY_FAN_OUT_CONCURRENCY: bad })).toBe(4);
    expect(modelElasticConcurrency(10_000, { OMEGA_SOCIETY_FAN_OUT_CONCURRENCY: "lots" })).toBe(1_000);
  });
});
