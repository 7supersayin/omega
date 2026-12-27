/** `/cd` stays in this chat when the start in the new folder would stop at its network rule. */
import { existsSync, readdirSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { InMemoryMemoryStore, type ModelProvider } from "@omega/core";
import { afterEach, describe, expect, it } from "vitest";
import { chatCommand } from "../chat-command.js";
import { recordDirectoryTrustDecision } from "./directory-trust.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const provider: ModelProvider = {
  id: "fixture-cd-network",
  supports: ["text"],
  generate: async () => {
    throw new Error("no model turn was expected");
  },
};

/** One chat that chooses `profile`, asks for the other folder, and then starts there with what `/cd` gave it. */
async function move(profile: string | undefined, ...args: string[]) {
  const root = await mkdtemp(path.join(tmpdir(), "omega-cd-network-"));
  roots.push(root);
  const folder = (name: string) => path.join(root, name);
  const [home, from, to] = [folder("home"), folder("from"), folder("to")];
  for (const dir of [home, from, to]) await mkdir(dir);
  const env = { PATH: process.env["PATH"], HOME: root, OMEGA_HOME: home, OMEGA_TELEMETRY: "0" };
  const profiles = {
    hosts: {
      mode: "default",
      sandboxNetwork: "allowlist",
      egressAllowlist: ["registry.example.com"],
    },
    open: { mode: "default", sandboxNetwork: "full" },
  };
  await writeFile(path.join(home, "permission-profiles.json"), JSON.stringify({ profiles }));
  for (const workspaceRoot of [from, to])
    recordDirectoryTrustDecision({ workspaceRoot, decision: "trusted", sessionId: "setup", env });
  const chat = async (workspace: string, launch: readonly string[], lines: readonly string[]) => {
    let out = "";
    const run = chatCommand([...launch], {
      stdout: { write: (text: string) => ((out += text), true) },
      stderr: { write: () => true },
      isTty: false,
      provider,
      workspace,
      env,
      memory: new InMemoryMemoryStore(),
      stdin: (async function* () {
        yield* lines;
        yield "/exit";
      })(),
    });
    return { code: await run.catch((error: unknown) => String(error)), out };
  };
  const choose = profile === undefined ? [] : [`/permission-profile use ${profile}`];
  const here = await chat(from, ["--model", "fixture", ...args], [...choose, `/cd ${to} --json`]);
  expect(here.code).toBe(0);
  const line = here.out.split("\n").find((each) => each.startsWith('{"cd":'));
  const { cd } = JSON.parse(line!) as {
    cd: { moved: boolean; reason?: string; detail?: string; relaunch?: string[] };
  };
  const there = cd.relaunch === undefined ? undefined : await chat(to, cd.relaunch.slice(2), []);
  return {
    ...cd,
    there: there?.code,
    carried: existsSync(path.join(to, ".omega")) && readdirSync(path.join(to, ".omega")).length > 0,
  };
}

describe("/cd and a network rule that no chat can start with", () => {
  it.each(["full", "off"])(
    "stays with a list of hosts and --sandbox-network %s, and says why",
    async (network) => {
      const { moved, reason, detail, carried } = await move("hosts", "--sandbox-network", network);
      expect({ moved, reason, carried }).toEqual({
        moved: false,
        reason: "network-rule",
        carried: false,
      });
      expect(detail).toBe(
        `the permission profile hosts has a list of hosts, and this chat was started with --sandbox-network ${network}, which takes none. Choose another profile with /permission-profile, or start omega chat there without that option.`,
      );
    },
    60_000,
  );

  it.each([
    [
      "the list with the option allowlist",
      "hosts",
      ["--sandbox-network", "allowlist", "--sandbox-egress-allowlist", "registry.example.com"],
    ],
    ["the list without an option", "hosts", []],
    ["another profile with the option full", "open", ["--sandbox-network", "full"]],
    ["the option full alone", undefined, ["--sandbox-network", "full"]],
  ] as const)(
    "moves with %s, and the chat starts there",
    async (_what, profile, args) => {
      expect(await move(profile, ...args)).toMatchObject({ moved: true, there: 0 });
    },
    60_000,
  );
});
