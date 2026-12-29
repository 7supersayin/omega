/** Lines with a list in brackets, or with what looks like one: which commands of them a rule sees, and that ordinary ones run without a question. */
import { describe, expect, it } from "vitest";
import { createOmegaWorkerCommandApproval } from "./worker-command-approval.js";

it.each([
  "a=(b c)\necho a",
  'a=(\n  b # don\'t; do (this)\n  "c d"\n)\necho a',
  'a=("x\ny" z)\necho a',
  "a=($(ls; echo b) `ls | wc`)\necho a",
  "a=(<(ls) <(ls b))\necho a",
  "declare -A m=([k]=v [\"a;b\"]='c|d')\necho a",
  "a=(b\\;c d\\ e)\necho a",
  'a=(${x:-"b;c"} "${y[@]}")\necho "a\nb"',
  "a=(b)\ncat <<E\nit's\nE\necho a",
  "grep -E 'x=(a|b' f\necho \"a\nb\"",
  '$x=(Get-Item a; b "c\nd")\nls',
  "x=$(((1 + 2) << 3))\necho $x",
  'if [[ $line =~ key=(a|b) ]]; then\n  echo "${BASH_REMATCH[1]}"\nfi',
  "[[ ( $x =~ k=(a|b) ) && -n $y ]]\nls",
  "shopt -s extglob\na=(!(x|y) *.@(js|ts))\nls",
  "f=(src/!(test)/*.ts) # not the tests; no 'x'\nls",
  "files=(*.txt(N)); for f in $files; do echo $f; done\nls",
  "a=(**/*(.om[1,3])) > out.txt\nprint $a",
])("%j", (command) => {
  for (const policy of [undefined, { deny: ["zprogram"] }]) {
    expect(
      createOmegaWorkerCommandApproval({ command, ...(policy === undefined ? {} : { policy }) })
        .decision,
    ).toBe("allowed");
  }
});

const judge = (command: string, policy: Parameters<typeof createOmegaWorkerCommandApproval>[0]["policy"]) =>
  createOmegaWorkerCommandApproval({ command, ...(policy === undefined ? {} : { policy }) });

describe("what stands right behind a list belongs to the assignment, as in Bash", () => {
  it.each([
    "a=(b)c zprogram x",
    "a=(b)'c' zprogram x",
    'a=(b)"c d" zprogram x',
    "a=(b)$c zprogram x",
    "a=()'' zprogram x",
    "a[0]=(b)\\\nc zprogram x",
    "a=(b)x=1 zprogram x",
    "a=(b)#c zprogram x",
    "a=(b)# zprogram x",
    "a=(b)#c\nzprogram x",
    "a=(b) [[ ; zprogram x",
    "a=([[); zprogram x",
    "[[ a =~ (b)#c ]]; zprogram x",
  ])("a rule sees the command behind it: %j", (command) => {
    expect(judge(command, { deny: ["zprogram"] }).decision).toBe("denied");
    expect(judge(command, { requireApprovalFor: ["zprogram"] }).decision).toBe("requires_approval");
  });

  it.each([
    "a=(b) # a remark\nls",
    "a=(\n  b # one\n  c # two\n)\nls",
    "a=(b)\n# zprogram x\nls",
    "[[ $x == a ]] # zprogram\nls",
    "[[ $x =~ ^#[0-9a-f]+$ ]] && ls",
  ])("a comment with a blank before it is one: %j", (command) => {
    expect(judge(command, { deny: ["zprogram"] }).decision).toBe("allowed");
  });
});

describe("in a line that is not read to its end", () => {
  const deep = (command: string): string => `${"echo $(".repeat(14)}${command}${")".repeat(14)}`;
  const open = (command: string): string => `echo \${x:-'a\n${command}\n}`;

  it.each([
    "zprogram x",
    "FOO=1 zprogram x",
    ">f zprogram x",
    "2>&1 zprogram x",
    "env A=1 nice zprogram x",
    "time -p zprogram x",
    "zprog\\\nram x",
  ])("a rule sees the command behind a setting, a redirect or a program: %j", (command) => {
    for (const line of [deep(command), open(command)]) {
      expect(judge(line, { deny: ["zprogram"] }), line).toMatchObject({
        decision: "denied",
        matchedRule: { rule: "zprogram" },
      });
      expect(judge(line, { requireApprovalFor: ["zprogram"] }), line).toMatchObject({
        decision: "requires_approval",
        matchedRule: { rule: "zprogram" },
      });
    }
  });

  it("one that names no such command is asked about, as before", () => {
    for (const line of [deep("ls x"), open("ls x")])
      expect(judge(line, { deny: ["zprogram"] }).decision, line).toBe("requires_approval");
  });
});
