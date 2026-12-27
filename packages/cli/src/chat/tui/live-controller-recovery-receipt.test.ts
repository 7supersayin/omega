import { describe, expect, it } from "vitest";
import { summarizeToolTraceResults } from "./live-controller.js";

/** A shell result as the chat's shell tool returns it: the tool worked, so `ok` is true, whatever the command's exit code. */
const shell = (id: string, exitCode: number) => ({
  id,
  name: "shell",
  ok: true,
  content: {
    exitCode,
    timedOut: false,
    stdout: '\n> test\n> node -e "process.exit(1)"\n\n',
    stderr: "",
    evidence: { commandLine: ["bash", "-lc", "npm test"] },
  },
});

describe("the receipt of finished tools that a follow-up request carries", () => {
  it("calls a command that exited with an error failed, and one that exited with 0 ok", () => {
    const receipt = summarizeToolTraceResults([shell("call-1", 1), shell("call-2", 0)]);
    expect(receipt).toContain("1. shell#call-1 failed: ");
    expect(receipt).toContain("2. shell#call-2 ok: ");
  });

  it("does so for the calls it only lists by name, too", () => {
    const later = Array.from({ length: 40 }, (_, index) => shell(`later-${index}`, 0));
    expect(summarizeToolTraceResults([shell("first", 1), ...later])).toContain(
      "1:shell#first:failed",
    );
  });
});
