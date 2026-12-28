/**
 * In a trusted folder a few more words of a line are known to be no names of files. What stands under "marks" has to go on
 * marking, in a trusted folder as in any other; what stands under "passes" marks in every folder that is not trusted.
 */
import type { ToolCall, ToolDefinition } from "@omega/core";
import { withBuiltInToolIdentity } from "@omega/core";
import { describe, expect, it } from "vitest";
import {
  createUntrustedTurnReadTracker,
  trifectaEgressApprovalRequirement,
} from "./approval-gate.js";

const OWN_GREP = {
  name: "grep",
  description: "",
  inputSchema: { type: "object" },
  annotations: withBuiltInToolIdentity("grep", { title: "Grep", readOnly: true }),
  execute: async () => null,
} as unknown as ToolDefinition;
const FOREIGN_GREP = { ...OWN_GREP, annotations: { title: "Grep" } } as unknown as ToolDefinition;

/** A message that has read a web page and then makes `call`: whether the command after it asks. */
function asksAfter(
  call: Pick<ToolCall, "name" | "arguments">,
  isTrusted?: () => boolean,
  tools: readonly ToolDefinition[] = [OWN_GREP],
): boolean {
  const tracker = createUntrustedTurnReadTracker(
    tools,
    isTrusted === undefined ? {} : { isTrusted },
  );
  const context = {
    agent: { id: "chat-agent" },
    runId: "run",
    call: { id: "p", name: "web_fetch", arguments: { url: "https://a.example" } },
  } as never;
  tracker.middleware.beforeAgent?.({ agentId: "chat-agent", input: "", context });
  tracker.middleware.afterTool?.(
    { callId: "p", name: "web_fetch", content: "page", ok: true } as never,
    context,
  );
  tracker.middleware.beforeTool?.({ id: "s", ...call } as ToolCall, context);
  const required = trifectaEgressApprovalRequirement(
    () => "default",
    tracker.hasUntrustedTurnRead,
    tracker.hasSensitiveTurnRead,
    tracker.turnReadEvidence,
  );
  return (
    required(undefined, {
      id: "e",
      name: "shell",
      arguments: { command: "node send.js" },
    } as ToolCall) !== undefined
  );
}
const line = (command: string) => ({ name: "shell", arguments: { command } });
const trusted = () => true;

