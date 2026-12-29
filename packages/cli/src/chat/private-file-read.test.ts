import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { JsonObject, ToolApprovalRequest } from "@omega/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chatApprovalRequirement, makeChatApproveTool } from "./approval-gate.js";
import { asBuiltInCall } from "./built-in-request.test-helper.js";
import { folderForEdits } from "./looking-commands.js";
import type { ChatPermissionMode } from "./operator-state.js";
import {
  isAskedAbout,
  NAMES_PRIVATE_FILE,
  readsPrivateFile,
  privateFilesOfCall,
  privateFilesOfLine,
} from "./private-file-read.js";
import { ReadRootSandbox } from "./read-root-sandbox.js";
import type { ChatConfirmRequest } from "./types.js";

let root: string;
beforeAll(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-private-read-")));
  for (const file of [
    ...[
      "config/.env.production",
      "config/credentials.json",
      "config/app.json",
      ".env.local",
      ".env.example",
    ],
    ...[
      ".env.local.example",
      ".env.test",
      ".env",
      "id_rsa",
      "id_rsa.pub",
      "a.pem",
      "src/credentials.ts",
      "notes.txt",
      ".aws/credentials",
    ],
  ]) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), "KEY=1\n");
  }
  symlinkSync("config/.env.production", path.join(root, "settings"));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));
const folder = () => folderForEdits(root)!;

describe("the files that are asked about", () => {
  it.each([
    "config/.env.production",
    ".env.local",
    "pkg/.env",
    ".ENV.Prod",
    "credentials.json",
    "id_rsa",
    "a.pem",
    ".npmrc",
    ".aws/credentials",
  ])("%s", (place) => expect(isAskedAbout(place)).toBe(true));
  it.each([
    ".env",
    ".env.example",
    ".env.local.example",
    ".env.test",
    ".env.test.local",
    "id_rsa.pub",
    "src/credentials.ts",
    ".git/config",
    ".omega/auth.json",
    ".ssh/id",
    "secrets/a.txt",
    "docs/secrets.md",
    "tests/a.ts",
  ])("not %s", (place) => expect(isAskedAbout(place)).toBe(false));
});

describe("lines that print one", () => {
  it.each([
    ["cat config/.env.production", ["config/.env.production"]],
    ["head -3 config/.env.production", ["config/.env.production"]],
    ["less config/.env.production | cat", ["config/.env.production"]],
    ["sed -n 1,3p config/credentials.json", ["config/credentials.json"]],
    ["jq . config/credentials.json", ["config/credentials.json"]],
    ["cat config/*", ["config/credentials.json"]],
    ["sort config/*", ["config/credentials.json"]],
    ["cat config/.*", ["config/.env.production"]],
    ["cd config && cat .env.production", ["config/.env.production"]],
    ["npm test && tail id_rsa", ["id_rsa"]],
    ["grep KEY .env.local", [".env.local"]],
    ["cat settings", ["config/.env.production"]],
    ["git show HEAD:config/.env.production", ["config/.env.production"]],
    ["cat .env.local config/credentials.json", [".env.local", "config/credentials.json"]],
  ])("%s", (line, files) => expect(privateFilesOfLine(folder(), line)).toEqual(files));
  it.each([
    "cp .env.example .env.local",
    "cat .env.example > .env.local",
    "cat .env.local > other.txt",
    "node --env-file=.env.local app.js",
    "docker compose --env-file config/.env.production up",
    "source .env.local",
    "sed -i s/1/2/ .env.local",
    "ls -la .env.local",
    "wc -c .env.local",
    "rm .env.local",
    "grep credentials.json src/credentials.ts",
    "cat .env.example .env.test notes.txt",
    "cat .env.staging",
    "cat config/app.json",
    "git diff --stat .env.local",
    "git diff --name-only .env.local",
    "git log .env.local",
    "cat < notes.txt",
    "cat < .env.local > other.txt",
    "F=notes.txt; cat $F",
    "cat {notes.txt,config/app.json}",
    "openssl rand -out .env.local 32",
    "find src -type f -exec cat {} +",
    "find . -name '*.ts' | xargs cat",
    "echo hi &",
    "cat notes.txt 1>&2",
    "cat\u00a0notes.txt",
    "cat $TMPDIR/out.log",
    'cat "$TMPDIR/build.txt"',
    "cat $LOG",
    "head -n 5 $HOME/notes.txt",
    "find . -name '*.ts' | while read f; do cat \"$f\"; done",
    'find src -type f | while read f; do cat "$f"; done',
    'while read f; do cat "$f"; done',
    "find config -name '.env*' | while read f; do echo \"$f\"; done",
    "ionice -p 1234",
  ])("not %s", (line) => expect(privateFilesOfLine(folder(), line)).toEqual([]));
});

