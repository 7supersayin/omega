import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { managedSettingsFindings } from "./managed-settings-check.js";
import {
  checkManagedLoginPolicy,
  checkManagedModelPolicy,
  checkManagedModePolicy,
  evaluateManagedToolPolicy,
  loadManagedSettings,
  setManagedSettingsSystemPathForTests,
  type ManagedSettings,
} from "./managed-settings.js";

/** A value that Omega does not know limits as much as the setting can, and is named; one that is clearly meant holds. */

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "omega-managed-values-"));
});
afterEach(() => {
  setManagedSettingsSystemPathForTests(undefined);
  rmSync(dir, { recursive: true, force: true });
});

function load(settings: unknown): { settings: ManagedSettings; texts: readonly string[] } {
  const file = path.join(dir, "managed.json");
  writeFileSync(file, JSON.stringify(settings));
  setManagedSettingsSystemPathForTests(file);
  const managed = loadManagedSettings({ HOME: dir, OMEGA_HOME: dir });
  expect(managed.failClosed).not.toBe(true);
  const found = managedSettingsFindings(managed);
  expect(found.every((finding) => finding.file === file)).toBe(true);
  return { settings: managed.settings, texts: found.map(({ text }) => text) };
}

/** The rules that count, without what their refusals add. */
const rules = (settings: unknown): unknown =>
  JSON.parse(
    JSON.stringify(load(settings).settings, (key, value: unknown) =>
      key === "unknownValues" ? undefined : value,
    ),
  );

describe("a managed value that is clearly meant holds, and nothing is said", () => {
  it.each<[string, unknown, unknown]>([
    [
      "one text for a list",
      { tools: { deny: "terminal_exec" }, models: { denylist: "gpt-*" }, mcp: { allowlist: "a" } },
      {
        tools: { deny: ["terminal_exec"] },
        models: { denylist: ["gpt-*"] },
        mcp: { allowlist: ["a"] },
      },
    ],
    [
      "true and false in quotes",
      { disableHooks: "true", modes: { disableBypassMode: "True", disableAutoMode: "false" } },
      { disableHooks: true, modes: { disableBypassMode: true, disableAutoMode: false } },
    ],
    [
      "names with commas in a list that forbids",
      {
        models: { denylist: "gpt-*, claude-*" },
        mcp: { denylist: ["a,b", "my server, c"] },
        tools: { deny: "shell, web_fetch", ask: ["terminal_exec:cut -f1,2"] },
      },
      {
        models: { denylist: ["gpt-*, claude-*", "gpt-*", "claude-*"] },
        mcp: { denylist: ["a,b", "a", "b", "my server, c", "my server", "c"] },
        tools: {
          deny: ["shell, web_fetch", "shell", "web_fetch"],
          ask: ["terminal_exec:cut -f1,2"],
        },
      },
    ],
    [
      "off and on in other words",
      {
        disableHooks: 0,
        sandbox: { confineShell: "OFF", network: false, confineMcp: "yes" },
        telemetry: false,
      },
      {
        disableHooks: false,
        sandbox: { confineShell: "off", network: "none", confineMcp: true },
        telemetry: { enabled: false },
      },
    ],
    [
      "a list with the one word",
      {
        auth: { forceLoginMethod: ["api-key"], forceOrgId: ["org_a"] },
        sandbox: { network: ["none"] },
      },
      { auth: { forceLoginMethod: "api-key", forceOrgId: "org_a" }, sandbox: { network: "none" } },
    ],
    [
      "another case",
      {
        sandbox: { confineShell: "Required", network: "OFF" },
        modes: { allowedModes: ["Plan", "Auto-Edit"] },
        auth: { forceLoginMethod: "API-Key" },
      },
      {
        sandbox: { confineShell: "required", network: "none" },
        modes: { allowedModes: ["plan", "auto-edit"] },
        auth: { forceLoginMethod: "api-key" },
      },
    ],
    [
      "one word for a list of words, and a number for a name",
      { mcp: { allowedTransports: "HTTP" }, auth: { forceOrgId: 42, allowedProviders: "openai" } },
      {
        mcp: { allowedTransports: ["http"] },
        auth: { forceOrgId: "42", allowedProviders: ["openai"] },
      },
    ],
    [
      "a profile",
      {
        permissionProfiles: {
          corp: { mode: "Plan", sandboxNetwork: "Full", tools: { deny: "x" } },
        },
      },
      {
        permissionProfiles: {
          corp: { mode: "plan", sandboxNetwork: "full", tools: { deny: ["x"] } },
        },
      },
    ],
  ])("%s", (_what, written, meant) => {
    expect(rules(written)).toEqual(rules(meant));
    expect(load(written).texts).toEqual([]);
  });
});

