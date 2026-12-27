// A script keeps what omega writes to standard output: the answer. That a newer Omega is out stands on standard error,
// however the chat is started and whatever the look for a new version has found.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { cliVersion } from "../cli-version.js";

const bin = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "dist",
  "index.js",
);
const NEWER = { latestVersion: "9.9.9", updateAvailable: true };
/** An update that went well has left the version that runs. */
const RUNNING = cliVersion();
const UPDATED = {
  latestVersion: RUNNING,
  updateAvailable: false,
  autoUpdatedFrom: "0.0.8",
  autoUpdatedTo: RUNNING,
};

describe.skipIf(!existsSync(bin))(
  "the notice of a newer version and a script (built CLI)",
  { timeout: 120_000 },
  () => {
    const scratch = mkdtempSync(path.join(os.tmpdir(), "omega-notice-script-"));
    afterAll(() => rmSync(scratch, { recursive: true, force: true }));

    async function omega(args: readonly string[], found: object | undefined, input = "") {
      const home = mkdtempSync(path.join(scratch, "home-"));
      const cwd = path.join(home, "shop");
      mkdirSync(cwd);
      mkdirSync(path.join(home, ".omega"), { mode: 0o700 });
      if (found !== undefined)
        writeFileSync(
          path.join(home, ".omega", "update-check.json"),
          JSON.stringify({ lastCheck: Date.now(), ...found }),
        );
      const child = spawn(process.execPath, [bin, ...args], {
        cwd,
        env: {
          PATH: process.env.PATH ?? "/usr/bin:/bin",
          HOME: home,
          USERPROFILE: home,
          NO_COLOR: "1",
          NODE_NO_WARNINGS: "1",
          OMEGA_TELEMETRY: "0",
        },
        stdio: ["pipe", "pipe", "pipe"],
      });
      child.stdin.end(input);
      let [out, error] = ["", ""];
      child.stdout.on("data", (chunk: Buffer) => (out += chunk.toString()));
      child.stderr.on("data", (chunk: Buffer) => (error += chunk.toString()));
      const code = await new Promise<number | null>((resolve) => child.on("close", resolve));
      // What differs in every run: the folder, the number of the chat, the times.
      const same = (text: string): string =>
        text
          .replaceAll(home, "<home>")
          .replace(
            /chat-[\w-]+|[0-9a-f]{8}-[0-9a-f-]{27}|\d{4}-\d\d-\d\dT[\d:.]+Z|"\w*(?:Ms|At)":[\d.]+|\d+(?:\.\d+)? ?m?s\b/gu,
            "<id>",
          );
      return { code, out: same(out), error: same(error) };
    }

    const ECHO = ["--backend", "echo"];
    it.each<[string, readonly string[], string, boolean]>([
      ["omega -p", [...["-p", "hello"], ...ECHO], "", true],
      ["omega chat -p", ["chat", ...ECHO, "-p", "hello"], "", true],
      ["a pipe into omega -p", ["chat", ...ECHO, "-p", "hello"], "a text from a pipe\n", true],
      ["lines piped into omega chat", ["chat", ...ECHO], "hello\n/exit\n", true],
      ["omega chat --json", ["chat", ...ECHO, "--json", "-p", "hello"], "", false],
      ["lines piped into omega chat --json", ["chat", ...ECHO, "--json"], "hello\n", false],
      [
        "omega chat --json --events",
        ["chat", ...ECHO, "--json", "--events", "-p", "hello"],
        "",
        false,
      ],
    ])("%s", async (_how, args, input, says) => {
      const [plain, newer, updated] = await Promise.all([
        omega(args, undefined, input),
        omega(args, NEWER, input),
        omega(args, UPDATED, input),
      ]);
      expect(plain.code, plain.error).toBe(0);
      expect(plain.out).toContain("hello");
      for (const [run, words] of [
        [newer, "omega 9.9.9 is available"],
        [updated, `0.0.8 → ${RUNNING}`],
      ] as const) {
        expect(run.code).toBe(0);
        expect(run.out).not.toMatch(/9\.9\.9|0\.0\.8/u);
        if (!args.includes("--json")) expect(run.out).toBe(plain.out);
        expect(run.error.includes(words)).toBe(says);
      }
    });
  },
);
