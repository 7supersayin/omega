import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { inspect } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  claudeCodeProxyIn,
  discoverLocalToolProxies,
  noteSignInRoute,
  proxyWayOutOf,
  readKeyFile,
} from "./proxy-discover.js";

const TOKEN = ["made", "up", "claude", "token", "0001"].join("-");
const OTHER = ["made", "up", "other", "token", "0002"].join("-");
let home = "";
beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), "omega-proxy-discover-"));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

function write(name: string, text: string): string {
  const file = path.join(home, name);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
  return file;
}
const claude = (settings: unknown): string =>
  write(".claude/settings.json", JSON.stringify(settings));
const codex = (text: string): string => write(".codex/config.toml", text);
const PROXY = "http://127.0.0.1:8317";
const found = () => discoverLocalToolProxies({ HOME: home });

describe("discoverLocalToolProxies: Claude Code", () => {
  it("finds the address, the token and the models of its picker, and prints no token", () => {
    const file = claude({
      env: { ANTHROPIC_BASE_URL: `${PROXY}/`, ANTHROPIC_AUTH_TOKEN: TOKEN, OTHER_SETTING: "1" },
      permissions: { allow: ["Bash(*)"] },
      modelPicker: {
        options: [
          { model: "gpt-6.3-astra", label: "through the proxy" },
          { model: "claude-opus-5-6" },
          { model: "--not-a-model" },
          { label: "no name" },
          7,
        ],
      },
    });
    const { proxies, unusable } = found();
    expect(unusable).toEqual([]);
    expect(proxies).toMatchObject([
      {
        tool: "claude-code",
        file,
        baseUrl: PROXY,
        host: "127.0.0.1:8317",
        models: ["gpt-6.3-astra", "claude-opus-5-6"],
      },
    ]);
    expect(proxies[0]!.key?.reveal()).toBe(TOKEN);
    for (const shown of [
      JSON.stringify(proxies),
      inspect(proxies, { depth: 9 }),
      String(proxies[0]!.key),
    ])
      expect(shown).not.toContain(TOKEN);
  });

  it.each([
    ["an http address of another computer", "http://192.168.1.20:8317", /https/u],
    ["a password in the address", "https://user:hunter2@proxy.example", /password/u],
    ["another kind of address", "ftp://127.0.0.1/x", /https/u],
    ["no whole address", "127.0.0.1:8317", /address/u],
    ["something behind a ?", "https://proxy.example/v1?team=blue", /\?/u],
  ])("does not use %s", (_, address, why) => {
    claude({ env: { ANTHROPIC_BASE_URL: address, ANTHROPIC_AUTH_TOKEN: TOKEN } });
    const { proxies, unusable } = found();
    expect(proxies).toEqual([]);
    expect(unusable).toHaveLength(1);
    expect(unusable[0]!.why).toMatch(why);
    expect(JSON.stringify(unusable)).not.toMatch(/hunter2|made-up/u);
    expect(claudeCodeProxyIn({ HOME: home })).toBeUndefined();
  });

  it("takes https of another computer, and nothing for Anthropic's own address", () => {
    claude({ env: { ANTHROPIC_BASE_URL: "https://proxy.example/team", ANTHROPIC_API_KEY: TOKEN } });
    expect(found().proxies).toMatchObject([{ baseUrl: "https://proxy.example/team" }]);
    claude({ env: { ANTHROPIC_BASE_URL: "https://api.anthropic.com", ANTHROPIC_API_KEY: TOKEN } });
    expect(found()).toEqual({ proxies: [], unusable: [] });
  });

  it.each(["", "{", "[]", "null", '{"env":null}', '{"env":{"ANTHROPIC_BASE_URL":7}}'])(
    "finds nothing in %j",
    (text) => {
      write(".claude/settings.json", text);
      expect(found()).toEqual({ proxies: [], unusable: [] });
    },
  );

  it("reads nothing without a home, and only the given home when one is given", () => {
    claude({ env: { ANTHROPIC_BASE_URL: PROXY, ANTHROPIC_AUTH_TOKEN: TOKEN } });
    expect(discoverLocalToolProxies({}).proxies).toEqual([]);
    const elsewhere = { CLAUDE_CONFIG_DIR: path.join(home, "none"), HOME: home };
    expect(discoverLocalToolProxies(elsewhere).proxies).toEqual([]);
    expect(discoverLocalToolProxies(elsewhere, home).proxies).toHaveLength(1);
  });
});

