/** The words that Bash makes of everyday commands. */
import { describe, expect, it } from "vitest";
import {
  classifyHardenedCommandRisk,
  gradeSandboxCommandApproval,
} from "./sandbox-command-risk.js";
import { classifyOmegaCommandRisk } from "./worker-command-approval.js";
import {
  commandsWrittenOut,
  ShellReadBudget,
  withinShellReadBudget,
} from "./worker-command-segments.js";

const files = (count: number) => Array.from({ length: count }, (_, index) => `file${index}`);

describe("the words of a command", () => {
  it.each([
    ["mv report.{txt,md}", "mv report.txt report.md"],
    ["mkdir -p src/{a,b}/{x,y}", "mkdir -p src/a/x src/a/y src/b/x src/b/y"],
    ["cp notes{,.bak}", "cp notes notes.bak"],
    ["touch {a,{b,c}d}e", "touch ae bde cde"],
    ["touch page{1..3}", "touch page1 page2 page3"],
    ["touch page{08..10}", "touch page08 page09 page10"],
    ["touch part-{e..a..2}", "touch part-e part-c part-a"],
    ["touch {-1..1}", "touch -1 0 1"],
    ["touch {a,}", "touch a"],
    ["touch {'a b',c}", "touch a b c"],
    ["touch {$HOME,b}", "touch $HOME b"],
    ["mkdir x{a,b} y{1..60}{1..60}{1..60}", "mkdir xa xb y{1..60}{1..60}{1..60}"],
    ["ls && mkdir {a,b}", "mkdir a b"],
  ])("%s is %s", (line, made) => {
    expect(commandsWrittenOut(line)).toEqual([made]);
  });

  it.each([
    "echo {}",
    "echo {a}",
    "echo {a",
    "echo a}",
    "echo '{a,b}'",
    'echo "{a,b}"',
    "echo \\{a,b}",
    "find . -name x -exec ls {} +",
    "git log HEAD@{1}",
    "echo ${name}",
    "touch page{1..500}",
    "touch {1..60}{1..60}{1..60}",
  ])("%s keeps its own", (line) => {
    expect(commandsWrittenOut(line)).toEqual([]);
  });

  it("are not written out where that makes too many", () => {
    expect(commandsWrittenOut(`touch ${"{a,b}".repeat(40)}`)).toBeUndefined();
    expect(commandsWrittenOut(`touch ${"{a,".repeat(50)}b${"}".repeat(50)}`)).toBeUndefined();
    expect(commandsWrittenOut(`echo ${"{a,b}".repeat(40)}`)).toEqual([]);
    const { reasons } = gradeSandboxCommandApproval({ command: `touch ${"{a,b}".repeat(40)}` });
    expect(reasons[0]).toContain("put that text in quotes, or into a file");
  });

  it.each([
    "mkdir -p src/{a,b}",
    "mv report.{txt,md} docs",
    "cp notes{,.bak}",
    "touch page{1..3}",
    "find . -name x -exec ls {} +",
    "echo {a,b}",
  ])("keeps the risk that it has: %s", (command) => {
    expect(classifyOmegaCommandRisk(command).level).toBe("low");
    expect(classifyHardenedCommandRisk({ command }).level).toBe("low");
  });
});

describe("data in quotes", () => {
  const rows = (count: number) =>
    JSON.stringify(
      Array.from({ length: count }, (_, id) => ({ id, name: `item ${id}`, tags: ["a", "b"] })),
    );

  it.each(["curl -s -d", "tool", "test -n", "printf '%s'"])("stays one word: %s", (program) => {
    const riskOf = (data: string) =>
      gradeSandboxCommandApproval({ command: `${program} '${data}' x` }).riskFactors;
    for (const count of [2, 20, 200]) expect(riskOf(rows(count))).toEqual(riskOf("[]"));
  });
});

describe("a long list of files in a folder", () => {
  const line = (count: number) => `cp /srv/data/project/{${files(count).join(",")}} /backup`;

  it("is read to its end", () => {
    for (const count of [100, 1_000, 3_000]) {
      const approval = gradeSandboxCommandApproval({
        command: `bash -c '${line(count)}'`,
        policy: { allow: ["*"], deny: ["mkfs*"] },
      });
      expect([count, approval.decision, approval.riskFactors]).toEqual([count, "allowed", []]);
    }
  });

  it("costs as much for each file, however many there are", () => {
    const spent = (count: number) => {
      const budget = new ShellReadBudget(1_000_000);
      withinShellReadBudget(budget, () => classifyHardenedCommandRisk({ command: line(count) }));
      return budget.spent / count;
    };
    expect(spent(2_000)).toBeLessThan(spent(500) * 1.2);
  });
});
