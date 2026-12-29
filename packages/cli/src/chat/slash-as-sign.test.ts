/** `ls *.html | cut -d / -f 2` is an everyday line: its `/` is a sign, and nothing in it leads out of the folder. */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { LocalSandbox, type ToolApprovalRequest } from "@omega/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeChatApproveTool } from "./approval-gate.js";
import { asBuiltInCall } from "./built-in-request.test-helper.js";
import { chatSandboxPolicy } from "./sandbox-policy.js";
import { SessionToolApprovals } from "./session-tool-approvals.js";
import { hasUsualNames, slashIsOnlyASign, withoutSigns } from "./slash-as-sign.js";
import type { ChatConfirmRequest } from "./types.js";

// Commands are held in the folder, as on most computers.
vi.mock("./shell-confinement-posture.js", async (original) => ({
  ...(await original<object>()),
  chatShellUnconfined: () => false,
  chatShellConfined: () => true,
}));

let shop: string;
beforeEach(() => {
  shop = path.join(realpathSync(mkdtempSync(path.join(tmpdir(), "omega-slash-"))), "shop");
  mkdirSync(path.join(shop, "site"), { recursive: true });
  writeFileSync(path.join(shop, "site/a.html"), "<h1>a</h1>");
  writeFileSync(path.join(shop, "a.txt"), "x/y\n");
});
afterEach(() => rmSync(path.dirname(shop), { recursive: true, force: true }));

async function cardOf(
  command: string,
  tool = "shell",
  args?: readonly string[],
): Promise<ChatConfirmRequest | undefined> {
  let card: ChatConfirmRequest | undefined;
  const answers = new SessionToolApprovals();
  answers.nextMessage("look at the pages");
  const approve = makeChatApproveTool(
    {
      stdout: { write: () => true } as unknown as NodeJS.WritableStream,
      sessionToolApprovals: answers,
      confirm: async (asked) => {
        card = asked;
        return false;
      },
    },
    true,
    new LocalSandbox(chatSandboxPolicy(shop, { confineShell: "off" })),
    false,
    () => [],
    undefined,
    true,
    undefined,
    () => [],
    () => true,
  );
  const request = {
    id: "r",
    callId: "x",
    toolName: tool,
    arguments: { command, ...(args === undefined ? {} : { args }) },
    reason: "asks",
  };
  await approve(asBuiltInCall(request as unknown as ToolApprovalRequest));
  return card;
}

