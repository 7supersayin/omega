import { describe, expect, it } from "vitest";
import { NOT_STARTED } from "./run-tested.js";

describe("not-started output detection", () => {
  it("scans long runs of empty lines in linear time", () => {
    const output = `${"\n".repeat(100_000)}npm error command failed`;
    const started = performance.now();
    expect(NOT_STARTED.test(output)).toBe(true);
    expect(performance.now() - started).toBeLessThan(100);
  });

  it("allows indentation on the error line without treating earlier blank lines as indentation", () => {
    expect(NOT_STARTED.test(`${"\n".repeat(2_000)}  ERR_PNPM_NO_SCRIPT`)).toBe(true);
    expect(NOT_STARTED.test(`${"\n".repeat(2_000)}\tnpm ERR! missing script`)).toBe(true);
  });
});
