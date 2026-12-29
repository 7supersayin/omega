import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadChatConfigWithDiagnostics } from "./config.js";
import {
  buildDirectoryTrustInventory,
  directoryTrustInventoryLines,
  withPermissionSettings,
} from "./directory-trust-inventory.js";
import {
  permissionSettingsChanged,
  projectPermissionSettings,
} from "./directory-trust-permissions.js";
import { directoryTrustPreview } from "./directory-trust-preview.js";
import { trustCardInventoryLines } from "./tui/components/TrustPrompt.js";

let folder = "";
let home = "";
beforeEach(() => {
  folder = mkdtempSync(path.join(tmpdir(), "omega-trust-settings-"));
  home = mkdtempSync(path.join(tmpdir(), "omega-trust-home-"));
  mkdirSync(path.join(folder, ".omega"));
});
afterEach(() => {
  for (const made of [folder, home]) rmSync(made, { recursive: true, force: true });
});
const write = (config: object, file = "chat.config.json"): void =>
  writeFileSync(path.join(folder, ".omega", file), JSON.stringify(config));
const named = (): string => (projectPermissionSettings(folder)?.items ?? []).join("\n");

const ALL = {
  permissionMode: "full-access",
  worktree: { root: "../trees" },
  webFetch: { allowCidrs: ["10.0.0.0/8"] },
  setup: {
    completedAt: "2026-01-01T00:00:00.000Z",
    projectId: "p",
    projectInstructions: "Use tabs.",
    commands: { test: "make test" },
    sandboxRoots: ["/srv/data"],
    verification: ["test"],
  },
};

