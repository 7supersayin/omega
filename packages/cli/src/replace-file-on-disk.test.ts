/** What a person decided, on a disk that keeps only what somebody waited for, as after a power cut. */
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { EMPTY_OMEGA_PLUGIN_REGISTRY } from "@omega/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const disk = vi.hoisted(() => ({
  /** The files whose contents the disk has, by their number. */
  contents: new Set<number>(),
  /** The names that the disk has, and the file that each one stood for. */
  names: new Map<string, number>(),
  fails: undefined as string | undefined,
  flushes: 0,
}));
vi.mock("node:fs", async (load) => {
  const actual = await load<typeof import("node:fs")>();
  return {
    ...actual,
    writeFileSync: (...args: Parameters<typeof actual.writeFileSync>) => {
      actual.writeFileSync(...args);
      const [to] = args;
      const at = typeof to === "number" ? actual.fstatSync(to) : actual.statSync(to);
      disk.contents.delete(at.ino);
    },
    fsyncSync: (fd: number) => {
      disk.flushes += 1;
      if (disk.fails !== undefined)
        throw Object.assign(new Error(`${disk.fails}: fixture, fsync`), { code: disk.fails });
      actual.fsyncSync(fd);
      const at = actual.fstatSync(fd);
      if (!at.isDirectory()) {
        disk.contents.add(at.ino);
        return;
      }
      const folder = folders.get(at.ino)!;
      for (const name of disk.names.keys())
        if (path.dirname(name) === folder) disk.names.delete(name);
      for (const name of actual.readdirSync(folder)) {
        const file = path.join(folder, name);
        disk.names.set(file, actual.statSync(file).ino);
      }
    },
    openSync: (...args: Parameters<typeof actual.openSync>) => {
      const fd = actual.openSync(...args);
      const at = actual.fstatSync(fd);
      if (at.isDirectory()) folders.set(at.ino, String(args[0]));
      return fd;
    },
  };
});
const folders = vi.hoisted(() => new Map<number, string>());

import { approvalRulesPath, loadApprovalRules, saveApprovalRule } from "./chat/approval-rules.js";
import { writeChatConfigFileAtomically } from "./chat/config.js";
import { restoreConfigHistoryFiles } from "./chat/config-forensics.js";
import {
  directoryTrustKeyPath,
  directoryTrustStorePath,
  forgetDirectoryTrustDecision,
  recordDirectoryTrustDecision,
} from "./chat/directory-trust.js";
import { allowFolderThings, folderThingsStorePath } from "./chat/folder-things.js";
import {
  saveUserPermissionProfile,
  userPermissionProfilesPath,
} from "./chat/permission-profiles.js";
import { createProfile, profilesRegistryPath } from "./chat/profiles.js";
import { fileTuiPreferencesStore, tuiPreferencesFilePath } from "./chat/tui/preferences.js";
import { TUI_THEME_NAMES } from "./chat/tui/theme-catalog.js";
import { savePersistedThemeToConfig } from "./chat/tui/theme-config-write.js";
import { applyChatBackendFix } from "./doctor/fixes.js";
import { setFeature } from "./features/feature-catalog.js";
import { changeHomeRecord } from "./home-record.js";
import { hooksCommand } from "./hooks-command.js";
import { mcpCommand } from "./mcp-command.js";
import { applyMigrationPlan } from "./migrate/apply.js";
import { detectMigrationSources } from "./migrate/detect.js";
import { buildMigrationPlan } from "./migrate/plan.js";
import { pluginRegistryPath, writePluginRegistry } from "./plugin-store.js";
import { replaceFileOnDiskSync, replaceFileSync } from "./replace-file.js";
import { setTelemetryEnabled, telemetryStatePath } from "./telemetry/config.js";
import { ensureOmegaUserDataMigrated } from "./user-data-migration.js";

let root: string;
let home: string;
let workspace: string;
let env: NodeJS.ProcessEnv;
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "omega-decisions-"));
  home = path.join(root, "home");
  workspace = path.join(root, "project");
  for (const dir of [home, path.join(workspace, ".omega")]) mkdirSync(dir, { recursive: true });
  env = { OMEGA_HOME: home, HOME: root, USERPROFILE: root };
  disk.contents.clear();
  disk.names.clear();
  disk.fails = undefined;
  disk.flushes = 0;
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** Under this name the disk has this file, and all that is in it. */
const isOnDisk = (file: string): boolean =>
  disk.names.get(file) === statSync(file).ino && disk.contents.has(statSync(file).ino);