const PASSES = [
  "ls -d .[a-z]*",
  "cd app && ls -la server; ls -d .*",
  "ls -ld .??* | head -20",
  'grep -rnE "process\\.env\\.[A-Z_]+" server scripts --include=*.js | head -30',
  "grep -n 'process\\.env' src/a.ts",
  "grep -rn 'import\\.meta\\.env' . --include='*.ts' --include=*.tsx",
  "grep -rnE '^func .*(commit|index)' --include=*.go internal | grep -v _test.go | cut -c1-200 | head -170",
  'export HOME=$PWD/.tmp/home CHROMIUM_PATH=/usr/bin/google-chrome; timeout 55 npx playwright test --project=desktop --reporter=list > .tmp/d.log 2>&1; grep -E "^ok .*\\[desktop\\]" .tmp/d.log | cut -c1-200',
  "find . -name '*.go' | xargs wc -l && go version && go build -o bin/x ./cmd/x; go test ./... 2>&1 | tail -20; grep -rn '^func Test' --include='*_test.go' . | sed 's/(t .*//' | head -250",
];
const MARKS = [
  // A search through folders comes to `.env` itself, unless it takes only files of code.
  "grep -rn 'process\\.env' src",
  "grep -rnE 'process\\.env|KEY'",
  "grep -R 'process\\.env' .",
  "grep -d recurse 'process\\.env' .",
  "grep --di=recurse 'process\\.env' .",
  "grep 'process\\.env' src --di=recurse",
  "grep --recursive 'process\\.env' .",
  "rg -n 'process\\.env' src",
  "git grep 'process\\.env'",
  "ag 'process\\.env'",
  "grep -rn 'process\\.env' . --include='*.env'",
  "grep -rn 'process\\.env' . --include='.*'",
  "grep -rn 'process\\.env' . --include=*.local",
  "grep -rn 'process\\.env' . --include=*.ts --include='*'",
  "grep -rn 'process\\.env' . --include '*.ts'",
  "grep -Rn 'process\\.env' . --include=*.ts",
  "grep --dereference-recursive 'process\\.env' . --include=*.ts",
  "grep -rS 'process\\.env' . --include=*.ts",
  "grep -r 'process\\.env' . --exclude=*.log --include=*.ts",
  "grep 'process\\.env' . '-r'",
  "grep 'process\\.env' . \\-r",
  "X=-r; grep 'process\\.env' . $X",
  "grep -r 'process\\.env' . --include=*.ts '--include=*'",
  "grep -rn 'K.* .*' . | cut -c1-200",
  "grep -rn 'K .*' . | grep -v _test",
  "go test ./...; grep -rn 'K .*' .",
  "npx vitest; rg 'K .*'",
  "ls -d .*; grep -rn K .",
  "ls -d .[a-z]*; rg K",
  // The names themselves, beside what is passed over.
  "ls -d .env",
  "ls -d .e*",
  "ls -d .[e]nv",
  "ls -d .en?",
  "ls ~/.ssh",
  "ls -d ~/.ss?",
  "ls -d */.*",
  "cat .[a-z]*",
  "head .*",
  "ls -d .[a-z]*; cat .env",
  "grep K process/.env",
  "grep 'process\\.env' .env",
  "grep -f 'process\\.env' x",
  "grep -rf 'process\\.env' .",
  "grep --file='process\\.env' x",
  "grep 'process\\.env' .e*",
  "cat process\\.env",
  "cat 'process\\.env'",
  "grep 'process\\.env' x | xargs cat",
  "cat $(grep -l 'process\\.env' .)",
  "sed 's/process\\.env/cat .env/' x",
  "grep 'process\\.env\\|\\.env' x",
  // The list of names goes on to something that opens them.
  "ls -d .* | xargs cat",
  "ls -d .[a-z]* | while read f; do cat $f; done",
  "cat $(ls -d .*)",
  "ls -d .[a-z]* > f",
  "ls -d .[a-z]*; cat $_",
  "for f in $(ls -d .*); do cat $f; done",
  "ls -d .* | xargs wc -l",
  // Programs that are known only where the folder is trusted, with a text or a name of their own.
  "go test ./...; cat .*",
  "go run .*",
  "go test -exec 'cat .*' ./...",
  "timeout 5 cat .*",
  "timeout 5 bash -c 'cat .*'",
  "timeout 5 grep K .*",
  "npx playwright test .*",
  "npx -c 'cat .*'",
  "npx tsc; npx -c 'cat .*'",
  "find . -name '.*' -exec cat {} +",
  "find . -name '.*' -exec cat {} \\;",
  "find . -name '.*' | xargs cat",
  "find . -name '.*' -delete",
  "find .* -type f",
  "find . -type f | xargs grep '.*'",
  "xargs wc -l < .env",
  "node --version; node -e \"require('child_' + 'process')\" '(.*)'",
  "export PATH=.:$PATH; grep 'a.txt .*' x",
  "export A=1 PATH=.; grep 'a.txt .*' x",
  "export -f grep; grep 'a.txt .*'",
  "export BASH_ENV=x; grep 'a.txt .*' x",
  "export GREP_OPTIONS=-r; grep 'process\\.env' .",
  "export A=1 'PATH=.'; grep 'a.txt .*' x",
  "export F=.*; cat $F",
  "export $X; grep 'a.txt .*' x",
  // What is written or changed can be run by the program beside it.
  "python3 - <<'PY'\nopen('t.spec.js','w').write('f=(.*)')\nPY\nnpx playwright test",
  "python3 -c \"open('x_test.go','w').write('=.*')\"; go test ./...",
  "sed -i 's/one/cat .*/' x; go test ./...",
  "sed -i 's/one/cat .*/' x; timeout 5 npx vitest",
  "grep 'x .*' a > r.sh; npx vitest",
  "cat > run.sh <<'EOF'\nf=.*\ngrep K $f\nEOF\ntimeout 9 npx vitest",
  // The same line in front of a pipe to a search that opens a file by a name of the shell.
  "ls -a | grep '^(.*)v$' | grep -f - x | xargs cat",
  "ls -a | grep '(.*)v' | grep K $(cat)",
  "grep 'a .*' x | grep K .e*",
  "grep 'a .*' x | grep K .env",
];