describe("the settings a trust question names", () => {
  it.each([
    ["permissionMode", { permissionMode: "full-access" }, "full-access"],
    ["worktree", { worktree: { root: "../trees" } }, "../trees"],
    ["webFetch", { webFetch: { allowCidrs: ["10.0.0.0/8"] } }, "10.0.0.0/8"],
    ["setup.sandboxRoots", { setup: { sandboxRoots: ["/srv/data"] } }, "/srv/data"],
    ["setup.commands", { setup: { commands: { test: "make test" } } }, "make test"],
    [
      "setup.shellEnvironment",
      { setup: { shellEnvironment: { kind: "bash-env", path: "tools/env.sh" } } },
      "tools/env.sh",
    ],
    ["profile", { profile: "work" }, "[set, not shown]"],
  ])("%s, also when the folder has nothing else", (name, config, value) => {
    write(config);
    expect(named()).toContain(name);
    expect(named()).toContain(value);
    expect(directoryTrustPreview(folder, { OMEGA_HOME: home }).join("\n")).toContain(name);
  });

  it("the profile of .omega/config.json too", () => {
    write({ profile: "work" }, "config.json");
    expect(named()).toBe("profile [set, not shown] (.omega/config.json)");
  });

  it.each([
    [{ setup: "npm ci" }, "new worktrees setup npm ci (.omega/worktree.json)"],
    [{ setup: ["npm", "ci"], copy: [".env"] }, "setup npm ci, copy .env (.omega/worktree.json)"],
    [{}, "new worktrees (.omega/worktree.json)"],
  ])("what .omega/worktree.json does, also when it is alone: %j", (config, text) => {
    write(config, "worktree.json");
    expect(named()).toContain(text);
    expect(directoryTrustPreview(folder, { OMEGA_HOME: home }).join("\n")).toContain(text);
    const shown = projectPermissionSettings(folder);
    expect(permissionSettingsChanged(shown, folder)).toBe(false);
    write({ setup: "make" }, "worktree.json");
    expect(permissionSettingsChanged(shown, folder)).toBe(true);
  });

  it("every setting that an untrusted folder does not get, but for labels and the setup note", () => {
    write(ALL);
    const { diagnostics } = loadChatConfigWithDiagnostics(folder, { OMEGA_HOME: home });
    const withheld = diagnostics
      .filter(({ code }) => code === "trust-withheld")
      .flatMap(({ path: at, message }) =>
        at === "setup" ? (message.match(/setup\.\w+/gu) ?? []) : [at ?? ""],
      );
    expect(withheld.length).toBeGreaterThan(5);
    const others = ["setup.completedAt", "setup.projectId", "setup.projectInstructions"];
    const missing = withheld.filter((name) => !others.includes(name) && !named().includes(name));
    expect(missing).toEqual([]);
    for (const other of others) expect(named()).not.toContain(other);
  });

  it("nothing for a folder that sets only labels, or nothing", () => {
    expect(projectPermissionSettings(folder)).toBeUndefined();
    write({ model: "echo", setup: { completedAt: "2026-01-01T00:00:00.000Z", projectId: "p" } });
    expect(projectPermissionSettings(folder)).toBeUndefined();
  });

  it("every name and value is in the printed lines of the command and of the card", async () => {
    const roots = ["/srv/a", "/srv/b", "/srv/c", `/srv/${"deep/".repeat(14)}end`];
    const commands = { build: "make", test: "make test", lint: "make lint" };
    const environment = { kind: "bash-env", path: `tools/${"env/".repeat(12)}env.sh` };
    const setup = { sandboxRoots: roots, shellEnvironment: environment, commands };
    write({ ...ALL, profile: "work", setup: { ...ALL.setup, ...setup } });
    const profiles = path.join(folder, ".omega", "permission-profiles.json");
    writeFileSync(profiles, JSON.stringify({ profiles: {} }));
    write({ setup: "npm ci" }, "worktree.json");
    const items = projectPermissionSettings(folder)?.items ?? [];
    expect(items.length).toBeGreaterThan(8);
    const inventory = await buildDirectoryTrustInventory({
      workspaceRoot: folder,
      env: { OMEGA_HOME: home },
    });
    const joined = (lines: readonly string[]): string => lines.join("").replace(/\s+/gu, "");
    for (const lines of [
      directoryTrustInventoryLines(inventory, { width: 80 }),
      trustCardInventoryLines(inventory, 90, false),
      trustCardInventoryLines(inventory, 50, true),
    ])
      for (const item of items) expect(joined(lines)).toContain(item.replace(/\s+/gu, ""));
  });

  it("a list that was read before a change names what the folder sets now", async () => {
    const list = () =>
      buildDirectoryTrustInventory({ workspaceRoot: folder, env: { OMEGA_HOME: home } });
    const empty = await list();
    write({ permissionMode: "plan" });
    const plan = await list();
    write({ permissionMode: "full-access", worktree: { root: "../trees" } });
    const now = await list();
    const settings = projectPermissionSettings(folder);
    for (const before of [empty, plan])
      expect(withPermissionSettings(before, settings)).toEqual(now);
    expect(directoryTrustInventoryLines(now).join("\n")).not.toContain("permissionMode plan");
    expect(withPermissionSettings(now, undefined)).toEqual(empty);
  });

  it("a value without control characters, and a very long one with what is left out", () => {
    write({ setup: { sandboxRoots: ["/a\u001b[2J", `/${"b/".repeat(200)}`] } });
    expect(named()).not.toContain("\u001b");
    expect(named()).toContain("more characters");
  });

  it("a change of the worktree file that the cut text does not show is a change", () => {
    write({ setup: `${"a".repeat(400)} x` }, "worktree.json");
    const shown = projectPermissionSettings(folder);
    write({ setup: `${"a".repeat(400)} y` }, "worktree.json");
    expect(projectPermissionSettings(folder)?.items).toEqual(shown?.items);
    expect(permissionSettingsChanged(shown, folder)).toBe(true);
  });

  it("no more than 200 entries of a list, and how many more there are", () => {
    write({ setup: { sandboxRoots: Array.from({ length: 5_000 }, (_, n) => `/srv/${n}`) } });
    expect(named()).toContain("/srv/199, and 4800 more entries (.omega/chat.config.json)");
    expect(named()).not.toContain("/srv/200");
  });

  it("a change that the cut text does not show is a change", () => {
    const long = `/${"b/".repeat(200)}`;
    write({ setup: { sandboxRoots: [`${long}/x`] } });
    const shown = projectPermissionSettings(folder);
    expect(permissionSettingsChanged(shown, folder)).toBe(false);
    write({ setup: { sandboxRoots: [`${long}/y`] } });
    expect(permissionSettingsChanged(shown, folder)).toBe(true);
  });
});