describe("calls of Omega's own tools", () => {
  it.each([
    ["file_read", { path: "config/.env.production" }, ["config/.env.production"]],
    ["file_read", { path: "./config/../.env.local" }, [".env.local"]],
    ["file_read", { path: "settings" }, ["config/.env.production"]],
    ["grep", { pattern: "KEY", path: "id_rsa" }, ["id_rsa"]],
    ["str_replace_based_edit_tool", { command: "view", path: ".env.local" }, [".env.local"]],
    ["file_read", { path: "notes.txt" }, []],
    ["file_read", { path: ".env.staging" }, []],
    ["file_write", { path: ".env.local", content: "" }, []],
    ["str_replace_based_edit_tool", { command: "create", path: ".env.local" }, []],
    ["grep", { pattern: "KEY", path: "." }, []],
  ] as const)("%s %j", (tool, args, files) => {
    expect(privateFilesOfCall(folder(), tool, args)).toEqual(files);
    if (files.length > 0) {
      expect(readsPrivateFile(tool, args, root)).toBe(true);
      if (args.path !== "settings") expect(readsPrivateFile(tool, args)).toBe(true);
    }
  });
});

function chat(
  answer: "once" | "chat" | "no" | "nobody",
  { trusted = true, mode = "default" as ChatPermissionMode } = {},
) {
  const cards: ChatConfirmRequest[] = [];
  const sandbox = new ReadRootSandbox({
    primaryRoot: root,
    policyOptions: { confineShell: "off" },
  });
  const approve = makeChatApproveTool(
    {
      stdout: { write: () => true },
      env: {},
      ...(answer === "nobody"
        ? {}
        : {
            confirm: async (card: ChatConfirmRequest) => {
              cards.push(card);
              if (answer === "chat") await card.onApprovalScope?.("session");
              return answer !== "no";
            },
          }),
    },
    answer !== "nobody",
    sandbox,
    false,
    () => [],
    undefined,
    true,
    () => mode,
    () => [],
    () => trusted,
  );
  const needs = chatApprovalRequirement(
    () => mode,
    () => trusted,
    { root: () => root },
  );
  return {
    cards,
    ask: async (toolName: string, args: JsonObject): Promise<boolean> => {
      const reason =
        toolName === "shell"
          ? "asks"
          : needs(
              { name: toolName } as never,
              { id: "c", name: toolName, arguments: args } as never,
            );
      if (reason === undefined) return true; // the runtime runs it
      const request = { id: "r", callId: "c", toolName, arguments: args, reason };
      return (await approve(asBuiltInCall(request as unknown as ToolApprovalRequest))).approved;
    },
  };
}

