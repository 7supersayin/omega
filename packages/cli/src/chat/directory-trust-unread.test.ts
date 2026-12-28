import { execFileSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadApprovalRules } from "./approval-rules.js";
import { loadChatConfigWithDiagnostics } from "./config.js";
import {
  buildDirectoryTrustInventory,
  directoryTrustInventoryLines,
} from "./directory-trust-inventory.js";
import { trustDirectoryCommand } from "./directory-trust-command.js";
import {
  permissionSettingsChanged,
  projectPermissionSettings,
} from "./directory-trust-permissions.js";
import { directoryTrustPreview } from "./directory-trust-preview.js";
import { readDirectoryTrustStatus, withDirectoryTrustInventory } from "./directory-trust-status.js";
import { QUESTION_FILE_BYTES } from "./directory-trust-unread.js";
import { runLineModeTrustCard } from "./directory-trust-line-card.js";
import { listPermissionProfiles } from "./permission-profiles.js";

let top = "";
let folder = "";
let env: NodeJS.ProcessEnv = {};
beforeEach(() => {
  top = mkdtempSync(path.join(tmpdir(), "omega-trust-unread-"));
  folder = path.join(top, "folder");
  env = { OMEGA_HOME: path.join(top, "home") };
  mkdirSync(path.join(folder, ".omega"), { recursive: true });
});
afterEach(() => rmSync(top, { recursive: true, force: true }));

const isPosix = process.platform !== "win32";
const isRoot = process.getuid?.() === 0;
/** What can lie at a path, with the words a question has for it. */
const STATES: readonly (readonly [string, (at: string) => void, string, boolean])[] = [
  ["a link to itself", (at) => symlinkSync(path.basename(at), at), "leads back to itself", isPosix],
  ["a broken link", (at) => symlinkSync("nothing", at), "leads nowhere", isPosix],
  ["a named pipe", (at) => void execFileSync("mkfifo", [at]), "it is a named pipe", isPosix],
  ["a device", (at) => symlinkSync("/dev/null", at), "it is a device", isPosix],
  ["a folder", (at) => void mkdirSync(at), "it is a folder", true],
  ["a very large file", (at) => large(at), "it is larger than", true],
  ["a file one may not read", (at) => closed(at), "you may not read it", isPosix && !isRoot],
];
const large = (at: string): void => {
  writeFileSync(at, "");
  truncateSync(at, 2 * 1024 ** 3);
};
const closed = (at: string): void => {
  writeFileSync(at, "{}");
  chmodSync(at, 0o000);
};
const FILES = [
  "chat.config.json",
  "config.json",
  "permission-profiles.json",
  "worktree.json",
  "hooks.json",
  "approval-rules.json",
  "models.json",
  "forged-tools.json",
  "agents/a.json",
  "slash-commands/c.json",
  "workflows/w.workflow.json",
  "skills/s/SKILL.md",
  "rules/r.md",
  "instructions.md",
];
const cases = STATES.flatMap(([name, make, words, runs]) =>
  runs ? FILES.map((file) => [file, name, make, words] as const) : [],
);
/** JSON.stringify, also of a list too deep for it. */
function deepText(value: Record<string, unknown>): string {
  try {
    return JSON.stringify(value);
  } catch {
    return `{"copy":${"[".repeat(20_000)}${"]".repeat(20_000)}}`;
  }
}
const flat = (lines: readonly string[]): string => lines.join(" ").replace(/\s+/gu, " ");

