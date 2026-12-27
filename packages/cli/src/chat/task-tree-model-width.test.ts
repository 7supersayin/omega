/**
 * How many members of a step's team ask a model at once: 32, or the number that was asked for, and never more than a width
 * that was set (`OMEGA_SOCIETY_FAN_OUT_CONCURRENCY`), on every route that takes one (run, drive, advance and elastic all
 * read it through `modelElasticConcurrency`).
 */
import { describe, expect, it } from "vitest";
import { modelElasticConcurrency } from "./task-tree-elastic/input.js";

describe("a model's elastic width", () => {
  it("a model asking for 10000 at once gets the width that was set, else as many as one process carries", () => {
    expect(modelElasticConcurrency(10_000, {})).toBe(1_000);
    expect(modelElasticConcurrency(200, {})).toBe(200);
    expect(modelElasticConcurrency(10_000, { OMEGA_SOCIETY_FAN_OUT_CONCURRENCY: "16" })).toBe(16);
    expect(modelElasticConcurrency(10_000, { OMEGA_SOCIETY_FAN_OUT_CONCURRENCY: "2" })).toBe(2);
    expect(modelElasticConcurrency(Number.POSITIVE_INFINITY, {})).toBe(32); // not a number it can ask for: the default
  });

  it("keeps a smaller request, and has the same default as every other team", () => {
    expect(modelElasticConcurrency(undefined, {})).toBe(32);
    expect(modelElasticConcurrency(5, {})).toBe(5);
    expect(modelElasticConcurrency(0, {})).toBe(1);
    expect(modelElasticConcurrency(undefined, { OMEGA_SOCIETY_FAN_OUT_CONCURRENCY: "2" })).toBe(2);
  });

  it("takes any whole host width, 33 included, and ignores a value that is not one: the variable never makes a call throw", () => {
    expect(modelElasticConcurrency(10_000, { OMEGA_SOCIETY_FAN_OUT_CONCURRENCY: "33" })).toBe(33);
    for (const bad of ["lots", "0", "-2", "1.5", "4x"])
      expect(modelElasticConcurrency(4, { OMEGA_SOCIETY_FAN_OUT_CONCURRENCY: bad })).toBe(4);
    expect(modelElasticConcurrency(10_000, { OMEGA_SOCIETY_FAN_OUT_CONCURRENCY: "lots" })).toBe(1_000);
  });
});