const settings = () => path.join(home, "config.json");
const projectSettings = () => path.join(workspace, ".omega", "chat.config.json");
const quiet = { write: () => true };

const writers: [string, () => unknown, () => string][] = [
  [
    "a kept rule",
    () => saveApprovalRule({ workspaceRoot: workspace, pattern: "npm test", sessionId: "s", env }),
    () => approvalRulesPath(workspace),
  ],
  [
    "a trusted folder",
    () =>
      recordDirectoryTrustDecision({
        workspaceRoot: workspace,
        decision: "trusted",
        sessionId: "s",
        env,
      }),
    () => directoryTrustStorePath(env),
  ],
  ["a profile", () => createProfile({ name: "work", env }), () => profilesRegistryPath(env)],
  [
    "a permission profile",
    () => saveUserPermissionProfile({ name: "careful", description: "", mode: "plan" }, env),
    () => userPermissionProfilesPath(env),
  ],
  ["the settings", () => writeChatConfigFileAtomically(settings(), { a: 1 }), settings],
  [
    "the settings of an earlier version, at the first start of a new one",
    async () => {
      const earlier = JSON.stringify({ chat: { backend: "anthropic", permissionMode: "plan" } });
      writeFileSync(settings(), earlier);
      await ensureOmegaUserDataMigrated({ env });
      expect(readFileSync(settings(), "utf8")).not.toBe(earlier);
    },
    settings,
  ],
  [
    "a setting that was put back",
    () =>
      expect(
        restoreConfigHistoryFiles([
          {
            path: settings(),
            exists: true,
            values: [{ key: "permissionMode", exists: true, value: "plan" }],
          },
        ]),
      ).toBe(true),
    settings,
  ],
  [
    "a plugin",
    () => writePluginRegistry(EMPTY_OMEGA_PLUGIN_REGISTRY, env),
    () => pluginRegistryPath(env),
  ],
  [
    "what a plugin may do",
    () => changeHomeRecord(path.join(home, "plugin-approvals.json"), () => ({ one: 1 })),
    () => path.join(home, "plugin-approvals.json"),
  ],
  [
    "a thing that the person let run in a folder",
    () => {
      recordDirectoryTrustDecision({
        workspaceRoot: workspace,
        decision: "trusted",
        sessionId: "s",
        env,
      }); // makes the key it is sealed with
      const kind = "hook" as const;
      const guard = { kind, id: "guard", digest: "1", name: "node guard.js", file: "hooks.json" };
      const answer = { workspaceRoot: workspace, kinds: [kind], things: [guard], save: true, env };
      expect(allowFolderThings(answer)).toBe(true);
    },
    () => folderThingsStorePath(env),
  ],
  [
    "what was taken over from another program",
    () => {
      mkdirSync(path.join(root, ".claude"));
      writeFileSync(
        path.join(workspace, ".mcp.json"),
        JSON.stringify({ mcpServers: { notes: { command: "node", args: ["notes.js"] } } }),
      );
      const found = detectMigrationSources({ workspaceRoot: workspace, homeDir: root });
      expect(applyMigrationPlan(buildMigrationPlan(found))).toMatchObject({ ok: true });
    },
    () => path.join(workspace, ".omega", "mcp.json"),
  ],
  ["a color theme", () => savePersistedThemeToConfig("dark", env), settings],
  [
    "a permission level",
    () => setFeature("permissions", "plan", { env, workspaceRoot: workspace, scope: "global" }),
    settings,
  ],
  [
    "a tool server",
    () =>
      mcpCommand(["add", "docs", "--", "node", "docs.js"], {
        env,
        cwd: workspace,
        stdout: () => {},
      }),
    settings,
  ],
  [
    "a repair of the settings",
    () => applyChatBackendFix(projectSettings(), "anthropic"),
    projectSettings,
  ],
  [
    "a hook",
    () =>
      hooksCommand(["add", "PreToolUse", "--command", "node guard.js"], {
        workspace,
        env,
        stdout: quiet,
        stderr: quiet,
      }),
    () => path.join(workspace, ".omega", "hooks.json"),
  ],
  [
    "that no usage data is sent",
    () => setTelemetryEnabled(false, env),
    () => telemetryStatePath(env),
  ],
];

