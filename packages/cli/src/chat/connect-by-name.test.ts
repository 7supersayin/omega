import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { addMcpServer, configuredServers } from "../mcp-command.js";
import { connectByName, connectorNameIn } from "./connect-by-name.js";
import { addConnector, connectorById } from "./connectors.js";
import { getMcpSecret, setMcpSecret } from "./mcp-secrets.js";

const KEY = "GITHUB_PERSONAL_ACCESS_TOKEN";
let home: string;
let shop: string;
beforeEach(() => {
  home = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-connect-by-name-")));
  shop = path.join(home, "shop");
  mkdirSync(path.join(shop, "orders"), { recursive: true });
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

let refused: Set<string>;
let shell: Record<string, string>;
beforeEach(() => {
  refused = new Set();
  shell = {};
});

/** Everything the chat says and asks after `/connect name`. Without an answer the person goes back. */
async function connect(
  name: string,
  answers: readonly string[] = [],
  problem?: string,
  failure: "unavailable" | "needs-key" = "unavailable",
) {
  const said: string[] = [];
  const asked: string[] = [];
  const loaded: string[] = [];
  const left = [...answers];
  const io = { env: { ...shell, OMEGA_HOME: home }, cwd: shop };
  const ask = async (what: string) => {
    asked.push(what);
    return left.shift();
  };
  await connectByName(name, {
    io,
    add: () => addConnector(name, "user", io),
    look: async () =>
      problem === undefined || (failure === "needs-key" && getMcpSecret(KEY, io.env) === "right")
        ? { connected: true, transport: "stdio", latencyMs: 1, toolCount: 1, toolNames: ["look"] }
        : {
            connected: false,
            transport: "stdio",
            latencyMs: 1,
            failure,
            headline: problem,
            note: `  ${problem}`,
            error: problem,
          },
    load: async () => {
      loaded.push(name);
      return { ok: true, note: "" };
    },
    askKey: ask,
    askLine: ask,
    say: (text) => said.push(text),
    refused,
  });
  return {
    said,
    asked,
    loaded,
    servers: configuredServers("user", io),
    key: getMcpSecret(KEY, io.env),
  };
}

describe("/connect NAME", () => {
  it("has a server that needs nothing in the chat at once, and asks nothing", async () => {
    const { said, asked, loaded } = await connect("fetch");
    expect(said).toEqual([
      'Connecting to "fetch"… The first start can take a minute.',
      '"fetch" is ready. Omega can use its tools from now on.',
    ]);
    expect(asked).toEqual([]);
    expect(loaded).toEqual(["fetch"]);
  });

  it("asks which folder filesystem may open: Enter takes the one of the chat", async () => {
    const enter = await connect("filesystem", [""]);
    expect(enter.asked).toEqual([
      `Which folder may filesystem open?\nEnter takes this one: ${shop}`,
    ]);
    expect(enter.servers[0]!.args?.at(-1)).toBe(shop);
    expect(enter.said.at(-1)).toContain(`It may open this folder: ${shop}`);
    rmSync(path.join(home, "config.json"));
    expect((await connect("filesystem", ["'./orders'"])).servers[0]!.args?.at(-1)).toBe(
      path.join(shop, "orders"),
    );
  });

  it("saves nothing when the person goes back, or names a folder that is not there", async () => {
    expect(await connect("filesystem")).toMatchObject({ said: [], servers: [], loaded: [] });
    expect(await connect("filesystem", ["/no/such"])).toMatchObject({
      said: ["There is no folder /no/such. Nothing was saved."],
      servers: [],
    });
    expect(await connect("github")).toMatchObject({
      asked: [KEY],
      said: ["Nothing was saved."],
      servers: [],
      key: undefined,
    });
  });

  it("asks for the key that is missing, keeps it out of the settings, and asks for none that is there", async () => {
    const { said, loaded, servers, key } = await connect("github", ["made-up"]);
    expect({ loaded, key }).toEqual({ loaded: ["github"], key: "made-up" });
    expect(said.at(-1)).toContain('"github" is ready');
    expect(JSON.stringify([said, servers])).not.toContain("made-up");
    expect((await connect("github")).asked).toEqual([]);
  });

  it("asks for the key too where an earlier version saved the server without it, and fills in a folder left open", async () => {
    const io = { env: { OMEGA_HOME: home } };
    addConnector("github", "user", io);
    expect(await connect("github", ["made-up"])).toMatchObject({
      asked: [KEY],
      loaded: ["github"],
      key: "made-up",
    });
    addConnector("filesystem", "user", io);
    expect(configuredServers("user", io)[1]!.args).toContain("<path>");
    expect((await connect("filesystem", [""])).servers.map(({ args }) => args?.at(-1))).toEqual([
      undefined,
      shop,
    ]);
  });

  it("leaves a server alone that somebody set up", async () => {
    const io = { env: { OMEGA_HOME: home } };
    addMcpServer({ name: "github", command: "my-github", args: ["--mine"] }, "user", io);
    const own = await connect("github");
    expect(own).toMatchObject({
      asked: [],
      loaded: ["github"],
      servers: [{ command: "my-github", args: ["--mine"] }],
    });
    const folders = ["-y", "@modelcontextprotocol/server-filesystem", "/srv/a", "/srv/b"];
    const half = {
      name: "fetch",
      command: "uvx",
      args: ["mcp-server-fetch", "<proxy>"],
      env: { SHOP_PIN: "1" },
    };
    addMcpServer(
      { name: "filesystem", command: "npx", args: folders, env: { NAME: "ann" } },
      "user",
      io,
    );
    addMcpServer(half, "user", io);
    const both = [await connect("filesystem"), await connect("fetch")];
    expect(both.map(({ asked, loaded }) => [asked, loaded])).toEqual([
      [[], ["filesystem"]],
      [[], ["fetch"]],
    ]);
    expect(both[0]!.said.at(-1)).toBe(
      '"filesystem" is ready. Omega can use its tools from now on.',
    ); // it may open more than one
    expect(both[1]!.servers.slice(1)).toEqual([
      { name: "filesystem", command: "npx", args: folders, env: { NAME: "ann" } },
      half,
    ]);
    addMcpServer({ name: "linear", url: "https://h.example/mcp", enabled: false }, "user", io);
    expect(await connect("linear")).toMatchObject({
      asked: [],
      loaded: [],
      said: [expect.stringContaining("/mcp enable linear")],
    });
  });

  it("says why it did not connect, and switches only a new server off", async () => {
    const failed = await connect("fetch", [], "no program uvx");
    expect(failed.said.at(-1)).toBe(
      '✗ "fetch" did not connect. It is saved, but switched off.\n  no program uvx\n  Once the cause is gone: /connect fetch',
    );
    expect(failed).toMatchObject({ loaded: [], servers: [{ name: "fetch", enabled: false }] });
    const now = await connect("fetch");
    expect(now).toMatchObject({ asked: [], loaded: ["fetch"] });
    expect(now.servers[0]!.enabled).toBeUndefined();
    setMcpSecret(KEY, "made-up", { OMEGA_HOME: home });
    addConnector("github", "user", { env: { OMEGA_HOME: home } });
    const again = await connect("github", [], "no answer");
    expect(again.said.at(-1)).toBe('✗ "github" did not connect.\n  no answer');
    expect(again.servers.find(({ name }) => name === "github")!.enabled).toBeUndefined();
  });

  it("connects filesystem with the same line when the first try failed, or when it was switched off", async () => {
    const io = { env: { OMEGA_HOME: home } };
    const failed = await connect("filesystem", ["orders"], "no network");
    expect(failed.said.at(-1)).toContain("Once the cause is gone: /connect filesystem");
    const now = await connect("filesystem");
    expect(now).toMatchObject({ asked: [], loaded: ["filesystem"] });
    expect(now.said.at(-1)).toContain('"filesystem" is ready');
    expect(now.servers[0]!.args?.at(-1)).toBe(path.join(shop, "orders"));
    expect(now.servers[0]!.enabled).toBeUndefined();
    const args = ["-y", "@modelcontextprotocol/server-filesystem", "/srv/a", "/srv/b"];
    const two = { name: "filesystem", command: "npx", args };
    addMcpServer({ ...two, enabled: false }, "user", io);
    expect(await connect("filesystem")).toMatchObject({
      asked: [],
      loaded: ["filesystem"],
      servers: [two],
    });
  });

  it("asks for another key at the next /connect when the server refused the last one, and never by itself", async () => {
    const wrong = await connect(
      "github",
      ["wrong", "never asked for by itself"],
      "refused",
      "needs-key",
    );
    expect(wrong).toMatchObject({
      asked: [KEY],
      loaded: [],
      servers: [{ name: "github", enabled: false }],
    });
    expect(wrong.said.at(-1)).toContain("Another key: /connect github");
    expect(await connect("github", [], "refused", "needs-key")).toMatchObject({
      asked: [KEY],
      said: ["Nothing was saved."],
      key: "wrong",
    });
    const right = await connect("github", ["right"], "refused", "needs-key");
    expect(right).toMatchObject({ asked: [KEY], loaded: ["github"], key: "right" });
    expect(right.servers[0]!.enabled).toBeUndefined();
    expect((await connect("github")).asked).toEqual([]);
  });

  it("does not ask for another key when the refused one comes from the shell, which goes first", async () => {
    shell = { [KEY]: "old-one" };
    for (const _ of ["first", "again"]) {
      const { asked, said, key } = await connect("github", ["right"], "refused", "needs-key");
      expect({ asked, key }).toEqual({ asked: [], key: undefined });
      expect(said.at(-1)).not.toContain("Another key");
    }
  });

  it("asks for no key that a saved server has itself, and takes a program of one's own for none of the list", async () => {
    const io = { env: { OMEGA_HOME: home } };
    const { args } = connectorById("notion")!.server;
    addMcpServer(
      { name: "notion", command: "npx", args: [...args!], env: { NOTION_TOKEN: "made-up" } },
      "user",
      io,
    );
    expect(await connect("notion")).toMatchObject({ asked: [], loaded: ["notion"] });
    const wrong = await connect("notion", ["never asked for"], "refused", "needs-key");
    expect(wrong.said.at(-1)).toBe('✗ "notion" did not connect.\n  refused');
    expect((await connect("notion", [], "refused", "needs-key")).asked).toEqual([]);
    addMcpServer({ name: "notion", command: "npx", args: ["-y", "notes-mcp"] }, "user", io);
    expect(await connect("notion")).toMatchObject({
      asked: [],
      loaded: ["notion"],
      servers: [{ args: ["-y", "notes-mcp"] }],
    });
  });

  it("saves nothing for what it cannot ask for or does not have in its list, and says what to do", async () => {
    for (const [name, words] of [
      ["sms", "needs values of yours in the line of its program"],
      ["memory", "This line adds it: /mcp add memory npx -y @modelcontextprotocol/server-memory"],
      [
        "slack",
        "Omega cannot sign in to the server of Slack yet, so it is not in the list. That is no mistake of yours.",
      ],
      ["bakery", "paste what the server's own page says"],
    ] as const) {
      expect(await connect(name)).toMatchObject({
        servers: [],
        loaded: [],
        said: [expect.stringContaining(words)],
      });
    }
  });
});

it("tells the name of a server from a part of Omega", () => {
  const names = ["github", "memory", "Playwright ", "slack"].map((name) =>
    connectorNameIn(`/connect ${name}`),
  );
  expect(names).toEqual(["github", "memory", "playwright", "slack"]);
  for (const part of [
    "",
    " setup",
    " apps",
    " messaging",
    " notifications",
    " remote",
    " setup --json",
    " github --json",
  ]) {
    expect(connectorNameIn(`/connect${part}`)).toBeUndefined();
  }
});