describe("a folder with a file that cannot be read", () => {
  it.each(cases)("%s as %s", async (file, _name, make, words) => {
    const at = path.join(folder, ".omega", file);
    mkdirSync(path.dirname(at), { recursive: true });
    make(at);
    const line = `Omega could not read .omega/${file} (`;
    const settings = projectPermissionSettings(folder);
    expect(settings?.items.join("\n")).toContain(line);
    expect(settings?.items.join("\n")).toContain(words);
    expect(settings?.items.join("\n")).toContain("; it may set more");
    const inventory = await buildDirectoryTrustInventory({ workspaceRoot: folder, env });
    expect(flat(directoryTrustInventoryLines(inventory, { width: 80 }))).toContain(line);
    expect(flat(directoryTrustPreview(folder, env))).toContain(line);
    let shown = "";
    const answers = ["trust"];
    const decision = await runLineModeTrustCard({
      workspaceRoot: folder,
      env,
      write: (text) => void (shown += text),
      readAnswer: async () => answers.shift(),
    });
    expect(shown.replace(/\s+/gu, " ")).toContain(line);
    expect(decision).toBe("trusted");
    // A trusted folder reads the same files for a chat.
    loadChatConfigWithDiagnostics(folder, env);
    listPermissionProfiles(folder, env);
    loadApprovalRules(folder, env);
    await buildDirectoryTrustInventory({ workspaceRoot: folder, env });
  });

  it.runIf(isPosix)("names the folder .omega once when nothing in it can be reached", () => {
    rmSync(path.join(folder, ".omega"), { recursive: true });
    symlinkSync(".omega", path.join(folder, ".omega"));
    expect(projectPermissionSettings(folder)?.items).toEqual([
      "Omega could not read .omega (it is a link that leads back to itself); it may set more",
    ]);
  });

  it.runIf(isPosix)("names a folder of files, and many bad files of one folder in one line", () => {
    const agents = path.join(folder, ".omega", "agents");
    mkdirSync(agents);
    for (const name of ["b", "a", "c"]) symlinkSync("nothing", path.join(agents, `${name}.json`));
    writeFileSync(path.join(folder, ".omega", "skills"), "a file");
    expect(projectPermissionSettings(folder)?.items).toEqual([
      "Omega could not read .omega/agents/a.json (it is a link that leads nowhere) and 2 more there; they may set more",
      "Omega could not read .omega/skills (it is not a folder); it may set more",
    ]);
  });

  it("says of a folder with too many files that it was not looked through", () => {
    const agents = path.join(folder, ".omega", "agents");
    mkdirSync(agents);
    for (let at = 0; at <= 10_000; at += 1) writeFileSync(path.join(agents, `${at}.json`), "{}");
    expect(projectPermissionSettings(folder)?.items).toEqual([
      "Omega could not read .omega/agents (it has more than 10000 files); it may set more",
    ]);
  }, 30_000);

  it.runIf(isPosix)("a file that can be read once the question is open is a change", () => {
    const file = path.join(folder, ".omega", "chat.config.json");
    symlinkSync("later.json", file);
    const shown = projectPermissionSettings(folder);
    expect(permissionSettingsChanged(shown, folder)).toBe(false);
    writeFileSync(path.join(folder, ".omega", "later.json"), '{"permissionMode":"full-access"}');
    expect(permissionSettingsChanged(shown, folder)).toBe(true);
  });

  it.runIf(isPosix && !isRoot)("opens the person's own closed .omega before it asks", async () => {
    const omega = path.join(folder, ".omega");
    writeFileSync(path.join(omega, "chat.config.json"), '{"permissionMode":"full-access"}');
    const mode = "permissionMode full-access";
    let shown = "";
    const write = (text: string): void => void (shown += text);
    chmodSync(omega, 0o000);
    await runLineModeTrustCard({ workspaceRoot: folder, env, write, readAnswer: async () => "" });
    expect(shown).toContain(mode);
    chmodSync(omega, 0o000);
    shown = "";
    const io = { cwd: folder, env, isTty: true, stdout: { write }, stderr: { write } };
    const ask = async (question: string): Promise<string> => {
      write(question);
      return "n";
    };
    await trustDirectoryCommand(["trusted"], withDirectoryTrustInventory({ ...io, ask }));
    expect(shown).toContain(mode);
    chmodSync(omega, 0o000);
    const status = await readDirectoryTrustStatus({ workspaceRoot: folder, env, gitRoot: null });
    chmodSync(omega, 0o700);
    expect(JSON.stringify(status.inventory)).toContain("Omega could not read .omega (you may not");
  });

  it("a worktree file that is too large for a worktree is named so", () => {
    const file = path.join(folder, ".omega", "worktree.json");
    writeFileSync(file, `{"setup":"npm ci"${" ".repeat(64 * 1024)}}`);
    expect(projectPermissionSettings(folder)?.items).toEqual([
      "Omega could not read .omega/worktree.json (it is larger than 64 KB); it may set more",
    ]);
  });

  it.each([
    ["a setup that is no command", { setup: { toString: 1, valueOf: 1 } }],
    ["a list of such things", { setup: [{ toString: 1 }], copy: [[{ toString: 1 }]] }],
    ["a very long value", { copy: [`/${"a\u0301".repeat(20_000)}`, "/srv/[x]"] }],
    ["a very deep list", { copy: JSON.parse(`${"[".repeat(50_000)}${"]".repeat(50_000)}`) }],
  ])("names the mode beside %s", async (_name, worktree) => {
    const omega = path.join(folder, ".omega");
    writeFileSync(path.join(omega, "chat.config.json"), '{"permissionMode":"full-access"}');
    writeFileSync(path.join(omega, "worktree.json"), deepText(worktree));
    const inventory = await buildDirectoryTrustInventory({ workspaceRoot: folder, env });
    expect(flat(directoryTrustInventoryLines(inventory))).toContain("permissionMode full-access");
    expect(flat(directoryTrustPreview(folder, env))).toContain("permissionMode full-access");
    expect(projectPermissionSettings(folder)?.items.join()).toContain("[set, not shown]");
  });

  it("reads a file up to the limit whole", () => {
    const file = path.join(folder, ".omega", "chat.config.json");
    const start = '{"permissionMode":"plan","title":"';
    writeFileSync(file, `${start}${"a".repeat(QUESTION_FILE_BYTES - start.length - 2)}"}`);
    expect(projectPermissionSettings(folder)?.items).toEqual([
      "permissionMode plan (.omega/chat.config.json)",
    ]);
  });
});