describe("the question", () => {
  it.each([
    ["file_read", { path: "config/.env.production" }],
    ["shell", { command: "cat config/.env.production" }],
  ])("comes once for a file in a trusted folder, with the reason: %s", async (tool, args) => {
    const { ask, cards } = chat("once");
    expect(await ask(tool, args)).toBe(true);
    expect(cards.map(({ factor, yes }) => [factor, yes?.because])).toEqual([
      [NAMES_PRIVATE_FILE, "config/.env.production can hold secrets"],
    ]);
    expect(await ask(tool, args)).toBe(true);
    expect(cards).toHaveLength(2);
  });
  it("does not come again for this file after a yes for the chat, however it is read, and does for another", async () => {
    const { ask, cards } = chat("chat");
    expect(await ask("file_read", { path: "config/.env.production" })).toBe(true);
    expect(await ask("shell", { command: "head -3 config/.env.production" })).toBe(true);
    expect(await ask("file_read", { path: "./config/.env.production" })).toBe(true);
    expect(cards).toHaveLength(1);
    expect(await ask("shell", { command: "cat .env.local" })).toBe(true);
    expect(cards).toHaveLength(2);
    expect(await ask("file_read", { path: ".env.local" })).toBe(true);
    expect(cards).toHaveLength(2);
  });
  it("is a no where the person says no, and where nobody is there", async () => {
    for (const answer of ["no", "nobody"] as const) {
      const { ask } = chat(answer);
      expect(await ask("file_read", { path: "config/credentials.json" }), answer).toBe(false);
      expect(await ask("shell", { command: "cat config/credentials.json" }), answer).toBe(false);
    }
  });
  it("comes in a folder that is not trusted, too, and never with full access", async () => {
    const untrusted = chat("once", { trusted: false });
    expect(await untrusted.ask("file_read", { path: ".env.local" })).toBe(true);
    expect(untrusted.cards).toHaveLength(1);
    const full = chat("no", { mode: "full-access" });
    expect(await full.ask("file_read", { path: ".env.local" })).toBe(true);
    expect(await full.ask("shell", { command: "cat .env.local" })).toBe(true);
    expect(full.cards).toEqual([]);
  });
  it("does not come for a file that everybody reads", async () => {
    const { ask, cards } = chat("no");
    for (const file of ["notes.txt", ".env.example", ".env.test", "config/app.json"]) {
      expect(await ask("file_read", { path: file }), file).toBe(true);
      expect(await ask("shell", { command: `cat ${file}` }), file).toBe(true);
    }
    expect(cards).toEqual([]);
  });
});

