/**
 * In a trusted folder a few more words of a line are known to be no names of files. What stands under "marks" has to go on
 * marking, in a trusted folder as in any other; what stands under "passes" marks in every folder that is not trusted.
 */
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { JsonObject, ToolApprovalRequest, ToolCall, ToolDefinition } from "@omega/core";
import { EchoModelProvider, withBuiltInToolIdentity } from "@omega/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chatTools } from "./agent-runtime.js";
import {
  createUntrustedTurnReadTracker,
  makeChatApproveTool,
  trifectaEgressApprovalRequirement,
  trifectaEgressGate,
} from "./approval-gate.js";
import { withChangedRun } from "./changed-run.js";
import { ReadRootSandbox } from "./read-root-sandbox.js";
import { SessionToolApprovals } from "./session-tool-approvals.js";
import type { ChatConfirmRequest } from "./types.js";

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

/**
 * The same through the gate, with a real run: a search through folders counts as one that may have read a secret until it runs with
 * Omega's own exclusions in it. The file it would have read stands in `config/.env.production`.
 */
describe("an ordinary search through folders, through the gate and its run", () => {
  let root: string;
  let sandbox: ReadRootSandbox;
  const SECRET_ROW = "K of the shop: nobody may read this row";
  const tools = chatTools(new EchoModelProvider());
  beforeEach(() => {
    root = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-held-search-")));
    for (const folder of ["src", "config"]) mkdirSync(path.join(root, folder));
    writeFileSync(path.join(root, "src", "a.ts"), "const K = process.env.K; // K of a.ts\n");
    writeFileSync(path.join(root, "config", ".env.production"), `${SECRET_ROW} process.env\n`);
    sandbox = new ReadRootSandbox({ primaryRoot: root, policyOptions: { confineShell: "off" } });
  });
  afterEach(async () => {
    await sandbox.dispose();
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  });

  interface Play {
    readonly isTrusted?: boolean;
    /** The page is read after the search and not before it. */
    readonly pageLast?: boolean;
    /** What core says of the call, where a card has to come. */
    readonly reason?: string;
    /** The arguments with which the call runs after the approval. */
    readonly runsWith?: JsonObject;
    readonly runs?: number;
  }
  /** One message: a page, the search, and then a command that was allowed before. */
  async function play(call: Pick<ToolCall, "name" | "arguments">, more: Play = {}) {
    const tool = tools.find(({ name }) => name === call.name)!;
    const isTrusted = () => more.isTrusted ?? true;
    const tracker = createUntrustedTurnReadTracker(tools, { isTrusted });
    const of = (id: string, name: string, args: JsonObject) =>
      ({ agent: { id: "chat-agent" }, runId: "run", call: { id, name, arguments: args } }) as never;
    const cards: ChatConfirmRequest[] = [];
    const typed = ["npm install"];
    const approve = trifectaEgressGate(() => "default", tracker).approveTool(
      makeChatApproveTool(
        {
          stdout: { write: () => true },
          sessionToolApprovals: new SessionToolApprovals(),
          confirm: async (card: ChatConfirmRequest) => {
            cards.push(card);
            return true;
          },
        } as never,
        true,
        sandbox,
        false,
        () => typed,
        undefined,
        true,
        () => "default",
        () => [],
        isTrusted,
      ),
    );
    const request = (id: string, name: string, args: JsonObject, reason = "asks") =>
      ({
        id,
        callId: id,
        toolName: name,
        arguments: structuredClone(args),
        reason,
        annotations: tools.find((one) => one.name === name)!.annotations,
      }) as unknown as ToolApprovalRequest;
    const readPage = () =>
      tracker.middleware.afterTool?.(
        { callId: "p", name: "web_fetch", content: "page", ok: true } as never,
        of("p", "web_fetch", { url: "https://a.example" }),
      );
    tracker.middleware.beforeAgent?.({
      agentId: "chat-agent",
      input: "",
      context: of("p", "web_fetch", {}),
    });
    if (more.pageLast !== true) readPage();
    const made = { id: "s", ...call } as ToolCall;
    const context = of("s", call.name, call.arguments);
    tracker.middleware.beforeTool?.(made, context);
    const decision = await approve(request("s", call.name, call.arguments, more.reason), context);
    let output = "";
    for (let at = 0; decision.approved && at < (more.runs ?? 1); at += 1) {
      const running = { ...made, arguments: more.runsWith ?? made.arguments };
      const result = await tracker.middleware.wrapToolCall?.(
        running,
        async () =>
          ({
            id: "s",
            name: call.name,
            ok: true,
            content: await tool.execute(running.arguments, { sandbox } as never),
          }) as never,
        context,
      );
      output += JSON.stringify(result?.content);
    }
    if (more.pageLast === true) readPage();
    const ownCards = cards.length;
    const next = { command: "npm", args: ["install", "left-pad"] };
    await approve(
      request("n", "terminal_exec", next),
      of("n", "terminal_exec", next),
    );
    return { asksNext: cards.length > ownCards, ownCards, output };
  }

  const ORDINARY: readonly Pick<ToolCall, "name" | "arguments">[] = [
    ...[
      "grep -rn 'process\\.env' src",
      "grep -rn 'process\\.env' .",
      "grep -rn --exclude-dir=node_modules 'process\\.env' .",
      "grep -rnE 'process\\.env|K of' . | head -20",
      "grep -rn 'K .*' . | grep -v _test | cut -c1-200",
      "cd src && grep -rn 'process\\.env' .",
      "ls src; grep -rln 'process\\.env' .",
    ].map(line),
    { name: "terminal_exec", arguments: { command: "grep", args: ["-rn", "process\\.env", "."] } },
    { name: "terminal_exec", arguments: { command: "grep -rn 'process\\.env' . | sort" } },
  ];
  it.each(ORDINARY)("does not make the next command ask: $arguments", async (call) => {
    // Without the gate's word it does.
    expect(asksAfter(call, trusted, tools)).toBe(true);
    for (const pageLast of [false, true]) {
      const { asksNext, ownCards, output } = await play(call, { pageLast });
      expect([asksNext, ownCards]).toEqual([false, 0]);
      expect(output).toContain("a.ts");
      expect(output).not.toContain(SECRET_ROW);
    }
    // In a folder without trust it counts as before.
    expect(asksAfter(call, () => false, tools)).toBe(true);
  });

  it("rg gets the same exclusions, and no settings file of its own", async () => {
    const started: string[] = [];
    vi.spyOn(sandbox, "run").mockImplementation(async (command) => {
      started.push((withChangedRun(sandbox, command).args ?? []).join(" "));
      return { exitCode: 0, stdout: "", stderr: "", timedOut: false } as never;
    });
    const { asksNext } = await play(line("rg -n 'process\\.env' src"));
    expect(asksNext).toBe(false);
    expect(started).toHaveLength(1);
    expect(started[0]).toMatch(/^-lc rg --no-config -n -g '!/u);
    expect(started[0]).toContain("-g '!.[eE][nN][vV]*'");
  });

  it.each([
    "grep -Rn 'process\\.env' .",
    "grep --dereference-recursive 'process\\.env' .",
    "grep -rS 'process\\.env' .",
    "grep -r 'process\\.env' . --exclude=*.log --include=*.ts",
    "grep -rn 'process\\.env' . --include='*.env'",
    "grep -rn 'process\\.env' . --include='.*'",
    "grep -rn 'process\\.env' . --include=*.ts --include='*'",
    "export GREP_OPTIONS=-R; grep -rn 'process\\.env' .",
    "GREP_OPTIONS=-R grep -rn 'process\\.env' .",
    "X=-R; grep -rn 'process\\.env' . $X",
    "grep 'process\\.env' . '-r'",
    "grep 'process\\.env' . \\-r",
    "grep -rn -f 'process\\.env' .",
    "grep -rn 'process\\.env' .e*",
    "grep -rn 'process\\.env' config/.env.production",
    "grep -rn '.*' .",
    "git grep 'process\\.env'",
    "grep -rn 'process\\.env' . > found.txt",
    "grep -rln 'process\\.env' . | xargs cat",
    "ls; grep -rn 'process\\.env' . && cat config/.env.production",
    "npm test; grep -rn 'process\\.env' .",
  ])("goes on counting: %s", async (command) => {
    expect(asksAfter(line(command), trusted, tools)).toBe(true);
    for (const pageLast of [false, true])
      expect((await play(line(command), { pageLast })).asksNext).toBe(true);
  });

  const SEARCH = line("grep -rn 'process\\.env' .");
  it("counts when the line runs as it was written, after a person's yes", async () => {
    const reason = "asks injection-content: this run read a tool result flagged for prompt injection (source file_read; classes none)";
    const { asksNext, ownCards, output } = await play(SEARCH, { reason });
    expect([asksNext, ownCards]).toEqual([true, 1]);
    expect(output).toContain(SECRET_ROW);
  });

  it("counts when this computer's grep cannot leave files out", async () => {
    const bin = path.join(root, "bin");
    mkdirSync(bin);
    writeFileSync(path.join(bin, "grep"), "#!/bin/sh\necho 'grep: unrecognized option' >&2\nexit 2\n");
    chmodSync(path.join(bin, "grep"), 0o755);
    vi.stubEnv("PATH", `${bin}:${process.env["PATH"]}`);
    expect((await play(SEARCH, { pageLast: true })).asksNext).toBe(true);
  });

  it("counts when another line runs than the one that was allowed, and when it runs a second time", async () => {
    const runsWith = { command: "grep -rn 'process\\.env' config" };
    expect((await play(SEARCH, { runsWith })).asksNext).toBe(true);
    expect((await play(SEARCH, { runs: 2 })).asksNext).toBe(true);
  });

  it("counts when what it found holds a secret", async () => {
    writeFileSync(path.join(root, "src", "b.ts"), `process.env.K = '${["AKIA", "IOSFODNN7EXAMPLA"].join("")}';\n`);
    expect((await play(SEARCH)).asksNext).toBe(true);
  });

  it("follows no link out of the folders it was given", async () => {
    const other = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-held-other-")));
    writeFileSync(path.join(other, "x.txt"), "process.env of another folder\n");
    symlinkSync(other, path.join(root, "src", "out"));
    try {
      expect((await play(SEARCH)).output).not.toContain("another folder");
      // Named itself, the link leads out: a person is asked, and it counts.
      expect((await play(line("grep -rn 'process\\.env' src/out"))).asksNext).toBe(true);
    } finally {
      rmSync(other, { recursive: true, force: true });
    }
  });
});