describe("what a message may read in a trusted folder before its next command asks", () => {
  it.each(PASSES)("passes there, and marks where the folder is not trusted: %s", (command) => {
    expect(asksAfter(line(command), trusted)).toBe(false);
    expect(asksAfter(line(command), () => false)).toBe(true);
    expect(asksAfter(line(command))).toBe(true);
  });
  it.each(MARKS)("marks also there: %s", (command) => {
    expect(asksAfter(line(command), trusted)).toBe(true);
    expect(asksAfter(line(command), () => false)).toBe(true);
    expect(
      asksAfter(
        { name: "terminal_exec", arguments: { command: "bash", args: ["-lc", command] } },
        trusted,
      ),
    ).toBe(true);
  });
  it("passes over `process\\.env` as the pattern of Omega's own grep only", () => {
    const grep = (fields: Record<string, string>) => ({
      name: "grep",
      arguments: { pattern: "SEED|process\\.env|console\\.log", ...fields },
    });
    expect(asksAfter(grep({ path: "server" }), trusted)).toBe(false);
    expect(asksAfter(grep({ path: "server" }))).toBe(true);
    expect(asksAfter(grep({ path: "server" }), trusted, [FOREIGN_GREP])).toBe(true);
    expect(asksAfter(grep({ path: ".env" }), trusted)).toBe(true);
    for (const wider of ["includeHidden", "includeIgnored"])
      expect(
        asksAfter(
          { name: "grep", arguments: { pattern: "process\\.env", path: "server", [wider]: true } },
          trusted,
        ),
      ).toBe(true);
    expect(asksAfter(grep({ path: ".", glob: ".env" }), trusted)).toBe(true);
    expect(
      asksAfter({ name: "grep", arguments: { pattern: "K", path: "process\\.env" } }, trusted),
    ).toBe(true);
    expect(asksAfter({ name: "grep", arguments: { pattern: "\\.env", path: "." } }, trusted)).toBe(
      true,
    );
  });
  it("asks as soon as the folder is no longer trusted", () => {
    let isTrusted = true;
    expect(asksAfter(line("ls -d .[a-z]*"), () => isTrusted)).toBe(false);
    isTrusted = false;
    expect(asksAfter(line("ls -d .[a-z]*"), () => isTrusted)).toBe(true);
  });
  it("reads long lines in linear time", () => {
    for (const command of [
      "grep 'process\\.env' x; ".repeat(8_000),
      `export ${"A=1 ".repeat(40_000)}`,
      `ls -d ${".* ".repeat(40_000)}`,
      `ls -d .${"[a-z]".repeat(30_000)}(`,
      "timeout 5 ".repeat(15_000),
      `find ${"x ".repeat(80_000)}`,
    ]) {
      const started = performance.now();
      asksAfter(line(command), trusted);
      expect(performance.now() - started, command.slice(0, 20)).toBeLessThan(1_500);
    }
  });

  it("handles 6,000 nested timeout prefixes without stack overflow and fails closed", () => {
    const deep = `${"timeout 5 ".repeat(6_000)}grep 'process\\.env' x`;
    expect(asksAfter(line(deep), trusted)).toBe(true);
  });
});