describe("claudeCodeProxyIn", () => {
  const shell = { ANTHROPIC_BASE_URL: "http://localhost:4000", ANTHROPIC_AUTH_TOKEN: OTHER };

  it("takes the settings before the environment, as Claude Code does, and never mixes the two", () => {
    claude({ env: { ANTHROPIC_BASE_URL: PROXY, ANTHROPIC_AUTH_TOKEN: TOKEN } });
    const both = claudeCodeProxyIn({ HOME: home, ...shell });
    expect(both).toMatchObject({ baseUrl: PROXY, isFromEnvironment: false });
    expect(both?.credentials.ANTHROPIC_AUTH_TOKEN?.reveal()).toBe(TOKEN);
    // An address alone gets no key from the other place.
    claude({ env: { ANTHROPIC_BASE_URL: PROXY } });
    expect(claudeCodeProxyIn({ HOME: home, ANTHROPIC_API_KEY: OTHER })).toBeUndefined();
    expect(claudeCodeProxyIn({ HOME: home, ...shell })).toMatchObject({
      baseUrl: "http://localhost:4000",
      isFromEnvironment: true,
    });
  });

  it("is undefined without an address of the person's own", () => {
    expect(claudeCodeProxyIn({ HOME: home, ANTHROPIC_API_KEY: OTHER })).toBeUndefined();
    expect(
      claudeCodeProxyIn({ HOME: home, ...shell, ANTHROPIC_BASE_URL: "https://api.anthropic.com" }),
    ).toBeUndefined();
  });
});

