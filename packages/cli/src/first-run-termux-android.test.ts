import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { firstRunCommand } from "./first-run-command.js";
import { initCommand } from "./init-command.js";
import type { SandboxNetworkNoneHostInput } from "@omega/core";

const android = {
  platform: "android",
  env: { TERMUX_VERSION: "0.118", PREFIX: "/data/data/com.termux/files/usr" },
} as const;

/** What init writes for these two; init itself refuses them on a machine that cannot run them. */
const HOST_SANDBOXES: Readonly<Record<string, object>> = {
  local: {
    mode: "local",
    root: ".omega/workspace",
    network: "none",
    timeoutMs: 60_000,
    inheritEnv: false,
    commandAllowlist: ["node", "python3"],
  },
  docker: {
    mode: "docker",
    image: "omega-agent-sandbox:latest",
    root: ".omega/workspace",
    network: "full",
    timeoutMs: 60_000,
    inheritEnv: false,
    containerWorkspaceRoot: "/workspace",
    commandAllowlist: ["node", "python3"],
  },
};

async function setSandbox(root: string, sandbox: object): Promise<void> {
  const specPath = path.join(root, "project", "omega.agent.json");
  const spec = JSON.parse(await readFile(specPath, "utf8")) as { sandbox: object };
  spec.sandbox = sandbox;
  await writeFile(specPath, JSON.stringify(spec, null, 2));
}

async function project(sandbox: string): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "omega-termux-first-run-"));
  const target = path.join(root, "project");
  const host = HOST_SANDBOXES[sandbox];
  const initCode = await initCommand([target, "--sandbox", host === undefined ? sandbox : "none"], {
    stdout: { write() {} },
    stderr: { write() {} },
    pnpmVersion: () => "10.12.1",
  });
  expect(initCode).toBe(0);
  if (host !== undefined) await setSandbox(root, host);
  return root;
}

