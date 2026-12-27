import { execFileSync } from "node:child_process";
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ChatWorkspaceForgedToolStore, readChatForgedToolNames } from "./chat/chat-forge-wiring.js";
import { loadApprovalRules } from "./chat/approval-rules.js";
import { loadChatConfigWithDiagnostics, readJsonFileSafely } from "./chat/config.js";
import { listPermissionProfiles } from "./chat/permission-profiles.js";
import { FileScheduledTaskStore } from "./chat/scheduler-store.js";
import { loadWorkspaceSubagents } from "./chat/workspace-subagents.js";
import { discoverExtensionCommands } from "./chat-slash-registry.js";
import { loadModelRegistry } from "./connect/model-registry-overlay.js";
import {
  PLAIN_FILE_BYTES,
  readPlainFileSync,
  readPlainTextSync,
  whyNotRead,
} from "./plain-file.js";

let top = "";
let at = "";
beforeEach(() => {
  top = mkdtempSync(path.join(tmpdir(), "omega-plain-file-"));
  at = path.join(top, "file.json");
});
afterEach(() => rmSync(top, { recursive: true, force: true }));
const isPosix = process.platform !== "win32";

describe("an ordinary file is read as readFileSync reads it", () => {
  const bytes: readonly (readonly [string, Buffer])[] = [
    ["empty", Buffer.alloc(0)],
    ["CRLF", Buffer.from('{\r\n "a": 1\r\n}\r\n')],
    ["with a byte order mark", Buffer.from("\uFEFF{}")],
    ["UTF-16", Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("{}", "utf16le")])],
    ["any bytes", Buffer.from(Array.from({ length: 256 }, (_, byte) => byte))],
    ["20 MB", Buffer.alloc(20 * 1024 * 1024, "a")],
  ];
  it.each(bytes)("%s", (_name, held) => {
    writeFileSync(at, held);
    expect(readPlainFileSync(at).equals(readFileSync(at))).toBe(true);
    expect(whyNotRead(at)).toBeUndefined();
  });

  it("through a hard link", () => {
    writeFileSync(path.join(top, "real.json"), "{}");
    linkSync(path.join(top, "real.json"), at);
    expect(readPlainTextSync(at)).toBe("{}");
  });

  it.runIf(isPosix)("through links, also out of the folder", () => {
    mkdirSync(path.join(top, "other"));
    writeFileSync(path.join(top, "other", "real.json"), "{}");
    symlinkSync("other", path.join(top, "folder"));
    symlinkSync(path.join("folder", "real.json"), at);
    expect(readPlainTextSync(at)).toBe("{}");
  });

  it.runIf(process.platform === "linux")("also one that says it holds nothing", () => {
    expect(readPlainTextSync("/proc/self/status")).toContain("Name:");
  });
});

/** What is no ordinary file, with the words for it. */
const STATES: readonly (readonly [string, () => void, string])[] = [
  ["a named pipe", () => void execFileSync("mkfifo", [at]), "it is a named pipe"],
  ["a device", () => symlinkSync("/dev/null", at), "it is a device"],
  [
    "a link to itself",
    () => symlinkSync("file.json", at),
    "it is a link that leads back to itself",
  ],
  ["a broken link", () => symlinkSync("nothing", at), "it is a link that leads nowhere"],
  ["a folder", () => void mkdirSync(at), "it is a folder"],
  ["a file without an end", () => sparse(), "it is larger than 64 MB"],
];
const sparse = (): void => {
  writeFileSync(at, "");
  truncateSync(at, PLAIN_FILE_BYTES + 1);
};

describe.runIf(isPosix)("what is no ordinary file", () => {
  it.each(STATES)("%s: is not waited for, and named", (_name, make, words) => {
    make();
    expect(() => readPlainFileSync(at)).toThrow();
    expect(whyNotRead(at)).toBe(words);
  });

  it.each(STATES)("%s in the place of each file of .omega holds nothing up", (_name, make) => {
    const omega = path.join(top, "ws", ".omega");
    const files = ["chat.config.json", "config.json", "permission-profiles.json", "models.json"];
    files.push("approval-rules.json", "forged-tools.json", "scheduled-tasks.json");
    files.push("agents/a.json", "slash-commands/a.json");
    for (const file of files) {
      mkdirSync(path.dirname(path.join(omega, file)), { recursive: true });
      at = path.join(omega, file);
      make();
      if (_name === "a link to itself") {
        rmSync(at);
        symlinkSync(path.basename(at), at);
      }
    }
    const [root, env] = [path.join(top, "ws"), { OMEGA_HOME: path.join(top, "home") }];
    expect(readJsonFileSafely(path.join(omega, "chat.config.json"))).toBeUndefined();
    loadChatConfigWithDiagnostics(root, env);
    listPermissionProfiles(root, env);
    expect(loadApprovalRules(root, env).rules).toEqual([]);
    expect(readChatForgedToolNames(path.join(omega, "forged-tools.json"))).toEqual([]);
    expect(discoverExtensionCommands(root, new Set()).accepted).toEqual([]);
    loadWorkspaceSubagents(root, { env });
    loadModelRegistry({ projectRoot: root, env });
  });

  it.each(["a named pipe", "a device"])("%s: a store of the chat puts it aside", (name) => {
    const make = STATES.find(([one]) => one === name)![1];
    make();
    const store = new ChatWorkspaceForgedToolStore(at);
    expect(store.load()).toEqual([]);
    expect(store.lastCorruption?.message).toContain("not a regular file");
    make();
    expect(new FileScheduledTaskStore(at).load()).toEqual([]);
  });
});
