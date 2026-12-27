import { describe, expect, it } from "vitest";
import { classifyHardenedCommandRisk } from "./sandbox-command-risk.js";
import { startsOfCommands } from "./worker-command-segments.js";

const level = (command: string): string => classifyHardenedCommandRisk({ command }).level;

describe("the risk of a line with an open bracket", () => {
  it.each(["echo $((1", "echo $(a", "echo `a", "x=(a", "echo <(a"])("%s", (open) => {
    for (const command of ["ssh host ls", "npx tool", "git push"])
      for (const between of ["; ", "\n", " & "])
        expect(level(`${open}${between}${command}`)).toBe("high");
  });
});

describe("the places where a command may start", () => {
  it("are behind each sign that ends one, and behind a word that opens a list", () => {
    expect(startsOfCommands("a; b | c && (d)\ne")).toEqual(["a", "b", "c", "d", "e"]);
    expect(startsOfCommands("if a; then b; else c; fi; ! d; while e; do f; done")).toEqual([
      "a",
      "b",
      "c",
      "fi",
      "d",
      "e",
      "f",
      "done",
    ]);
  });
});