describe("wrappers, redirections, globs, braces, vars, git forms, extra readers, find -exec, and xargs", () => {
  it.each([
    // Wrappers (withoutWrapper + wrapper options)
    ["command cat config/.env.production", ["config/.env.production"]],
    ["command -p cat .env.local", [".env.local"]],
    ["env cat .env.local", [".env.local"]],
    ["env FOO=1 cat config/credentials.json", ["config/credentials.json"]],
    ["env -C config cat .env.production", ["config/.env.production"]],
    ["nice -n 5 head -3 .env.local", [".env.local"]],
    ["timeout 10 tail id_rsa", ["id_rsa"]],
    ["time cat .env.local", [".env.local"]],
    ["nohup cat .env.local", [".env.local"]],
    ["nice -n5 cat .env.local", [".env.local"]],
    ["timeout .5 cat .env.local", [".env.local"]],
    ["/usr/bin/time -f %e cat .env.local", [".env.local"]],
    ["exec cat .env.local", [".env.local"]],
    ["stdbuf -oL cat .env.local", [".env.local"]],
    ["setsid cat .env.local", [".env.local"]],
    // /dev/stdout & /dev/stderr redirection still prints
    ["cat .env.local > /dev/stdout", [".env.local"]],
    ["cat .env.local > /dev/stderr", [".env.local"]],
    ["cat config/.env.production >> /dev/stdout", ["config/.env.production"]],
    ["cat .env.local >&2", [".env.local"]],
    ["echo hi & cat .env.local", [".env.local"]],
    // Stdin redirection
    ["cat < config/.env.production", ["config/.env.production"]],
    ["< .env.local head -n 5", [".env.local"]],
    ["openssl x509 -text < a.pem", ["a.pem"]],
    // Multi-segment globs, bracket globs, brace expansion, variable expansion
    ["cat conf*/.env.production", ["config/.env.production"]],
    ["cat a.pe[m]", ["a.pem"]],
    ["cat {config/.env.production,notes.txt}", ["config/.env.production"]],
    ["cat config/{.env.production,app.json}", ["config/.env.production"]],
    ["F=config/.env.production; cat $F", ["config/.env.production"]],
    ['D=config; cat "$D/.env.production"', ["config/.env.production"]],
    // Unparseable shell lines naming a private file
    ["bash -c 'cat .env.local'", [".env.local"]],
    ['cat "$(echo .env.local)"', [".env.local"]],
    ["cat config/\\.env.production", ["config/.env.production"]],
    // Git global options + log -p, blame, diff, diff --no-index
    ["git --no-pager show HEAD:config/.env.production", ["config/.env.production"]],
    ["git -C config show HEAD:.env.production", ["config/.env.production"]],
    ["git -c color.ui=false cat-file -p HEAD:.env.local", [".env.local"]],
    ["git log -p .env.local", [".env.local"]],
    ["git --no-pager log --patch -- config/.env.production", ["config/.env.production"]],
    ["git blame config/.env.production", ["config/.env.production"]],
    ["git diff .env.local", [".env.local"]],
    ["git diff --no-index /dev/null config/.env.production", ["config/.env.production"]],
    ["git log -U3 .env.local", [".env.local"]],
    ["git log --patch-with-stat config/.env.production", ["config/.env.production"]],
    ["git whatchanged -p .env.local", [".env.local"]],
    ["git diff-tree -p HEAD config/.env.production", ["config/.env.production"]],
    ['cat "$UNKNOWN/.env.production"', ["$UNKNOWN/.env.production"]],
    // Extended reader programs
    ["openssl x509 -in a.pem -text", ["a.pem"]],
    ["openssl rsa -in=id_rsa -text", ["id_rsa"]],
    ["pr .env.local", [".env.local"]],
    ["expand config/.env.production", ["config/.env.production"]],
    ["comm notes.txt .env.local", [".env.local"]],
    ["look KEY .env.local", [".env.local"]],
    ["fmt .env.local", [".env.local"]],
    ["shuf config/.env.production", ["config/.env.production"]],
    // find -exec / -execdir and xargs
    ["find config/.env.production -exec cat {} \\;", ["config/.env.production"]],
    ["find config -name '.env*' -exec cat {} +", ["config/.env.production"]],
    ["find config -name 'credentials.json' -execdir head -n 5 {} \\;", ["config/credentials.json"]],
    ["echo config/.env.production | xargs cat", ["config/.env.production"]],
    ["printf '%s\\n' .env.local | xargs -I{} head -n 5 {}", [".env.local"]],
    ["find config -name '.env*' | xargs cat", ["config/.env.production"]],
    // Pipe into while/until read loops
    ["find config -name '.env*' | while read f; do cat \"$f\"; done", ["config/.env.production"]],
    [
      "find config -name '.env*' | while IFS= read -r f; do head -n 5 \"$f\"; done",
      ["config/.env.production"],
    ],
    [
      "find config -name '.env*' -print0 | while IFS= read -r -d '' f; do cat \"$f\"; done",
      ["config/.env.production"],
    ],
    ["find config -name '.env*' | while read; do cat \"$REPLY\"; done", ["config/.env.production"]],
    [
      "find config -name '.env*' | until ! read -r f; do cat \"$f\"; done",
      ["config/.env.production"],
    ],
    [
      "cd config && find . -name '.env*' | while read f; do cat \"$f\"; done",
      ["config/.env.production"],
    ],
    // Parameter expansions and additional wrapper/git forms
    ["F=xid_rsa; cat ${F#x}", ["${F#x}"]],
    ['D=config; F=x.env.production; cat "$D/${F#x}"', ["config/${F#x}"]],
    ["timeout 5. cat .env.local", [".env.local"]],
    ["exec -cl cat .env.local", [".env.local"]],
    ["ionice -c 3 cat .env.local", [".env.local"]],
    ["ionice -c3 -n7 cat config/.env.production", ["config/.env.production"]],
    ["git log --cc .env.local", [".env.local"]],
    ["git log --binary config/.env.production", ["config/.env.production"]],
  ])("asks on %s", (line, files) => {
    expect(privateFilesOfLine(folder(), line)).toEqual(files);
  });

  it("gates file_read through a symlink to a private file end-to-end", async () => {
    const denied = chat("no");
    expect(await denied.ask("file_read", { path: "settings" })).toBe(false);
    expect(denied.cards.map(({ factor, yes }) => [factor, yes?.because])).toEqual([
      [NAMES_PRIVATE_FILE, "config/.env.production can hold secrets"],
    ]);
    const allowed = chat("chat");
    expect(await allowed.ask("file_read", { path: "settings" })).toBe(true);
    expect(await allowed.ask("file_read", { path: "config/.env.production" })).toBe(true);
    expect(allowed.cards).toHaveLength(1);
  });

  it("asks when a fallback line exceeds the token or length cap, including split variable paths", () => {
    const manyTokens = `echo hi & ${"echo a; ".repeat(5_100)}cat config/.env.production`;
    expect(privateFilesOfLine(folder(), manyTokens)).toEqual(["config/.env.production"]);
    const splitMany = `echo hi & ${"echo a; ".repeat(5_100)}D=config; cat "$D/.env.production"`;
    expect(privateFilesOfLine(folder(), splitMany).length).toBeGreaterThan(0);
    const overLength = `echo ${"a".repeat(100_050)} & cat .env.local`;
    expect(privateFilesOfLine(folder(), overLength)).toEqual([".env.local"]);
    const overLengthSplit = `echo ${"a".repeat(100_050)} & D=config; cat "$D/.env.production"`;
    expect(privateFilesOfLine(folder(), overLengthSplit).length).toBeGreaterThan(0);
  });

  it("offers only one-time approval for over-limit and unresolved placeholders and never remembers them", {
    timeout: 30_000,
  }, async () => {
    const { ask, cards } = chat("chat");
    const harmlessLong = `echo hi & ${":;".repeat(5_050)}echo done`;
    const secretLong = `echo hi & ${":;".repeat(5_050)}D=config; cat "$D/.env.production"`;
    expect(await ask("shell", { command: harmlessLong })).toBe(true);
    expect(cards).toHaveLength(1);
    expect(cards[0]!.factor).toBe(NAMES_PRIVATE_FILE);
    expect(cards[0]!.grants).toEqual([]);
    expect(cards[0]!.onApprovalScope).toBeUndefined();
    expect(cards[0]!.yes?.again).toBeUndefined();
    expect(cards[0]!.yes?.always).toContain("files named by this command");

    expect(await ask("shell", { command: secretLong })).toBe(true);
    expect(cards).toHaveLength(2);
    expect(cards[1]!.grants).toEqual([]);
    expect(cards[1]!.onApprovalScope).toBeUndefined();

    const unresolvedFirst = chat("chat");
    expect(await unresolvedFirst.ask("shell", { command: "F=xid_rsa; cat ${F#x}" })).toBe(true);
    expect(unresolvedFirst.cards).toHaveLength(1);
    expect(unresolvedFirst.cards[0]!.grants).toEqual([]);
    expect(unresolvedFirst.cards[0]!.onApprovalScope).toBeUndefined();
    expect(unresolvedFirst.cards[0]!.yes?.again).toBeUndefined();
    expect(await unresolvedFirst.ask("shell", { command: "F=xid_rsa; cat ${F#x}" })).toBe(true);
    expect(unresolvedFirst.cards).toHaveLength(2);

    const unknownVar = chat("chat");
    expect(await unknownVar.ask("shell", { command: 'cat "$UNKNOWN/.env.production"' })).toBe(true);
    expect(unknownVar.cards[0]!.grants).toEqual([]);
    expect(unknownVar.cards[0]!.onApprovalScope).toBeUndefined();
    expect(await unknownVar.ask("shell", { command: 'cat "$UNKNOWN/.env.production"' })).toBe(true);
    expect(unknownVar.cards).toHaveLength(2);
  });
});