// Windows gives a file another number at some renames, and has no flush of a folder.
describe.skipIf(process.platform === "win32")("after a power cut", () => {
  it.each(writers)("%s is still there", async (_name, write, file) => {
    await write();
    expect(isOnDisk(file())).toBe(true);
    // Nor does a later write take it back to a file that nobody waited for.
    savePersistedThemeToConfig("light", env);
    if (file() === settings()) expect(isOnDisk(settings())).toBe(true);
  });

  it("a trust that was taken back does not come back", () => {
    const folder = { workspaceRoot: workspace, sessionId: "s", env };
    recordDirectoryTrustDecision({ ...folder, decision: "trusted" });
    const files = [directoryTrustStorePath(env), directoryTrustKeyPath(env)];
    expect(files.map(isOnDisk)).toEqual([true, true]);
    expect(forgetDirectoryTrustDecision(folder)).toMatchObject({ outcome: "forgotten" });
    expect(files.map((file) => disk.names.has(file))).toEqual([false, false]);
  });

  it("the keys that rules and folders are checked with are there as well", () => {
    saveApprovalRule({ workspaceRoot: workspace, pattern: "npm test", sessionId: "s", env });
    recordDirectoryTrustDecision({
      workspaceRoot: workspace,
      decision: "trusted",
      sessionId: "s",
      env,
    });
    const keys = readdirSync(home).filter((name) => name.endsWith(".key"));
    expect(keys.sort()).toEqual(["approval-rules.key", "directory-trust.key"]);
    for (const key of keys) expect(isOnDisk(path.join(home, key)), key).toBe(true);
  });

  it("a file replaced without a wait would not be, so this test can tell", () => {
    const file = path.join(home, "other.json");
    writeFileSync(`${file}.tmp`, "{}");
    replaceFileSync(`${file}.tmp`, file);
    expect(isOnDisk(file)).toBe(false);
  });
});

it("the chat waits for a new theme, and not when it saves another preference or only remembers something", () => {
  const theme = TUI_THEME_NAMES[0]!;
  const other = TUI_THEME_NAMES[1]!;
  const preferences = fileTuiPreferencesStore(tuiPreferencesFilePath(env), env);
  const waits = (work: () => unknown): boolean => {
    const before = disk.flushes;
    work();
    return disk.flushes > before;
  };
  expect(waits(() => preferences.save({ theme }))).toBe(true);
  expect(waits(() => preferences.save({ theme, stepsOpen: true }))).toBe(false);
  expect(JSON.parse(readFileSync(settings(), "utf8")).theme).toBe(theme);
  expect(waits(() => preferences.save({ theme: other, stepsOpen: true }))).toBe(true);
  expect(JSON.parse(readFileSync(settings(), "utf8")).theme).toBe(other);
  const memory = path.join(home, "used-last.json");
  expect(waits(() => writeChatConfigFileAtomically(memory, { vendor: "a" }, false))).toBe(false);
});

it.each(["EINVAL", "EIO"])("a disk that cannot wait keeps nobody from deciding (%s)", (code) => {
  disk.fails = code;
  saveApprovalRule({ workspaceRoot: workspace, pattern: "npm test", sessionId: "s", env });
  expect(disk.flushes).toBeGreaterThan(0);
  expect(loadApprovalRules(workspace, env).rules.map(({ pattern }) => pattern)).toEqual([
    "npm test",
  ]);
});

it("a rename that fails leaves the old file, and both stay readable", () => {
  const file = path.join(home, "rules.json");
  writeFileSync(file, "old");
  writeFileSync(`${file}.tmp`, "new");
  expect(() =>
    replaceFileOnDiskSync(`${file}.tmp`, file, () => {
      throw new Error("fixture");
    }),
  ).toThrow("fixture");
  expect([readFileSync(file, "utf8"), existsSync(`${file}.tmp`)]).toEqual(["old", true]);
});

it.skipIf(process.platform === "win32")("settings that are a link stay one", async () => {
  const real = path.join(root, "my-settings.json");
  writeFileSync(real, "{}");
  symlinkSync(real, settings());
  await mcpCommand(["add", "docs", "--", "node", "docs.js"], {
    env,
    cwd: workspace,
    stdout: () => {},
  });
  expect(lstatSync(settings()).isSymbolicLink()).toBe(true);
  expect(readFileSync(real, "utf8")).toContain("docs.js");
});