describe("first-run status on Termux Android", () => {
  it("does not block sandbox none and prints one host line in text", async () => {
    const root = await project("none");
    try {
      let output = "";
      const code = await firstRunCommand(["status", "--dir", path.join(root, "project")], {
        stdout: {
          write(chunk: string) {
            output += chunk;
          },
        },
        ...android,
      });
      expect(code).toBe(0);
      expect(
        output.split("\n").filter((line) => line.startsWith("Termux on Android:")).length,
      ).toBe(1);
      expect(output).toContain(
        "Termux on Android: no sandbox can run here, so commands run without isolation. See https://docs.futureagi.com/docs/omega/get-started/termux\n",
      );
      expect(output).toContain("Next: Sandbox Posture");
      expect(output).toMatch(/Next: Sandbox Posture\n      .+/u);
      expect(output).toContain("https://docs.futureagi.com/docs/omega/get-started/termux");
      expect(output).not.toMatch(/Docker|bubblewrap|sysctl/u);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it.each(["docker", "local"])(
    "blocks %s with Android guidance in text and JSON",
    async (sandbox) => {
      const root = await project(sandbox);
      try {
        let text = "";
        const textCode = await firstRunCommand(["status", "--dir", path.join(root, "project")], {
          stdout: {
            write(chunk: string) {
              text += chunk;
            },
          },
          ...android,
        });
        expect(textCode).toBe(1);
        const fix = 'Fix: in omega.agent.json, replace "sandbox" with { "mode": "none" }.';
        expect(text).toContain(`Termux on Android: the ${sandbox} sandbox cannot run here. ${fix}`);
        expect(text).not.toContain("omega init --sandbox");
        let json = "";
        const jsonCode = await firstRunCommand(
          ["status", "--dir", path.join(root, "project"), "--json"],
          {
            stdout: {
              write(chunk: string) {
                json += chunk;
              },
            },
            ...android,
          },
        );
        expect(jsonCode).toBe(1);
        const result = JSON.parse(json) as {
          readonly termuxAndroid?: string;
          readonly blockedItems: number;
        };
        expect(result.blockedItems).toBe(1);
        expect(result.termuxAndroid).toContain(fix);
        expect(result.termuxAndroid).toContain(
          "https://docs.futureagi.com/docs/omega/get-started/termux",
        );

        // The advice, followed to the letter, is enough.
        await setSandbox(root, { mode: "none" });
        let after = "";
        const afterCode = await firstRunCommand(["status", "--dir", path.join(root, "project")], {
          stdout: { write: (chunk: string) => void (after += chunk) },
          ...android,
        });
        expect(afterCode).toBe(0);
        expect(after).toContain("no sandbox can run here, so commands run without isolation");
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    },
  );

  it("leaves a remote sandbox unchanged on Android", async () => {
    const root = await project("remote");
    try {
      const outputs = await Promise.all(
        ["android", "linux"].map(async (platform) => {
          let output = "";
          const code = await firstRunCommand(["status", "--dir", path.join(root, "project")], {
            stdout: { write: (chunk: string) => void (output += chunk) },
            platform,
            env: platform === "android" ? android.env : { PREFIX: "/usr" },
          });
          return { code, output };
        }),
      );
      expect(outputs[0]).toEqual(outputs[1]);
      expect(outputs[0]?.output).not.toContain("Termux on Android:");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("does not add Android guidance when omega.agent.json is missing", async () => {
    const root = await project("local");
    const specPath = path.join(root, "project", "omega.agent.json");
    await rm(specPath);
    try {
      let text = "";
      const textCode = await firstRunCommand(["status", "--dir", path.join(root, "project")], {
        stdout: { write: (chunk: string) => void (text += chunk) },
        ...android,
      });
      expect(textCode).toBe(1);
      expect(text).not.toContain("Termux on Android:");

      let json = "";
      await firstRunCommand(["status", "--dir", path.join(root, "project"), "--json"], {
        stdout: { write: (chunk: string) => void (json += chunk) },
        ...android,
      });
      expect(JSON.parse(json)).not.toHaveProperty("termuxAndroid");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("does not take every Android for Termux", async () => {
    const root = await project("none");
    const status = async (env: NodeJS.ProcessEnv) => {
      let output = "";
      const code = await firstRunCommand(["status", "--dir", path.join(root, "project")], {
        stdout: { write: (chunk: string) => void (output += chunk) },
        platform: "android",
        env,
      });
      return { code, termux: output.includes("Termux on Android:") };
    };
    try {
      expect(await status({ PREFIX: "/usr" })).toEqual({ code: 1, termux: false });
      expect(await status({ TERMUX_VERSION: "0.118" })).toEqual({ code: 0, termux: true });
      expect(await status({ PREFIX: android.env.PREFIX })).toEqual({ code: 0, termux: true });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("keeps the old Linux host documentation for a refused local sandbox", async () => {
    const root = await project("local");
    const host: SandboxNetworkNoneHostInput = {
      platform: "linux",
      probeNamespace: () => ({
        ok: false,
        reason: "restricted",
        restriction: { sysctl: "test", value: "1", allow: "0" },
      }),
      probeDocker: () => ({ usable: false, reason: "not installed" }),
    };
    try {
      let output = "";
      const code = await firstRunCommand(["status", "--dir", path.join(root, "project")], {
        stdout: { write: (chunk: string) => void (output += chunk) },
        platform: "linux",
        env: { PREFIX: "/usr" },
        sandboxNetworkHost: host,
      });
      expect(code).toBe(1);
      expect(output).toContain(
        "https://docs.futureagi.com/docs/omega/get-started/project-structure-reference#the-launch-checklist",
      );
      expect(output).not.toContain("/get-started/termux");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("keeps Linux status unchanged when PREFIX is not Termux", async () => {
    const root = await project("none");
    try {
      let output = "";
      const code = await firstRunCommand(
        ["status", "--dir", path.join(root, "project"), "--json"],
        {
          stdout: {
            write(chunk: string) {
              output += chunk;
            },
          },
          platform: "linux",
          env: { PREFIX: "/usr" },
        },
      );
      expect(code).toBe(1);
      const result = JSON.parse(output) as {
        readonly state: string;
        readonly blockedItems: number;
        readonly items: readonly { readonly missing: readonly string[] }[];
      };
      expect(result.state).toBe("blocked");
      expect(result.blockedItems).toBeGreaterThan(0);
      expect(result.items.some((item) => item.missing.includes("concrete sandbox policy"))).toBe(
        true,
      );
      expect(result).not.toHaveProperty("termuxAndroid");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
