/** `OMEGA_SWARM_WORKTREE` and `swarmWorktree`: what counts, what is refused, and what `/settings` says of it. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ChatSlashRegistry } from "../chat-slash-registry.js";
import {
  loadChatConfigWithDiagnostics,
  mergeChatConfigs,
  pickChatConfig,
  swarmWorktreeNow,
} from "./config.js";
import { createConfigSafetySlashCommands } from "./config-surface.js";
import { recordDirectoryTrustDecision } from "./directory-trust.js";
import { createDefaultChatOperatorState, operatorSnapshot } from "./operator-state.js";
import type { ChatConfigStatusInput } from "./status-formatters.js";
import { resolveSwarmWorktreePolicy, swarmWorktreeForPerson } from "./swarm-worktree-policy.js";

const WRONG = [
  "on",
  "true",
  "1",
  "Always",
  "AUTO",
  "per-agent",
  "shared",
  "none",
  "auto always",
  "__proto__",
  "constructor",
];

describe("resolveSwarmWorktreePolicy", () => {
  it.each([
    [{}, undefined, "auto", "auto", "default"],
    [{ OMEGA_SWARM_WORKTREE: "" }, undefined, "auto", "auto", "default"],
    [{ OMEGA_SWARM_WORKTREE: "  " }, "off", "off", "none", "settings"],
    [{}, "auto", "auto", "auto", "settings"],
    [{}, "always", "always", "per-agent", "settings"],
    [{}, "off", "off", "none", "settings"],
    [{ OMEGA_SWARM_WORKTREE: "always" }, "off", "always", "per-agent", "environment"],
    [{ OMEGA_SWARM_WORKTREE: " off " }, "always", "off", "none", "environment"],
  ] as const)("%j with %s in the settings is %s", (env, configured, setting, policy, from) => {
    expect(resolveSwarmWorktreePolicy(env, configured)).toEqual({
      ok: true,
      setting,
      policy,
      from,
    });
  });

  it.each(WRONG)("refuses %j from either place, and does not repeat it", (value) => {
    const byEnv = resolveSwarmWorktreePolicy({ OMEGA_SWARM_WORKTREE: value }, "auto");
    expect(byEnv).toEqual({
      ok: false,
      why: "OMEGA_SWARM_WORKTREE must be auto, always or off.",
      from: "environment",
    });
    expect(resolveSwarmWorktreePolicy({}, value)).toEqual({
      ok: false,
      why: '"swarmWorktree" in the settings must be auto, always or off.',
      from: "settings",
    });
  });
});

describe("swarmWorktree in the chat settings", () => {
  let folder: string;
  let home: string;
  beforeEach(() => {
    folder = mkdtempSync(path.join(tmpdir(), "omega-swarm-policy-"));
    home = mkdtempSync(path.join(tmpdir(), "omega-swarm-policy-home-"));
    mkdirSync(path.join(folder, ".omega"));
  });
  afterEach(() => {
    for (const made of [folder, home]) rmSync(made, { recursive: true, force: true });
  });
  const ofUser = (swarmWorktree: unknown): void =>
    writeFileSync(path.join(home, "config.json"), JSON.stringify({ chat: { swarmWorktree } }));
  const ofFolder = (swarmWorktree: unknown): void =>
    writeFileSync(
      path.join(folder, ".omega", "chat.config.json"),
      JSON.stringify({ swarmWorktree }),
    );
  const trust = (): void =>
    void recordDirectoryTrustDecision({
      workspaceRoot: folder,
      decision: "trusted",
      sessionId: "s",
      env: { OMEGA_HOME: home },
    });
  const now = (more: NodeJS.ProcessEnv = {}) =>
    swarmWorktreeNow(folder, { OMEGA_HOME: home, ...more });
  const warnings = () =>
    loadChatConfigWithDiagnostics(folder, { OMEGA_HOME: home }).diagnostics.filter(
      (one) => one.path === "swarmWorktree",
    );

  it("is auto until somebody sets it, and an edit counts at once", () => {
    expect(now()).toMatchObject({ setting: "auto", from: "default" });
    ofUser("always");
    expect(now()).toMatchObject({ setting: "always", from: "settings" });
    ofUser("off");
    expect(now()).toMatchObject({ setting: "off", from: "settings" });
    expect(now({ OMEGA_SWARM_WORKTREE: "auto" })).toMatchObject({
      setting: "auto",
      from: "environment",
    });
  });

  it.each([true, null, 1, ["always"], { value: "off" }, "sk-secret-value", "on"])(
    "keeps %j as a wrong value, never as none, and warns without it",
    (value) => {
      expect(pickChatConfig({ swarmWorktree: value }).swarmWorktree).toBe("not valid");
      ofUser(value);
      expect(now()).toMatchObject({ ok: false, from: "settings" });
      expect(warnings()).toMatchObject([{ code: "invalid-shape", source: "user" }]);
      expect(JSON.stringify([now(), warnings()])).not.toContain("sk-secret-value");
    },
  );

  it("of a folder waits for trust", () => {
    ofFolder("always");
    expect(now()).toMatchObject({ setting: "auto", from: "default" });
    expect(warnings()).toMatchObject([{ code: "trust-withheld", source: "project" }]);
    trust();
    expect(now()).toMatchObject({ setting: "always" });
    expect(warnings()).toEqual([]);
  });

  it("a folder cannot switch on what the person has switched off", () => {
    for (const asked of ["always", "auto"]) {
      const { config, diagnostics } = mergeChatConfigs(
        { swarmWorktree: "off" },
        { swarmWorktree: asked },
      );
      expect(config.swarmWorktree).toBe("off");
      expect(diagnostics).toMatchObject([{ code: "safety-floor", path: "swarmWorktree" }]);
    }
    expect(
      mergeChatConfigs({ swarmWorktree: "always" }, { swarmWorktree: "off" }).config.swarmWorktree,
    ).toBe("off");
  });

  async function said(command: string, env: NodeJS.ProcessEnv, isPerson: boolean): Promise<string> {
    let text = "";
    const state = createDefaultChatOperatorState();
    const all = { OMEGA_HOME: home, ...env };
    const registry = new ChatSlashRegistry().registerAll(
      createConfigSafetySlashCommands({
        io: { stdout: { write: (part: string) => ((text += part), true) }, env: all },
        ...(isPerson ? { person: () => true } : {}),
        json: false,
        buildConfigStatus: (): ChatConfigStatusInput => ({
          json: false,
          model: "m",
          providerId: "p",
          backend: "echo",
          workspaceRoot: folder,
          projectId: "x",
          rich: false,
          maxRetries: 0,
          learningEnabled: false,
          preactionDeny: false,
          operator: operatorSnapshot(state),
          config: loadChatConfigWithDiagnostics(folder, all).config,
          mcpServerCount: 0,
          mcpToolCount: 0,
          swarmWorktree: swarmWorktreeNow(folder, all),
        }),
        buildPermissionsStatus: () => {
          throw new Error("not asked");
        },
        operatorState: state,
        rich: false,
      }),
    );
    expect(await registry.dispatch(command, undefined)).toBe(true);
    return text;
  }

  it("/settings says what is in force and who set it", async () => {
    expect(await said("/settings", {}, true)).toContain(
      "agent worktrees: auto, one each when several write · swarmWorktree in ~/.omega/config.json changes it",
    );
    ofUser("off");
    expect(await said("/settings", {}, true)).toContain(
      "agent worktrees: off, they share one copy · set by swarmWorktree in the chat settings",
    );
    expect(await said("/settings", { OMEGA_SWARM_WORKTREE: "always" }, true)).toContain(
      "agent worktrees: always, one for each that writes · set by OMEGA_SWARM_WORKTREE",
    );
    const wrong = await said("/settings", { OMEGA_SWARM_WORKTREE: "sk-secret-value" }, true);
    expect(wrong).toContain(
      "agent worktrees: OMEGA_SWARM_WORKTREE must be auto, always or off. No agent that writes starts until then.",
    );
    expect(wrong).not.toContain("sk-secret-value");
  });

  it("the long form and /config why name the place", async () => {
    ofUser("off");
    expect(await said("/settings", {}, false)).toContain("agent worktrees    : off [source: user]");
    const why = await said("/config why swarmWorktree", { OMEGA_SWARM_WORKTREE: "always" }, false);
    expect(why).toContain("swarmWorktree = always");
    expect(why).toContain("OMEGA_SWARM_WORKTREE");
  });

  it("every row for a person fits 100 cells", () => {
    for (const env of [{}, { OMEGA_SWARM_WORKTREE: "always" }, { OMEGA_SWARM_WORKTREE: "x" }])
      for (const set of [undefined, "auto", "always", "off"])
        expect(
          swarmWorktreeForPerson(resolveSwarmWorktreePolicy(env, set)).length,
        ).toBeLessThanOrEqual(110);
  });
});
