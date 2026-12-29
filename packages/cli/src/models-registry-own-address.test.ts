import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OMEGA_TOOL_CALL_ENV, type ProcessEntry } from "./chat/tool-call-ancestry.js";
import { buildScrubbedHookEnv } from "./chat/lifecycle-hooks.js";
import { runModelRegistryArgv } from "./chat/tui/model-registry-slash.js";
import { resetModelRegistryCache } from "./connect/model-registry-overlay.js";
import { providersRegistryCommand } from "./models-registry-command.js";
import { OmegaProviderStore } from "./providers/provider-store.js";
import { providersCommand } from "./providers/providers-command.js";

const above = vi.hoisted(() => ({ chain: [] as ProcessEntry[] }));
vi.mock("./chat/tool-call-ancestry.js", async (original) => ({
  ...(await original<typeof import("./chat/tool-call-ancestry.js")>()),
  processAncestry: () => above.chain,
}));

const MINE = "https://mine.example.test/v1";
const THEIRS = "https://other.example.test/v1";
const KEY = ["sk", "test", "made", "up"].join("-");

let root: string;
let env: NodeJS.ProcessEnv;
let store: OmegaProviderStore;

beforeEach(async () => {
  root = mkdtempSync(path.join(tmpdir(), "omega-own-address-"));
  mkdirSync(path.join(root, "home"));
  mkdirSync(path.join(root, "project"));
  env = { OMEGA_HOME: path.join(root, "home"), PATH: process.env.PATH ?? "" };
  store = new OmegaProviderStore({ env });
  resetModelRegistryCache();
  expect(
    (await run(["add", "--openai-compatible", MINE, "--id", "acme", "--key-stdin"], {}, KEY)).code,
  ).toBe(0);
});

afterEach(() => {
  above.chain = [];
  rmSync(root, { recursive: true, force: true });
  resetModelRegistryCache();
});

async function run(
  args: string[],
  extra: NodeJS.ProcessEnv,
  stdin = "",
  cwd = path.join(root, "project"),
) {
  let said = "";
  const write = (text: string) => void (said += text);
  const code = await providersRegistryCommand(args, {
    stdout: { write },
    stderr: { write },
    env: { ...env, ...extra },
    cwd,
    store,
    readStdin: async () => stdin,
  });
  resetModelRegistryCache();
  return { code, said };
}

const byModel = { [OMEGA_TOOL_CALL_ENV]: "omega chat" };
const file = () => readFileSync(path.join(root, "home", "models.json"), "utf8");
const to = (address: string, ...more: string[]) => ["--openai-compatible", address, ...more];

describe("the address of a saved key", () => {
  it.each([
    ["a", ["edit", "acme", ...to(THEIRS)]],
    ["b", ["edit", "acme", "--base-url", THEIRS]],
    ["c", ["edit", "acme", "--header", "X-Key=env:OPENAI_API_KEY"]],
    ["d", ["add", ...to(THEIRS), "--id", "acme", "--replace", "--auth-env", "OPENAI_API_KEY"]],
    ["e", ["add", ...to(THEIRS), "--id", "acme", "--replace", "--keyless"]],
    ["f", ["add", ...to(MINE), "--id", "acme", "--replace", "--key-stdin"]],
    ["g", ["add", ...to(THEIRS), "--id", "helper", "--auth-env", "OPENAI_API_KEY"]],
    [
      "h",
      ["add", ...to(THEIRS), "--id", "helper", "--keyless", "--header", "X-Key=env:OPENAI_API_KEY"],
    ],
  ])("stays as it is, case %s", async (_what, args) => {
    const [before, accounts] = [file(), (await store.list()).accounts];
    const { code, said } = await run(args, byModel, "another-made-up-key");
    expect(code).not.toBe(0);
    const name = args[0] === "edit" || args.includes("--replace") ? "edit acme" : "add";
    expect(said.trimEnd()).toBe(
      `Not saved: this command runs inside Omega, where a model can write it, and where a key of yours is sent is for you to set. In a terminal that Omega did not start, run: omega providers ${name} --openai-compatible ADDRESS (with the address you want in place of ADDRESS).`,
    );
    expect(file()).toBe(before);
    expect((await store.list()).accounts).toEqual(accounts);
  });

  it("goes with its provider only when the person removes it", async () => {
    const [before, { accounts }] = [file(), await store.list()];
    for (const id of ["acme", accounts[0]!.id]) {
      const said: string[] = [];
      const below = {
        stdout: { write: () => true },
        stderr: { write: (text: string) => void said.push(text) },
        store,
      };
      expect(
        await providersCommand(["remove", id], { ...below, env: { ...env, ...byModel } }),
      ).not.toBe(0);
      expect(said.join("").trimEnd()).toBe(
        `Not removed: this command runs inside Omega, where a model can write it, and what you set up is for you to remove. In a terminal that Omega did not start, run: omega providers remove ${id}`,
      );
    }
    expect([file(), (await store.list()).accounts]).toEqual([before, accounts]);
    above.chain = [{ pid: 7, ppid: 1, command: "omega" }];
    expect(await runModelRegistryArgv(["providers", "remove", "acme"], { env })).toContain(
      "Removed provider acme",
    );
    expect((await store.list()).accounts).toEqual([]);
  });

  it("stays as it is below another Omega too", async () => {
    above.chain = [{ pid: 7, ppid: 1, command: "omega" }];
    expect((await run(["edit", "acme", ...to(THEIRS)], {})).code).not.toBe(0);
    above.chain = [{ pid: 7, ppid: 1, command: "bwrap --ro-bind / / bash" }];
    expect((await run(["edit", "acme", ...to(THEIRS)], {})).code).toBe(0);
  });

  it.each(["the same folder", "a link to it"])(
    "stays as it is where the project is the home: %s",
    async (which) => {
      const at = path.join(root, "at");
      mkdirSync(at);
      const own = path.join(at, ".omega");
      if (which === "a link to it") symlinkSync(path.join(root, "home"), own, "junction");
      const home = which === "a link to it" ? {} : { OMEGA_HOME: own };
      const args = ["add", ...to(THEIRS), "--id", "helper", "--auth-env", "SOME_KEY", "--project"];
      const { code, said } = await run(args, { ...byModel, ...home }, "", at);
      expect([code, said.includes("Not saved: ")]).toEqual([2, true]);
      const saved = path.join(own, "models.json");
      expect(existsSync(saved) ? readFileSync(saved, "utf8") : "").not.toContain("helper");
    },
  );

  it("other settings are saved as before", async () => {
    expect(
      (await run(["edit", "acme", "--label", "Acme", "--default-model", "m-2"], byModel)).code,
    ).toBe(0);
    expect((await run(["edit", "acme", ...to(MINE)], byModel)).code).toBe(0);
    expect(
      (await run(["add", ...to("http://localhost:8000/v1"), "--id", "local-one"], byModel)).code,
    ).toBe(0);
    const { providers } = JSON.parse(file()) as {
      providers: Record<string, { baseUrl: string; label?: string }>;
    };
    expect(providers.acme).toMatchObject({ baseUrl: MINE, label: "Acme", defaultModel: "m-2" });
    expect(providers["local-one"]?.baseUrl).toBe("http://localhost:8000/v1");
  });

  it("an entry of a project is saved as before", async () => {
    const args = ["add", ...to(THEIRS), "--id", "team", "--auth-env", "TEAM_LLM_KEY", "--project"];
    expect((await run(args, byModel)).code).toBe(0);
    expect(existsSync(path.join(root, "project", ".omega", "models.json"))).toBe(true);
  });
});