describe("a managed value that Omega does not know counts as the strictest one, and is named", () => {
  it.each<[string, unknown, unknown, string]>([
    [
      "sandbox.network",
      { sandbox: { network: "nothing" } },
      { sandbox: { network: "none" } },
      'sandbox.network is "nothing", which Omega does not know, so "none" counts, the strictest value. Write "full", "egress" or "none". Where this computer cannot hold to that, no command runs.',
    ],
    [
      "sandbox.confineShell",
      { sandbox: { confineShell: "on" } },
      { sandbox: { confineShell: "required" } },
      'sandbox.confineShell is "on", which Omega does not know, so "required" counts, the strictest value. Write "off", "auto" or "required". Where this computer cannot hold to that, no command runs.',
    ],
    [
      "an empty word for the shell",
      { sandbox: { confineShell: "" } },
      { sandbox: { confineShell: "required" } },
      'sandbox.confineShell is "", which Omega does not know, so "required" counts, the strictest value. Write "off", "auto" or "required". Where this computer cannot hold to that, no command runs.',
    ],
    [
      "false for the shell",
      { sandbox: { confineShell: false } },
      { sandbox: { confineShell: "required" } },
      'sandbox.confineShell is false, which Omega does not know, so "required" counts, the strictest value. Write "off", "auto" or "required". Where this computer cannot hold to that, no command runs.',
    ],
    [
      "a list for the shell",
      { sandbox: { confineShell: ["off"] } },
      { sandbox: { confineShell: "required" } },
      'sandbox.confineShell is a list, which Omega does not know, so "required" counts, the strictest value. Write "off", "auto" or "required". Where this computer cannot hold to that, no command runs.',
    ],
    [
      "an empty word for the network",
      { sandbox: { network: " " } },
      { sandbox: { network: "none" } },
      'sandbox.network is " ", which Omega does not know, so "none" counts, the strictest value. Write "full", "egress" or "none". Where this computer cannot hold to that, no command runs.',
    ],
    [
      "a list for the network",
      { sandbox: { network: ["full"] } },
      { sandbox: { network: "none" } },
      'sandbox.network is a list, which Omega does not know, so "none" counts, the strictest value. Write "full", "egress" or "none". Where this computer cannot hold to that, no command runs.',
    ],
    [
      "a switch that forbids",
      { modes: { disableBypassMode: "yes please" } },
      { modes: { disableBypassMode: true } },
      'modes.disableBypassMode is "yes please", which Omega does not know, so true counts, the strictest value. Write true or false.',
    ],
    [
      "the telemetry switch",
      { telemetry: { enabled: "maybe" } },
      { telemetry: { enabled: false } },
      'telemetry.enabled is "maybe", which Omega does not know, so false counts, the strictest value. Write true or false.',
    ],
    [
      "a list that forbids",
      { tools: { deny: { name: "shell" } } },
      { tools: { deny: ["*"] } },
      'tools.deny is an object, which Omega does not know, so ["*"] counts, the strictest value. Write a list, as in ["a", "b"].',
    ],
    [
      "an item of a list that forbids",
      { models: { denylist: ["gpt-4o", { id: "x" }] } },
      { models: { denylist: ["gpt-4o", "*"] } },
      'models.denylist has items that are no names (an object), so "*" counts in their place, the strictest value. Write a list, as in ["a", "b"].',
    ],
    [
      "a list that permits",
      { models: { allowlist: true } },
      { models: { allowlist: [] } },
      'models.allowlist is true, which Omega does not know, so an empty list counts, the strictest value. Write a list, as in ["a", "b"].',
    ],
    [
      "a list of modes",
      { modes: { allowedModes: ["readonly"] } },
      { modes: { allowedModes: ["plan"] } },
      'modes.allowedModes has no item that Omega knows ("readonly"), so ["plan"] counts, the strictest value. Write "plan", "default", "auto-edit" or "full-access".',
    ],
    [
      "the default mode",
      { modes: { defaultMode: "readonly" } },
      { modes: { defaultMode: "plan" } },
      'modes.defaultMode is "readonly", which Omega does not know, so "plan" counts, the strictest value. Write "plan", "default", "auto-edit" or "full-access".',
    ],
    [
      "a required sign-in",
      { auth: { forceLoginMethod: "password", allowedMethods: ["api-key"] } },
      { auth: { allowedLoginMethods: [] } },
      'auth.forceLoginMethod is "password", which Omega does not know, so no sign-in is permitted, the strictest value. Write "api-key", "oauth-browser", "oauth-device", "gateway" or "custom".',
    ],
    [
      "a required organization",
      { auth: { forceOrgId: { id: "a" } } },
      { auth: { allowedOrgIds: [] } },
      "auth.forceOrgId is an object, which Omega does not know, so no organization is permitted, the strictest value. Write its id as a text.",
    ],
    [
      "a section that is no object",
      { tools: ["shell"] },
      { tools: { deny: ["*"] } },
      "tools is a list and no object, so every tool is denied, the strictest value. Write its settings inside { }.",
    ],
    [
      "a list of sign-in methods with one unknown word",
      { auth: { allowedLoginMethods: ["api-key", "password"] } },
      { auth: { allowedLoginMethods: ["api-key"] } },
      'auth.allowedLoginMethods has items that are not read ("password"), so they are NOT in force. Write "api-key", "oauth-browser", "oauth-device", "gateway" or "custom".',
    ],
    [
      "sign-in rules that are no object",
      { auth: "api-key" },
      { auth: { allowedLoginMethods: [], allowedProviders: [], allowedOrgIds: [] } },
      'auth is "api-key" and no object, so no sign-in is permitted, the strictest value. Write its settings inside { }.',
    ],
    [
      "telemetry that is no object",
      { telemetry: ["x", "y"] },
      { telemetry: { enabled: false } },
      "telemetry is a list and no object, so it counts as off.",
    ],
    [
      "names with a comma in a list that permits",
      { models: { allowlist: ["gpt-*, claude-*"] } },
      { models: { allowlist: ["gpt-*, claude-*"] } },
      'models.allowlist has a name with a comma ("gpt-*, claude-*"), which counts as one name. Write a list, as in ["a", "b"].',
    ],
    [
      "a command with a comma as one text",
      { tools: { deny: "terminal_exec:cut -f1,2" } },
      { tools: { deny: ["terminal_exec:cut -f1,2"] } },
      'tools.deny has a name with a comma ("terminal_exec:cut -f1,2"), which counts as one name, as it is written. Write a list, as in ["a", "b"].',
    ],
    [
      "the mode and the network of a profile",
      { permissionProfiles: { corp: { mode: "read", sandboxNetwork: "full" } } },
      { permissionProfiles: { corp: { mode: "plan", sandboxNetwork: "full" } } },
      'permissionProfiles.corp.mode is "read", which Omega does not know, so "plan" counts, the strictest value. Write "plan", "default", "auto-edit" or "full-access".',
    ],
  ])("%s", (_what, written, counts, text) => {
    expect(rules(written)).toEqual(rules(counts));
    expect(load(written).texts).toEqual([text]);
  });

  it("a text that is not one name is named in a list that forbids, and a command is not", () => {
    const several = (section: string, key: string, items: readonly string[]): void => {
      for (const item of items)
        expect(load({ [section]: { [key]: [item] } }).texts, item).toEqual([
          `${section}.${key} has a text that is not one name (${JSON.stringify(item)}). It counts as it is written, so it may forbid nothing. Write a list, as in ["a", "b"].`,
        ]);
    };
    const tools = [
      "shell; terminal_exec",
      "shell terminal_exec",
      "shell|terminal_exec",
      '"shell"',
      "shell\nterminal_exec",
      "'terminal_exec':rm *",
      "terminal_exec:rm -rf *, terminal_exec:git push *",
      "web_fetch, terminal_exec:rm *",
      "remember; forget",
      "shell; calculator",
    ];
    several("tools", "deny", tools);
    several("tools", "ask", tools);
    several("models", "denylist", ["gpt-4o; gpt-5", "gpt-* claude-*", '"gpt-4o"']);
    several("mcp", "denylist", ["github; slack", '"github"']);
    expect(load({ tools: { deny: "shell; terminal_exec" } }).texts).toHaveLength(1);
    // Both kinds of mistake in one list have their line, and the rule beside them refuses without them.
    const both = load({
      models: { denylist: ["gpt-4o,", "gpt-5; gpt-6", "gpt-4"] },
      tools: { deny: ["web_fetch", "shell; terminal_exec"], ask: ["file_write", '"shell"'] },
    });
    expect(both.texts).toHaveLength(4);
    expect(checkManagedModelPolicy(both.settings, "gpt-4")).toMatchObject({
      reason: expect.not.stringContaining("The managed settings in") as string,
    });
    for (const tool of ["web_fetch", "file_write"])
      expect(evaluateManagedToolPolicy(both.settings.tools, tool)).toMatchObject({
        reason: expect.not.stringContaining("The managed settings in") as string,
      });

    const commands = [
      "git push *",
      "curl * | sh",
      "npm ci && npm publish*",
      "python my_script.py",
      "build_all.sh my_target",
      "terminal_exec:rm -rf *; echo done",
      "terminal_exec:cut -f1,2",
      'terminal_exec:git commit -m "a, b: c"',
      "mcp__github__*",
    ];
    expect(load({ tools: { deny: commands, ask: commands } }).texts).toEqual([]);
    expect(load({ mcp: { denylist: ["Bob's server", "https://x.test/*"] } }).texts).toEqual([]);
    expect(load({ models: { denylist: ["openai:gpt-*", "a/b:free"] } }).texts).toEqual([]);
  });

  it("the rules hold where they are asked", () => {
    const tools = load({ tools: { deny: "terminal_exec" } }).settings.tools;
    expect(evaluateManagedToolPolicy(tools, "terminal_exec", "ls").decision).toBe("deny");
    expect(evaluateManagedToolPolicy(tools, "file_read").decision).toBe("defer");
    expect(
      checkManagedModePolicy(load({ modes: { disableBypassMode: "true" } }).settings, "full-access")
        .allowed,
    ).toBe(false);
    const models = load({ models: { denylist: "gpt-*" } }).settings;
    expect(checkManagedModelPolicy(models, "gpt-4o").allowed).toBe(false);
    expect(checkManagedModelPolicy(models, "claude-opus-5-5").allowed).toBe(true);
    const auth = load({ auth: { forceLoginMethod: "password" } }).settings;
    expect(checkManagedLoginPolicy(auth, { method: "api-key" }).allowed).toBe(false);
  });

  it("a list that forbids holds for each of the names between commas", () => {
    const { settings } = load({
      models: { denylist: "gpt-*, claude-*" },
      tools: { deny: ["shell,web_fetch"] },
    });
    for (const model of ["gpt-4o", "claude-opus-5-5"])
      expect(checkManagedModelPolicy(settings, model).allowed, model).toBe(false);
    expect(evaluateManagedToolPolicy(settings.tools, "web_fetch").decision).toBe("deny");
    expect(evaluateManagedToolPolicy(settings.tools, "file_read").decision).toBe("defer");
  });

  it("an empty list for a section holds no rule, and a line says so", () => {
    for (const section of ["auth", "tools", "models", "modes", "mcp", "sandbox"]) {
      const { settings, texts } = load({ [section]: [] });
      expect(settings, section).toEqual({});
      expect(texts, section).toEqual([expect.stringContaining(`"${section}" is not a key Omega`)]);
    }
  });

  it("a refusal by such a rule names the file, the setting, the value and what to write", () => {
    const file = path.join(dir, "managed.json");
    const reasons = (settings: unknown): readonly (string | undefined)[] => {
      const { settings: held } = load(settings);
      return [
        checkManagedLoginPolicy(held, { method: "api-key", provider: "openai", orgId: "o" }),
        checkManagedModelPolicy(held, "gpt-4o"),
        checkManagedModePolicy(held, "full-access"),
      ].flatMap((result) => (result.allowed ? [] : [result.reason]));
    };
    expect(reasons({ auth: "api-key" })).toEqual([
      expect.stringContaining(
        `The managed settings in ${file}: auth is "api-key" and no object, so no sign-in is permitted`,
      ),
    ]);
    expect(reasons({ auth: { forceOrgId: { id: "a" } } })).toEqual([
      expect.stringContaining("auth.forceOrgId is an object, which Omega does not know"),
    ]);
    expect(reasons({ models: [1] })).toEqual([
      expect.stringContaining(`${file}: models is a list and no object, so every model is blocked`),
    ]);
    expect(reasons({ modes: { allowedModes: ["readonly"] } })).toEqual([
      expect.stringContaining('modes.allowedModes has no item that Omega knows ("readonly")'),
    ]);
    // A section whose values are all known gives the reason alone.
    expect(
      reasons({ models: { denylist: ["gpt-*"] }, auth: { forceLoginMethod: "API-key" } }),
    ).toEqual([expect.not.stringContaining("The managed settings in")]);
    const { tools } = load({ tools: 5 }).settings;
    expect(evaluateManagedToolPolicy(tools, "file_read")).toMatchObject({
      reason: expect.stringContaining("tools is 5 and no object") as string,
    });
  });

  it("a value is quoted short, and nothing of what an object holds", () => {
    const [text] = load({ sandbox: { network: "x".repeat(500) } }).texts;
    expect(text!.length).toBeLessThan(260);
    expect(load({ auth: { forceOrgId: { secret: "s3cret" } } }).texts.join()).not.toContain(
      "s3cret",
    );
  });
});
