import http from "node:http";
import type { AddressInfo } from "node:net";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loginCommand } from "./auth-command.js";
import { connectToolProxy } from "./connect-address-command.js";
import { setManagedSettingsSystemPathForTests } from "./chat/managed-settings.js";
import { loadModelRegistry } from "./connect/model-registry-overlay.js";
import { runDoctorCommand } from "./doctor/doctor-command.js";
import { runModelRegistryArgv } from "./chat/tui/model-registry-slash.js";
import { giveKey } from "./chat/tui/own-service.js";
import { providersCommand } from "./providers/providers-command.js";

const KEY = ["made", "up", "proxy", "key", "0001"].join("-");
const OTHER = ["another", "made", "up", "key", "0002"].join("-");
let home = "";
let server: http.Server;
let url = "";
/** The key that the proxy takes now, its header, and the chat path it has. */
let taken = KEY;
let team: string | undefined;
let chatPath = "/v1/chat/completions";
let out = "";
let asked = 0;

beforeEach(async () => {
  home = mkdtempSync(path.join(tmpdir(), "omega-connect-address-"));
  [taken, team, chatPath, out] = [KEY, undefined, "/v1/chat/completions", ""];
  asked = 0;
  server = http.createServer((request, response) => {
    asked += 1;
    const given =
      request.headers.authorization?.replace(/^Bearer /u, "") ?? request.headers["x-api-key"] ?? "";
    const status =
      given !== taken
        ? 401
        : team !== undefined && request.headers["x-team"] !== team
          ? 403
          : request.url === "/v1/models"
            ? 200
            : request.url === chatPath
              ? 400
              : 404;
    request.resume();
    response.writeHead(status, { "content-type": "application/json" });
    response.end(
      JSON.stringify(
        status === 200 ? { data: [{ id: "claude-opus-5-6" }, { id: "team-model" }] } : {},
      ),
    );
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => {
  server.closeAllConnections();
  await new Promise((done) => server.close(done));
  rmSync(home, { recursive: true, force: true });
});

const env = (): NodeJS.ProcessEnv => ({
  HOME: home,
  OMEGA_HOME: path.join(home, ".omega"),
  PATH: process.env.PATH,
  OMEGA_NO_UPDATE_CHECK: "1",
});
const sink = {
  write: (text: string) => {
    out += text;
    return true;
  },
};
const typed = (key: string) => async (): Promise<string> => key;
const login = (args: readonly string[], key: string): Promise<number> =>
  loginCommand(args, { stdout: sink, stderr: sink, env: env(), isTty: true, prompt: typed(key) });
const provider = (args: readonly string[], key?: string): Promise<number> =>
  providersCommand(args, {
    stdout: sink,
    stderr: sink,
    env: env(),
    ancestry: () => [],
    ...(key !== undefined ? { readStdin: async () => key } : {}),
  });
const added = () => loadModelRegistry({ env: env(), projectRoot: home }).providers;
const doctor = async (
  ...args: readonly string[]
): Promise<{
  code: number;
  rows: { id: string; status: string; measured: string; fixCommand?: string }[];
}> => {
  let text = "";
  const code = await runDoctorCommand(["--json", ...args], {
    stdout: {
      write: (part: string) => {
        text += part;
        return true;
      },
    },
    env: env(),
    workspace: home,
  } as never);
  return { code, rows: JSON.parse(text).checks };
};
const row = (rows: { id: string }[], id: string) => rows.find((one) => one.id === id);

describe("omega login <address>", () => {
  it("asks for the key, finds /v1, saves the server and makes it the one of new chats", async () => {
    expect(await login([url], KEY), out).toBe(0);
    expect(added()).toMatchObject([{ baseUrl: `${url}/v1`, defaultModel: "claude-opus-5-6" }]);
    expect(out).toContain("2 models. Opus 5.6 answers");
    expect(out).toContain("Next: omega ·");
    expect(out).not.toContain(KEY);
    const config = JSON.parse(readFileSync(path.join(home, ".omega", "config.json"), "utf8"));
    expect(config.backend).toBe(added()[0]!.id);
    const keys = path.join(home, ".omega", "providers.json");
    expect(readFileSync(path.join(home, ".omega", "models.json"), "utf8")).not.toContain(KEY);
    if (process.platform !== "win32") expect(statSync(keys).mode & 0o777).toBe(0o600);
  });

  it("one that speaks only the way of Anthropic is saved so", async () => {
    chatPath = "/v1/messages";
    expect(await login([url], KEY), out).toBe(0);
    expect(added()).toMatchObject([{ kind: "anthropic" }]);
  });

  it("a refused key, nobody there, a mistyped flag: an exit code, one sentence, and nothing saved", async () => {
    expect(await login([url], OTHER)).toBe(1);
    expect(out).toContain("did not accept this key. Nothing was saved.");
    expect(await login(["http://127.0.0.1:9"], KEY)).toBe(1);
    expect(out).toContain("Nothing answers at 127.0.0.1:9");
    expect(await login([url, "--keystdin"], KEY)).toBe(2);
    expect(await login(["http://192.168.1.20:8317"], KEY)).toBe(2);
    expect(out).toContain("https://");
    expect(existsSync(path.join(home, ".omega", "models.json"))).toBe(false);
    expect(existsSync(path.join(home, ".omega", "providers.json"))).toBe(false);
    expect(out).not.toContain(OTHER);
  });

  it("sends nothing and saves nothing where the rules of a company do not name the server", async () => {
    const rules = path.join(home, "managed.json");
    writeFileSync(rules, JSON.stringify({ auth: { allowedProviders: ["anthropic"] } }));
    setManagedSettingsSystemPathForTests(rules);
    try {
      expect(await login([url], KEY)).toBe(1);
    } finally {
      setManagedSettingsSystemPathForTests(undefined);
    }
    expect(asked).toBe(0);
    expect(out).toContain("Nothing was saved.");
    expect(existsSync(path.join(home, ".omega", "providers.json"))).toBe(false);
  });

  it("a command that a model wrote adds the server, and leaves what new chats run on to the person", async () => {
    const byModel = { ...env(), OMEGA_TOOL_CALL: "omega chat" };
    expect(
      await loginCommand([url, "--id", "mine"], {
        stdout: sink,
        stderr: sink,
        env: byModel,
        isTty: true,
        prompt: typed(KEY),
      }),
      out,
    ).toBe(0);
    expect(added()).toHaveLength(1);
    expect(existsSync(path.join(home, ".omega", "config.json"))).toBe(false);
    expect(out).toContain("omega chat --backend mine");
  });

  it("a header of its own", async () => {
    team = "blue";
    expect(await login([url], KEY)).toBe(1);
    expect(out).toContain("--header Name=Value");
    expect(await login([url, "--header", "X-Team=blue"], KEY), out).toBe(0);
    expect(added()).toMatchObject([{ headers: { "X-Team": "blue" } }]);
  });

  it("a second one leaves the default of new chats alone and says how to use it", async () => {
    await login([url, "--id", "first"], KEY);
    out = "";
    expect(await login([url, "--id", "second"], KEY), out).toBe(0);
    expect(out).toContain("omega chat --backend second");
  });
});

describe("omega provider with an added server", () => {
  it("add --discover keeps no key that the server refuses", async () => {
    expect(
      await provider(
        ["add", "--openai-compatible", `${url}/v1`, "--id", "mine", "--key-stdin", "--discover"],
        OTHER,
      ),
    ).toBe(1);
    expect(added()).toEqual([]);
    expect(existsSync(path.join(home, ".omega", "providers.json"))).toBe(false);
  });

  it("test and check ask it; rotate takes its name, and keeps the old key when the new one is refused", async () => {
    await login([url, "--id", "mine"], KEY);
    expect(await provider(["test", "mine"])).toBe(0);
    expect(await provider(["check", "mine/team-model", "--live"])).toBe(0);
    expect(out).toContain("answers and has 2 models");
    expect(await provider(["rotate", "mine", "--key-stdin"], OTHER)).toBe(1);
    expect(await provider(["test", "mine"])).toBe(0);
    taken = OTHER;
    out = "";
    expect(await provider(["test", "mine"])).toBe(1);
    expect(out).toContain("omega provider rotate mine");
    expect(await provider(["rotate", "mine", "--key-stdin"], OTHER), out).toBe(0);
    expect(await provider(["test", "mine"])).toBe(0);
    expect(out).not.toContain(OTHER);
  });

  it("/provider add <address> in a chat, which has no hidden question there, names the command that asks", async () => {
    expect(
      await runModelRegistryArgv(["providers", "add", url], { env: env(), cwd: home }),
    ).toContain("wants a key. In a chat: /login");
  });
});

describe("another key for a server that is saved", () => {
  const host = () => ({ env: env(), cwd: home });

  it("keeps its name, its header and its models, and adds no second server", async () => {
    team = "blue";
    await login([url, "--id", "mine", "--header", "X-Team=blue"], KEY);
    const [before] = added();
    expect(await giveKey("mine", OTHER, host())).toMatchObject({
      ok: false,
      why: expect.stringContaining("did not accept this key"),
    });
    taken = OTHER;
    expect(await giveKey("mine", OTHER, host())).toMatchObject({ ok: true, id: "mine" });
    expect(added()).toEqual([before]);
    expect(await provider(["test", "mine"])).toBe(0);
  });

  it("one that was added without a key gets one", async () => {
    taken = "";
    await login([url, "--id", "mine", "--keyless"], "");
    taken = KEY;
    expect(await giveKey("mine", KEY, host())).toMatchObject({ ok: true });
    expect(added()).toMatchObject([{ id: "mine", auth: { credential: expect.any(String) } }]);
    expect(await provider(["test", "mine"])).toBe(0);
  });
});

describe("omega doctor --online and the rules of a company", () => {
  it.each([
    [["google"], 0],
    [["anthropic"], 2],
  ] as const)(
    "with %j allowed, the server of ANTHROPIC_BASE_URL is asked %i times (its list, and whether a chat takes the key)",
    async (allowedProviders, times) => {
      const rules = path.join(home, "managed.json");
      writeFileSync(rules, JSON.stringify({ auth: { allowedProviders } }));
      setManagedSettingsSystemPathForTests(rules);
      try {
        let text = "";
        const own = { ...env(), ANTHROPIC_BASE_URL: url, ANTHROPIC_API_KEY: KEY };
        await runDoctorCommand(["--json", "--online"], {
          stdout: {
            write: (part: string) => {
              text += part;
              return true;
            },
          },
          env: own,
          workspace: home,
        } as never);
        expect(asked, text).toBe(times);
      } finally {
        setManagedSettingsSystemPathForTests(undefined);
      }
    },
  );
});

describe("omega doctor with an added server", () => {
  it("counts it as connected without asking it, and as tested once it was asked", async () => {
    await login([url, "--id", "mine"], KEY);
    const files = await doctor();
    expect(row(files.rows, "credentials")).toMatchObject({
      status: "ok",
      measured: expect.stringContaining("not checked"),
    });
    expect(row(files.rows, "backend-vendor")).toMatchObject({ status: "ok" });
    const online = await doctor("--online");
    expect(online.code).toBe(0);
    expect(row(online.rows, "credentials")).toMatchObject({
      measured: expect.stringMatching(/^verified: mine/u),
    });
    expect(row(online.rows, "model-server")).toMatchObject({ status: "ok" });
  });

  it("says that its key is refused, and that nobody answers", async () => {
    await login([url, "--id", "mine"], KEY);
    taken = OTHER;
    const refused = await doctor("--online");
    expect(refused.code).toBe(1);
    expect(row(refused.rows, "model-server")).toMatchObject({
      status: "fail",
      fixCommand: "omega provider rotate mine",
    });
    expect(JSON.stringify(refused.rows)).not.toContain(KEY);
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
    const silent = await doctor("--online");
    expect(row(silent.rows, "model-server")).toMatchObject({
      status: "fail",
      measured: expect.stringContaining("Nothing answers"),
    });
    server = http.createServer().listen(0, "127.0.0.1");
  });
});

describe("connectToolProxy: the proxy that Claude Code or Codex has", () => {
  const write = (name: string, text: string): string => {
    const file = path.join(home, name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
    return file;
  };
  const claude = (values: object): string => write(".claude/settings.json", JSON.stringify({ env: values }));
  const codex = (more: string): string =>
    write(".codex/config.toml", `model_provider = "own"\n[model_providers.own]\nbase_url = "${url}/v1"\nwire_api = "responses"\n${more}\n`);
  const connect = (tool: "claude-code" | "codex", args: readonly string[] = [], more: object = {}) =>
    connectToolProxy(tool, args, { stdout: sink, stderr: sink, env: env(), isTty: false, ancestry: () => [], ...more });

  it("connects the one of Claude Code with its token, after the server took it", async () => {
    const file = claude({ ANTHROPIC_BASE_URL: url, ANTHROPIC_AUTH_TOKEN: KEY });
    const before = readFileSync(file, "utf8");
    expect(await connect("claude-code"), out).toBe(0);
    expect(added()).toMatchObject([{ baseUrl: `${url}/v1`, defaultModel: "claude-opus-5-6" }]);
    expect(out).toContain("Claude Code goes through a proxy at 127.0.0.1:");
    expect(out).toContain("2 models");
    expect(out).not.toContain(KEY);
    expect(readFileSync(file, "utf8")).toBe(before);
    expect(readFileSync(path.join(home, ".omega", "models.json"), "utf8")).not.toContain(KEY);
  });

  it("saves nothing when the server refuses that token", async () => {
    claude({ ANTHROPIC_BASE_URL: url, ANTHROPIC_AUTH_TOKEN: OTHER });
    expect(await connect("claude-code")).toBe(1);
    expect(out).toContain("did not accept this key. Nothing was saved.");
    expect(out).not.toContain(OTHER);
    expect(existsSync(path.join(home, ".omega", "models.json"))).toBe(false);
  });

  it("connects the one of Codex with the key in a variable or in the file that `cat` prints", async () => {
    codex('env_key = "PROXY_KEY"');
    expect(await connect("codex", [], { env: { ...env(), PROXY_KEY: KEY } }), out).toBe(0);
    expect(added()).toMatchObject([{ auth: { env: "PROXY_KEY" } }]);
    const file = write("api-key.txt", `${KEY}\n`);
    codex(`auth = { command = "/bin/cat", args = ["${file}"] }`);
    expect(await connect("codex"), out).toBe(0);
    expect(out).not.toContain(KEY);
  });

  it("starts no program for the key: it asks at a terminal, and says how to pipe it in elsewhere", async () => {
    const mark = path.join(home, "started");
    const program = write("get-key", `#!/bin/sh\ntouch ${mark}\necho ${KEY}\n`);
    chmodSync(program, 0o755);
    codex(`auth = { command = "${program}", args = ["${OTHER}"] }`);
    expect(await connect("codex")).toBe(1);
    expect(out).toContain("get-key");
    expect(out).toContain("--key-stdin");
    expect(asked).toBe(0);
    expect(await connect("codex", [], { isTty: true, prompt: typed(KEY) }), out).toBe(0);
    expect(await connect("codex", ["--key-stdin", "--replace"], { readStdin: async () => KEY }), out).toBe(0);
    expect(existsSync(mark)).toBe(false);
    expect(out).not.toMatch(new RegExp(`${KEY}|${OTHER}`, "u"));
  });

  it("leaves it to the caller without a proxy, and says why an address cannot be used", async () => {
    expect(await connect("claude-code")).toBeUndefined();
    expect(await connect("codex")).toBeUndefined();
    claude({ ANTHROPIC_BASE_URL: "http://192.168.1.20:8317", ANTHROPIC_AUTH_TOKEN: KEY });
    expect(await connect("claude-code")).toBe(1);
    expect(out).toContain("https://");
    expect(out).not.toContain(KEY);
    expect(asked).toBe(0);
  });

  it("sends no key when a model wrote the command", async () => {
    claude({ ANTHROPIC_BASE_URL: url, ANTHROPIC_AUTH_TOKEN: KEY });
    const ancestry = () => [{ pid: 1, command: "node /usr/local/bin/omega" }];
    expect(await connect("claude-code", [], { ancestry })).toBe(1);
    expect(out).toContain("Only you can");
    expect(asked).toBe(0);
  });

  it("--default makes it the one of new chats also when there is one", async () => {
    claude({ ANTHROPIC_BASE_URL: url, ANTHROPIC_AUTH_TOKEN: KEY });
    const config = write(".omega/config.json", JSON.stringify({ backend: "openai" }));
    const backend = (): unknown => JSON.parse(readFileSync(config, "utf8")).backend;
    expect(await connect("claude-code"), out).toBe(0);
    expect(backend()).toBe("openai");
    expect(await connect("claude-code", ["--default"]), out).toBe(0);
    expect(backend()).toBe(added()[0]!.id);
  });
});
