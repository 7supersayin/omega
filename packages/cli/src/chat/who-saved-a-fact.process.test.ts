/** The same through a script, with the built program in a process of its own. */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it, onTestFinished } from "vitest";
import { NOT_FOR_CHATS } from "./who-saved-a-fact.js";

const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../dist/index.js");

it.skipIf(process.platform === "win32")(
  "says the same out of a script",
  () => {
    const root = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-who-saved-script-")));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    const folder = (name: string): string => {
      const at = path.join(root, name, "shop");
      mkdirSync(at, { recursive: true });
      return at;
    };
    const env = { PATH: process.env["PATH"], HOME: root, OMEGA_HOME: path.join(root, ".omega") };
    const run = (cwd: string, more: Record<string, string>, command: string, ...args: string[]) => {
      const quiet = { OMEGA_TELEMETRY: "0", OMEGA_NO_UPDATE_CHECK: "1", CI: "1" };
      const done = spawnSync(command, args, {
        ...{ cwd, encoding: "utf8", timeout: 60_000 },
        env: { ...env, ...quiet, ...more },
      });
      expect(done.status, done.stderr).toBe(0);
      return done.stdout;
    };
    const omega = [process.execPath, CLI, "memory"] as const;
    const there = folder("there");
    const bundle = path.join(root, "bundle.json");
    const fact = ["--content", "The gate code is with Ann.", "--importance", "0.8"];
    run(there, {}, omega[0], ...omega.slice(1), "put", ...fact);
    run(there, {}, omega[0], ...omega.slice(1), "export", "--out", bundle);
    const script = path.join(root, "take.sh");
    writeFileSync(script, `"${omega[0]}" "${CLI}" memory import --bundle "${bundle}"\n`);
    expect(run(folder("one"), {}, "sh", script)).not.toContain(NOT_FOR_CHATS);
    const inside = { OMEGA_TOOL_CALL: "omega chat" };
    expect(run(folder("two"), inside, "sh", script)).toContain(NOT_FOR_CHATS);
  },
  120_000,
);
