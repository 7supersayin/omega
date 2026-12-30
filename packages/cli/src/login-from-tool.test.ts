import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { authCommand, loginCommand } from "./auth-command.js";
import { loadModelRegistry } from "./connect/model-registry-overlay.js";
import { OmegaConnectStore } from "./connect/store.js";

const KEY = ["made", "up", "proxy", "key", "0003"].join("-");
let home = "";
let out = "";
beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), "omega-login-from-tool-"));
  out = "";
  for (const [name, text] of [
    [
      ".claude/settings.json",
      JSON.stringify({
        env: { ANTHROPIC_BASE_URL: "http://127.0.0.1:8317", ANTHROPIC_AUTH_TOKEN: KEY },
      }),
    ],
    ["key.txt", KEY],
    [
      ".codex/config.toml",
      `model_provider = "own"\n[model_providers.own]\nbase_url = "http://127.0.0.1:8317/v1"\nauth = { command = "/bin/cat", args = ["${home}/key.txt"] }\n`,
    ],
  ] as const) {
    mkdirSync(path.dirname(path.join(home, name)), { recursive: true });
    writeFileSync(path.join(home, name), text);
  }
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const env = (): NodeJS.ProcessEnv => ({
  HOME: home,
  OMEGA_HOME: path.join(home, ".omega"),
  PATH: process.env.PATH,
});
const stdout = { write: (text: string) => ((out += text), true) };
const io = {
  stdout,
  stderr: stdout,
  isTty: false,
  fetch: (async (at: string | URL | Request, init?: RequestInit) => {
    const isKnown = new Headers(init?.headers).get("authorization") === `Bearer ${KEY}`;
    const isList = String(at) === "http://127.0.0.1:8317/v1/models";
    return Response.json(isList ? { data: [{ id: "claude-opus-5-6" }] } : {}, {
      status: !isKnown ? 401 : isList ? 200 : 400,
    });
  }) as typeof fetch,
};

it.each([
  [loginCommand, ["--from-claude"]],
  [loginCommand, ["--from-codex"]],
  [loginCommand, ["anthropic", "--reuse"]],
  [loginCommand, ["openai", "--reuse", "--default"]],
  [authCommand, ["login", "--anthropic", "--reuse"]],
] as const)("%o %j connects the proxy and saves no sign-in", async (command, args) => {
  expect(await command(args, { ...io, env: env() } as never), out).toBe(0);
  expect(loadModelRegistry({ env: env(), projectRoot: home }).providers).toMatchObject([
    { baseUrl: "http://127.0.0.1:8317/v1" },
  ]);
  expect(
    (await new OmegaConnectStore({ dir: path.join(home, ".omega"), env: env() }).load())
      .credentials,
  ).toEqual({});
  expect(out).not.toContain(KEY);
});

it("names the way without the proxy when it does not answer", async () => {
  const fetch = (async () => {
    throw new TypeError("fetch failed");
  }) as unknown as typeof globalThis.fetch;
  expect(await loginCommand(["openai", "--reuse"], { ...io, fetch, env: env() } as never)).toBe(1);
  expect(out).toContain("omega login openai --oauth");
  expect(out).not.toContain(KEY);
});

it("says so where the tool goes through no proxy", async () => {
  rmSync(path.join(home, ".codex"), { recursive: true });
  expect(await loginCommand(["--from-codex"], { ...io, env: env() } as never)).toBe(1);
  expect(out).toContain("omega login openai --reuse");
});

it("a key file outside the home folder is not opened, and nothing is saved or sent", async () => {
  const outside = mkdtempSync(path.join(tmpdir(), "omega-login-outside-"));
  try {
    writeFileSync(path.join(outside, "secret"), KEY);
    const config = path.join(home, ".codex/config.toml");
    const link = path.join(home, "link.txt");
    symlinkSync(path.join(outside, "secret"), link);
    for (const file of ["/etc/passwd", path.join(outside, "secret"), link]) {
      out = "";
      writeFileSync(
        config,
        `model_provider = "own"\n[model_providers.own]\nbase_url = "http://127.0.0.1:8317/v1"\nauth = { command = "/bin/cat", args = ["${file}"] }\n`,
      );
      const asked: string[] = [];
      const fetch = (async (at: string | URL | Request, init?: RequestInit) => {
        asked.push(`${String(at)} ${new Headers(init?.headers).get("authorization") ?? ""}`);
        return Response.json({}, { status: 401 });
      }) as typeof globalThis.fetch;
      expect(await loginCommand(["--from-codex"], { ...io, fetch, env: env() } as never)).toBe(1);
      expect(out).toContain("outside your home folder, which Omega does not open");
      expect(`${out}${asked.join()}`).not.toContain(KEY);
      expect(loadModelRegistry({ env: env(), projectRoot: home }).providers).toEqual([]);
    }
  } finally {
    rmSync(outside, { recursive: true, force: true });
  }
});