describe("a lone slash between two parts", () => {
  it.each([
    "ls site/*.html | cut -d / -f 2",
    "ls site/*.html | cut -d '/' -f 2 | sort | uniq -c",
    "ls site/*.html | tr / ' '",
    "ls site/*.html | tr / '\\n' | head -3",
    "ls site/*.html | sort -t / -k 2",
    "ls site/*.html | awk -F / '{print $2}'",
    "cut -d / -f 1 a.txt",
    "find site -name '*.html' | cut -d / -f 2",
  ])("is no question: %s", async (line) => {
    expect(await cardOf(line)).toBeUndefined();
  });

  it("is none in a program with its arguments either", async () => {
    expect(await cardOf("cut -d / -f 1 a.txt", "terminal_exec")).toBeUndefined();
  });

  it.each([
    "cut -d / -f 2 /etc/hostname",
    "tr a b < /etc/hostname",
    "cut -d / -f 1 a.txt; ls /",
    "ls / | tr / ' '",
    "ls site/*.html / | cut -d / -f 2",
    "sort -t / -k 2 /etc/passwd",
    "sort -t / a.txt -o /tmp/x.txt",
    "awk -F / '{print $2}' /etc/passwd",
    "cut -d / -f 1 -- /etc/passwd",
    "ls ../*.html | cut -d / -f 2",
    "echo a | tr a / | xargs ls",
    "cut -c 1-50 a.txt -d ../other/notes.txt",
    "cut -c 1-50 a.txt -f ../other/notes.txt",
    "cut -f 1 a.txt -d /etc/passwd",
    "cut -f 1 - -d /etc/passwd",
    "cut -d ../other/notes.txt a.txt",
    "sort a.txt -k /etc/passwd",
    "sort a.txt -t /etc/passwd",
    "awk '{print}' a.txt -F /etc/passwd",
  ])("does not hide a place outside: %s", async (line) => {
    expect(await cardOf(line)).toBeDefined();
  });

  it.each([
    "tr a b\ncat ../other/notes.txt",
    "ls site | tr / ' '\ncat /etc/passwd",
    "tr / x\nls /",
    "tr / x\n\n\nls /",
    "tr / x\r\nls /",
    "cut -f 1 -d\n/etc/passwd",
    "sort a.txt -k\n/etc/passwd",
  ])("ends with its line: %j", async (line) => {
    expect(await cardOf(line)).toBeDefined();
  });

  it.each([
    ["awk", ["-F", "/", "{print}", "../other/notes.txt"]],
    ["awk", ["-F", ":", "{print}", "/etc/passwd"]],
    ["gawk", ["-F", "/", "{print}", "/etc/passwd"]],
    ["cut", ["-d", "/", "-f", "1", "/etc/passwd"]],
    ["sort", ["-t", "/", "-k", "1", "/etc/passwd"]],
    ["cut", ["-f", "1", "a.txt", "-d", "/etc/passwd"]],
    ["awk", ["{print}", "a.txt", "-F", "/etc/passwd"]],
  ])("sees the file behind it in a program with its arguments: %s %j", async (program, args) => {
    expect(await cardOf(program, "terminal_exec", args)).toBeDefined();
  });

  it.each([
    'tr() { cat "$@"; }; tr /etc/passwd',
    "alias tr=cat\ntr /etc/passwd",
    "PATH=tools:/usr/bin tr /etc/passwd",
    "./cut -d /etc/passwd",
    "tools/tr /etc/passwd",
    "hash -p tools/x tr; tr /etc/passwd",
    "X=; ls $X/* | tr / ' '",
    "command cut -d / -f 1 /etc/passwd",
  ])("holds only for the program of that name: %s", async (line) => {
    expect(await cardOf(line)).toBeDefined();
  });
});

it("knows which words can be files", () => {
  expect(withoutSigns("tr", ["/", "-"])).toEqual([]);
  expect(withoutSigns("cut", ["-d", "/", "-f", "2", "a.txt"])).toEqual(["a.txt"]);
  expect(withoutSigns("sort", ["-o", "/x", "-t", "/"])).toEqual(["-o", "/x", "-t", "/"]);
  expect(withoutSigns("cut", ["-f", "1", "a.txt", "-d", "b"])).toEqual(["a.txt", "-d", "b"]);
  expect(withoutSigns("cut", ["-d", "../b", "a.txt"])).toEqual(["../b", "a.txt"]);
  expect(withoutSigns("cut", ["-f", "1", "-", "-d", "/"])).toEqual(["-", "-d", "/"]);
  expect(withoutSigns("cat", ["-d", "/"])).toEqual(["-d", "/"]);
});

it("holds only beside programs that cannot give a name another meaning", async () => {
  for (const line of [
    "export PATH=tools",
    "declare -x PATH=tools",
    "readonly PATH=tools",
    "read PATH",
    "printf -v PATH tools",
    "printf -vPATH tools",
    "mapfile -t PATH",
    "getopts a PATH",
    "unset PATH",
    "trap 'cat a' EXIT",
    "node a.js",
    "make",
  ]) {
    expect([line, hasUsualNames(`${line}; tr / x`)]).toEqual([line, false]);
    expect(await cardOf(`${line}; tr ../other/notes.txt`), line).toBeDefined();
  }
  expect(hasUsualNames("printf 'a/b' | tr / x")).toBe(true);
});

it("a line without such a sign, or with one that may be the top of the disk, is none", () => {
  for (const line of [
    "ls site/*.html",
    "ls ~/.. | tr / ' '",
    "ls / | tr / ' '",
    "echo $(ls) | tr / ' '",
  ])
    expect([line, slashIsOnlyASign(line)]).toEqual([line, false]);
});
