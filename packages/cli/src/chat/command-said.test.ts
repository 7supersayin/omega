import { describe, expect, it } from "vitest";
import { endOfLine } from "../exit-code-of-line.js";
import { saidBy } from "./command-said.js";

/** A program that prints this on stdout, and a search behind it that finds nothing. */
const ends = (program: string, printed: string): string =>
  endOfLine(`${program}; grep -rn TODO src`, 1, saidBy(printed, ""));

describe("a program that tells how it went only on stdout", () => {
  it.each([
    ["bundle exec rspec", "F\n\nFailures:\n\n  1) Shop adds\n\n1 example, 1 failure\n"],
    ["bundle exec rspec", "1 example, 1 failure, 0 errors occurred outside of examples\n"],
    ["phpunit", "FAILURES!\nTests: 1, Assertions: 1, Failures: 1.\n"],
    ["shellcheck a.sh", "In a.sh line 3:\nrm $x\n   ^-- SC2086 (info): Double quote it.\n"],
    ["npm audit", "Severity: high\n\n3 vulnerabilities (1 moderate, 2 high)\n"],
    ["npm audit", "10 vulnerabilities (10 low)\n"],
    ["npm audit", "found 0 vulnerabilities\n"],
    [
      "phpunit",
      "OK, but incomplete, skipped, or risky tests!\nTests: 3, Assertions: 3, Risky: 1.\n",
    ],
    ["npm outdated", "Package  Current  Wanted\nlodash   4.17.1   4.17.21\n"],
    ["terraform fmt -check", "main.tf\n"],
    ["git commit -m x", "nothing to commit, working tree clean\n"],
    ["node check.js", "0 errors\n2 links are broken\n"],
    [
      "npx vitest run --coverage",
      " Test Files  1 passed (1)\n      Tests  3 passed (3)\nCoverage for lines (50%) does not meet the threshold (80%)\n",
    ],
  ])("does not count as done: %s", (program, printed) => {
    expect(["unclear", "failed"]).toContain(ends(program, printed));
  });

  it("does not count as done when nothing was printed either", () => {
    expect(ends("./deploy.sh", "")).toBe("unclear");
  });
});
