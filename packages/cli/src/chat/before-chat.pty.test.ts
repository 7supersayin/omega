import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

/**
 * The real `omega chat` from this source tree (tsx) in a pseudo-terminal, on a fresh machine with the offline echo model. A chat with its box
 * at the bottom opens on the terminal's second screen: what was written before it is covered there.
 */

const CLI_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const DRIVER = path.join(CLI_ROOT, "scripts", "tui-e2e", "discovery_pty.py");
const SECOND_SCREEN = "\u001b[?1049h";
const LIMIT = "--cost-budget-usd is NOT in force";
const NOTICE = "usage and crash data";

const roots: string[] = [];
afterAll(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const ESCAPES =
  /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[()][0-9A-Za-z]|\u001b[=>78DEHMNOZc]/gu;
/** What a person reads of it, in one line. */
const read = (raw: string): string => raw.replace(ESCAPES, " ").replace(/\s+/gu, " ");

/** Opens the chat and gives what it wrote on the terminal's own screen and then on the second one, and what its home was told. */
async function open(
  messageBox: "bottom" | "end" | undefined,
  more: Readonly<Record<string, string>> = {},
  isTrusted = true,
  message: readonly string[] = [],
): Promise<{
  readonly first: string;
  readonly second: string | undefined;
  readonly isTold: boolean;
  readonly ranProjects: boolean;
}> {
  const root = mkdtempSync(path.join(tmpdir(), "omega-before-chat-"));
  roots.push(root);
  const work = path.join(root, "work"),
    omegaHome = path.join(root, "home", ".omega");
  for (const dir of ["work", "home", "brain", "tmp"]) mkdirSync(path.join(root, dir));
  execFileSync("git", ["init", "-q"], { cwd: work });
  mkdirSync(omegaHome);
  writeFileSync(path.join(omegaHome, "tui-preferences.json"), JSON.stringify({ messageBox }));
  // A program of the project with the name of one that Omega asks, first on PATH.
  mkdirSync(path.join(work, "bin"));
  writeFileSync(
    path.join(work, "bin", "tmux"),
    `#!/bin/sh\ntouch "${path.join(root, "it-ran")}"\n`,
    { mode: 0o755 },
  );
  const tsx = pathToFileURL(createRequire(path.join(CLI_ROOT, "package.json")).resolve("tsx")).href;
  const spec = {
    argv: [
      process.execPath,
      "--import",
      tsx,
      path.join(CLI_ROOT, "src", "index.ts"),
      "chat",
      "--backend",
      "echo",
      ...(isTrusted ? ["--trust-directory", "trusted"] : []),
      "--no-onboarding",
      "--cost-budget-usd",
      "5dollar",
      ...message,
    ],
    cwd: work,
    env: {
      PATH: [path.join(work, "bin"), path.dirname(process.execPath), "/usr/bin", "/bin"].join(
        path.delimiter,
      ),
      HOME: path.join(root, "home"),
      OMEGA_HOME: omegaHome,
      OMEGA_BRAIN_DIR: path.join(root, "brain"),
      TMPDIR: `${path.join(root, "tmp")}/`,
      TERM: "xterm-256color",
      LANG: "en_US.UTF-8",
      TSX_TSCONFIG_PATH: path.join(CLI_ROOT, "tsconfig.json"),
      OMEGA_POSTHOG_KEY: "test-fixture-public-project-key",
      OMEGA_POSTHOG_HOST: "http://127.0.0.1:9",
      OMEGA_MODELS_DEV_REFRESH: "0",
      OMEGA_NO_UPDATE_CHECK: "1",
      OLLAMA_HOST: "127.0.0.1:9",
      FUTURE_AGI_LICENSE_URL: "http://127.0.0.1:9",
      ...more,
    },
    cols: 110,
    rows: 34,
    steps: [
      [
        "wait",
        message.length > 0 ? "Echo: hello there" : isTrusted ? "asks first" : "Do you trust",
        150,
      ],
      ["quiet", 2, 30],
    ],
  };
  const driver = spawn("python3", ["-I", DRIVER, JSON.stringify(spec)], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  let out = "";
  driver.stdout.setEncoding("utf8").on("data", (text: string) => (out += text));
  await new Promise((resolve, reject) => driver.once("close", resolve).once("error", reject));
  const result = JSON.parse(out) as { failedWait: string | null; raw: string };
  const raw = Buffer.from(result.raw, "base64").toString("utf8");
  expect(result.failedWait, read(raw).slice(-2_000)).toBeNull();
  const at = raw.indexOf(SECOND_SCREEN);
  const state = path.join(omegaHome, "telemetry.json");
  return {
    ranProjects: existsSync(path.join(root, "it-ran")),
    first: read(at < 0 ? raw : raw.slice(0, at)),
    second: at < 0 ? undefined : read(raw.slice(at)),
    isTold:
      existsSync(state) &&
      (JSON.parse(readFileSync(state, "utf8")) as { noticeShown?: boolean }).noticeShown === true,
  };
}

describe.skipIf(process.platform === "win32")("what a start says before the chat stands", () => {
  it("is said by the chat where its screen covers it, and the home counts as told only then", async () => {
    const { first, second, isTold } = await open("bottom");
    expect(first).toContain(LIMIT);
    expect(second).toContain(LIMIT);
    expect(first).not.toContain(NOTICE);
    expect(second).toContain(NOTICE);
    expect(isTold).toBe(true);
  }, 240_000);

  it.each([
    ["-p", ["-p", "hello there"]],
    ["no flag", ["hello there"]],
  ])(
    "is said in the terminal by a start for one message (%s), which opens no screen",
    async (_, message) => {
      const { first, second, isTold } = await open("bottom", {}, true, message);
      expect(second).toBeUndefined();
      expect(first).toContain(LIMIT);
      expect(first).toContain("Omega sends usage data");
      expect(isTold).toBe(true);
    },
    240_000,
  );

  it("starts no program of a folder that nobody has trusted, also where it asks tmux how it is drawn", async () => {
    const { ranProjects } = await open(undefined, { TMUX: "/tmp/tmux-1000/default,1,0" }, false);
    expect(ranProjects).toBe(false);
  }, 240_000);

  it("stands above the chat where the terminal scrolls it, and the chat does not say it again", async () => {
    const { first, second, isTold } = await open("end");
    expect(second).toBeUndefined();
    expect(first.split(LIMIT)).toHaveLength(2);
    expect(first).toContain(NOTICE);
    expect(isTold).toBe(true);
  }, 240_000);
});