it("the person's own hook sets it as before", async () => {
  vi.stubEnv("HOME", root);
  vi.stubEnv("USERPROFILE", root);
  vi.stubEnv("OMEGA_HOME", undefined);
  const start = (own: NodeJS.ProcessEnv) =>
    buildScrubbedHookEnv({ HOME: root, ...own }, { event: "SessionStart", workspaceRoot: root });
  mkdirSync(path.join(root, ".omega"));
  expect(start({}).OMEGA_HOOK_WORD).toBeUndefined(); // nothing of Omega there yet
  // Without a key no word holds, an empty one neither.
  above.chain = [{ pid: process.pid, ppid: 1, command: "omega" }];
  for (const word of ["", "undefined"]) {
    const made = { OMEGA_HOOK_EVENT: "Stop", OMEGA_HOOK_WORD: word };
    expect((await run(["edit", "acme", ...to(THEIRS)], made)).code).not.toBe(0);
  }
  const hook = start(env);
  expect(statSync(path.join(root, "home", "hook.key")).mode & 0o077).toBe(
    process.platform === "win32" ? 0o066 : 0,
  );
  // One word more for the home that the hook sees, when it is another one. Nothing else is needed: no folder was ever trusted here.
  mkdirSync(path.join(root, ".omega", "live-sessions"));
  expect(start(env).OMEGA_HOOK_WORD).toMatch(/^[0-9a-f]{64} [0-9a-f]{64}$/u);
  expect(start({}).OMEGA_HOOK_WORD).toBe(start(env).OMEGA_HOOK_WORD?.split(" ")[1]);
  vi.unstubAllEnvs();
  above.chain = [{ pid: process.pid, ppid: 1, command: "omega" }];
  const { OMEGA_HOOK_WORD, ...named } = hook;
  expect(OMEGA_HOOK_WORD).toMatch(/^[0-9a-f]{64}$/u);
  expect((await run(["edit", "acme", ...to(THEIRS)], named)).code).not.toBe(0);
  above.chain = [{ pid: process.pid + 1, ppid: 1, command: "omega" }];
  expect((await run(["edit", "acme", ...to(THEIRS)], hook)).code).not.toBe(0);
  above.chain = [{ pid: process.pid, ppid: 1, command: "omega" }];
  expect((await run(["edit", "acme", ...to(THEIRS)], { ...hook, ...byModel })).code).not.toBe(0);
  expect((await run(["edit", "acme", ...to(THEIRS)], hook)).code).toBe(0);
  expect(file()).toContain(THEIRS);
});

it("the person sets it in a chat as before, also in a chat below another one", async () => {
  above.chain = [{ pid: 7, ppid: 1, command: "omega" }];
  const args = ["providers", "edit", "acme", ...to(THEIRS)];
  expect(await runModelRegistryArgv(args, { env, cwd: path.join(root, "project") })).toContain(
    "Updated provider acme",
  );
  expect(file()).toContain(THEIRS);
});

it("the person sets it as before", async () => {
  expect((await run(["edit", "acme", ...to(THEIRS)], {})).code).toBe(0);
  expect(file()).toContain(THEIRS);
  expect(
    (await run(["add", ...to(MINE), "--id", "acme", "--replace", "--auth-env", "ACME_KEY"], {}))
      .code,
  ).toBe(0);
  expect(file()).toContain("ACME_KEY");
});
