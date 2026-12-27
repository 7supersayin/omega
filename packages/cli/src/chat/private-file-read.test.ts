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
    "git diff .env.local",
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
    if (files.length > 0 && args.path !== "settings")
      expect(readsPrivateFile(tool, args)).toBe(true);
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