describe("discoverLocalToolProxies: Codex", () => {
  const provider = (more: string): string => `
model = "gpt-6.3-astra" # the usual one
model_provider = "cliproxyapi"
notify = [
  "say", # a comment with ] in it
  'done',
]
created = 2026-12-11 10:00:00

[projects."/srv/some.body/x"]
trust_level = "trusted"

[model_providers.unused]
base_url = "https://unused.example/v1"

[model_providers.cliproxyapi]
name = "CLIProxyAPI"
base_url = "${PROXY}/v1"
model_catalog_url = "${PROXY}/v1/models"
wire_api = "responses"
supports_websockets = true
${more}
`;
  const one = () => found().proxies[0];

  it("finds the provider in use, and the variable of its key", () => {
    const file = codex(provider('env_key = "PROXY_KEY"'));
    expect(found()).toEqual({
      unusable: [],
      proxies: [
        {
          tool: "codex",
          file,
          baseUrl: `${PROXY}/v1`,
          host: "127.0.0.1:8317",
          keyVariable: "PROXY_KEY",
          model: "gpt-6.3-astra",
          models: ["gpt-6.3-astra"],
        },
      ],
    });
  });

  it("starts no program: `cat <file>` names the file, any other only its name", () => {
    const mark = path.join(home, "started");
    const program = write("bin/get-key", `#!/bin/sh\ntouch ${mark}\necho ${TOKEN}\n`);
    chmodSync(program, 0o755);
    codex(
      provider(`[model_providers.cliproxyapi.auth]\ncommand = "${program}"\nargs = ["${TOKEN}"]`),
    );
    expect(one()).toMatchObject({ keyProgram: "get-key" });
    expect(JSON.stringify(found())).not.toContain(TOKEN);
    expect(existsSync(mark)).toBe(false);

    const keys = write("proxy/api-key.txt", `${TOKEN}\n`);
    codex(provider(`auth = { command = "/bin/cat", args = ["${keys}"] }`));
    expect(one()).toMatchObject({ keyFile: keys });
    expect(readKeyFile(keys)?.reveal()).toBe(TOKEN);
    for (const args of [`["-n", "${keys}"]`, '["key.txt"]', "[]"]) {
      codex(provider(`auth = { command = "/bin/cat", args = ${args} }`));
      expect(one()?.keyFile, args).toBeUndefined();
      expect(one()?.keyProgram).toBe("cat");
    }
  });

  it("takes a short file with one word for a key, and nothing else", () => {
    expect(readKeyFile(write("two", "one two\n"))).toBeUndefined();
    expect(readKeyFile(write("lines", "one\ntwo\n"))).toBeUndefined();
    expect(readKeyFile(write("long", "x".repeat(5000)))).toBeUndefined();
    expect(readKeyFile(home)).toBeUndefined();
    expect(readKeyFile(path.join(home, "none"))).toBeUndefined();
  });

  it("follows the profile in use, and holds a key that stands in the file itself as a secret", () => {
    codex(`
profile = "work"
model_provider = "openai"
[profiles.work]
model_provider = "own"
model = "gpt-6.2-astra"
[model_providers]
own = { base_url = 'https://proxy.example/v1', experimental_bearer_token = "${TOKEN}" }
`);
    expect(one()).toMatchObject({ host: "proxy.example", model: "gpt-6.2-astra" });
    expect(one()?.key?.reveal()).toBe(TOKEN);
    expect(JSON.stringify(found())).not.toContain(TOKEN);
  });

  it("finds nothing for OpenAI itself, says why an address cannot be used, and guesses at no broken file", () => {
    codex('model_provider = "openai"\n');
    expect(found()).toEqual({ proxies: [], unusable: [] });
    codex(provider("").replace(`${PROXY}/v1"\nmodel_c`, 'http://10.0.0.5:8317/v1"\nmodel_c'));
    expect(found()).toMatchObject({ proxies: [], unusable: [{ tool: "codex" }] });
    for (const broken of ["= 1", "[open", 'a = "open', "a = 1\na = 2", 'b = "\\q"', "c = [1 2]"]) {
      codex(`${broken}\n${provider("")}`);
      expect(found().proxies, broken).toEqual([]);
    }
  });

  it("reads the longer forms of text", () => {
    codex(
      `model_provider = "o\\u0077n"\nabout = """\nmodel_provider = "x" \\\n  [y]\n"""\n[[list]]\na = 1\n[[list]]\n"model_providers.own" = '''z'''\n[model_providers."own"]\r\nbase_url = "${PROXY}"\r\n`,
    );
    expect(one()).toMatchObject({ baseUrl: PROXY });
  });
});

describe("proxyWayOutOf", () => {
  it("is asked for by the provider that the failure names, and only while its sign-in is in use", () => {
    let reads = 0;
    noteSignInRoute("made-up-model", () => {
      reads += 1;
      return { host: "127.0.0.1:8317" };
    });
    expect(reads).toBe(0);
    expect(proxyWayOutOf("Model provider made-up-model failed: 429 {}")?.host).toBe(
      "127.0.0.1:8317",
    );
    expect(proxyWayOutOf("Model provider made-up-model-2 failed: 429 {}")).toBeUndefined();
    expect(proxyWayOutOf("Error: Model provider made-up-model failed: 401")).toBeDefined();
    expect(proxyWayOutOf("made-up-model failed")).toBeUndefined();
    noteSignInRoute("made-up-model", () => {
      throw new Error("no home");
    });
    expect(proxyWayOutOf("Model provider made-up-model failed: 401")).toBeUndefined();
    noteSignInRoute("made-up-model");
    expect(proxyWayOutOf("Model provider made-up-model failed: 401")).toBeUndefined();
  });
});
