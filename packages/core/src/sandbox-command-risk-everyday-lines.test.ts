/** Everyday lines that set up a shell or read a value: their risk stays low, on the line and in a script. */
import { describe, expect, it } from "vitest";
import { classifyHardenedCommandRisk } from "./sandbox-command-risk.js";

describe("an everyday line", () => {
  it.each([
    'eval "$(ssh-agent -s)"',
    'eval "$(direnv hook bash)"',
    'eval "$(node build/env.js)"',
    'eval "$cmd"',
    'eval "$name=1"',
    'eval "echo \\$$name"',
    'eval set -- "$options"',
    "eval 'cd src && ls'",
    "bash -c 'IFS= read -r name'",
    "bash -c 'eval \"IFS= read -r name\"'",
    "bash -c 'eval \"IFS=, read -r name rest\" || return 1'",
    "bash -c 'eval \"top=$(git rev-parse --show-toplevel)\"'",
  ])("has a low risk: %s", (command) => {
    expect(classifyHardenedCommandRisk({ command }).level).toBe("low");
  });
});
