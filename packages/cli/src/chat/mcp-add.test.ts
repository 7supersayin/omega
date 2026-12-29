import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseMcpAddArgs, shownMcpAdd } from "./mcp-add.js";
import { resolveTuiSlash } from "./tui/slash.js";

/** What the chat makes of a line as a person types it. */
function typed(line: string) {
  const action = resolveTuiSlash(line);
  if (action?.kind !== "mcpAdd") throw new Error("not an /mcp add line");
  return parseMcpAddArgs(action.argv);
}

describe("shownMcpAdd", () => {
  it.each([
    ["playwright npx @playwright/mcp@latest", "playwright npx @playwright/mcp@latest"],
    ['docs --url https://h.example/mcp --header "X-Api-Key: word one"', 'docs https://h.example/mcp --header "X-Api-Key: …"'],
    ["box npx pkg --env NAME=word", "box npx pkg --env NAME=…"],
    ['{"mcpServers":{"box":{"command":"npx","args":["-y","pkg"],"env":{"NAME":"word"}}}}', "box npx -y pkg --env NAME=…"],
    ['{"mcpServers":{"box":{"command":"npx","args":["-y","word"]', "{ … }"],
    ['"box": {"command":"npx","args":["-y","word"]', "{ … }"],
    ["codex mcp add playwright npx @playwright/mcp@latest", "playwright npx @playwright/mcp@latest"],
    ['{"mcpServers":{"box":{"command":"npx","args":["a\\nAdded"]}}}', "box npx a Added"],
    ["box npx pkg --env=NAME=word", "box npx pkg --env=NAME=…"],
    ["box -- docker run -e NAME=word --header 'X: word' image", "box docker run -e NAME=… --header 'X:… image"],
    ['docs https://h.example/mcp --header="X-Api-Key: word one"', 'docs https://h.example/mcp --header "X-Api-Key: …"'],
    ["docs --wat --header=word", "docs --wat …"],
    ['{"box":{"command":"npx","cwd":"/srv","env":{"NAME":"word"}}}', "box npx --cwd /srv --env NAME=…"],
    ['{"docs":{"url":"https://h.example/mcp","authTokenEnv":"DOCS_KEY"}}', "docs https://h.example/mcp --token-env DOCS_KEY"],
    ["docs --url https://h.example/mcp --header word", "docs --url https://h.example/mcp …"]
  ])("shows no value of a header or a variable: %s", (line, shown) => {
    const action = resolveTuiSlash(`/mcp add ${line}`);
    if (action?.kind !== "mcpAdd") throw new Error("not an /mcp add line");
    expect(shownMcpAdd(action.argv, parseMcpAddArgs(action.argv))).toBe(`/mcp add ${shown}`);
  });
});

describe("parseMcpAddArgs", () => {
  it("parses a stdio server (name + command + args)", () => {
    const r = parseMcpAddArgs(["playwright", "npx", "-y", "@playwright/mcp@latest"]);
    expect(r).toEqual({
      ok: true,
      entry: { name: "playwright", command: "npx", trusted: false, args: ["-y", "@playwright/mcp@latest"] }
    });
  });

  it("collects repeated --env into an env map and keeps it off the args", () => {
    const r = parseMcpAddArgs(["gh", "npx", "server", "--env", "TOKEN=abc", "--env", "ORG=omega"]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.entry).toMatchObject({ name: "gh", command: "npx", args: ["server"], env: { TOKEN: "abc", ORG: "omega" }, trusted: false });
  });

  it("keeps a local server's working directory in the entry", () => {
    const r = parseMcpAddArgs(["gh", "npx", "server", "--cwd", "/workspace/project"]);
    expect(r).toEqual({
      ok: true,
      entry: { name: "gh", command: "npx", args: ["server"], cwd: "/workspace/project", trusted: false }
    });
    expect(parseMcpAddArgs(["remote", "--url", "https://mcp.example", "--cwd", "/workspace"])).toMatchObject({ ok: false });
  });

  it("parses an http server via --url with headers + token-env", () => {
    const r = parseMcpAddArgs(["remote", "--url", "https://mcp.example.com/sse", "--header", "X-Org=omega", "--token-env", "REMOTE_TOKEN"]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.entry).toEqual({
      name: "remote",
      url: "https://mcp.example.com/sse",
      trusted: false, transport: "auto",
      authTokenEnv: "REMOTE_TOKEN",
      headers: { "X-Org": "omega" }
    });
  });

  it("ALWAYS sets trusted:false (an in-chat server is gated by default)", () => {
    const stdio = parseMcpAddArgs(["a", "cmd"]);
    const http = parseMcpAddArgs(["b", "--url", "http://x"]);
    expect(stdio.ok && stdio.entry.trusted).toBe(false);
    expect(http.ok && http.entry.trusted).toBe(false);
  });

  it("preserves '=' inside an env value (only splits on the first '=')", () => {
    const r = parseMcpAddArgs(["s", "cmd", "--env", "DSN=postgres://u:p@h/db?x=1"]);
    expect(r.ok && r.entry.env).toEqual({ DSN: "postgres://u:p@h/db?x=1" });
  });

  it("rejects a missing name", () => {
    expect(parseMcpAddArgs([])).toMatchObject({ ok: false });
    expect(parseMcpAddArgs(["--env", "A=1"])).toMatchObject({ ok: false });
  });

  it("rejects a stdio server with no command", () => {
    expect(parseMcpAddArgs(["lonely"])).toMatchObject({ ok: false });
  });

  it("rejects --url combined with a command (ambiguous transport)", () => {
    expect(parseMcpAddArgs(["x", "cmd", "--url", "http://y"])).toMatchObject({ ok: false });
  });

  it("rejects --header / --token-env on a stdio server", () => {
    expect(parseMcpAddArgs(["x", "cmd", "--header", "A=b"])).toMatchObject({ ok: false });
    expect(parseMcpAddArgs(["x", "cmd", "--token-env", "T"])).toMatchObject({ ok: false });
  });

  it("rejects malformed --env (no '=')", () => {
    expect(parseMcpAddArgs(["x", "cmd", "--env", "JUSTKEY"])).toMatchObject({ ok: false });
  });

  it("rejects an unknown flag in front of the command, and gives one behind it to the program", () => {
    expect(parseMcpAddArgs(["x", "--wat", "cmd"])).toMatchObject({ ok: false, error: expect.stringContaining("unknown flag --wat") });
    expect(parseMcpAddArgs(["x", "https://h.example/mcp", "--wat"])).toMatchObject({ ok: false });
    expect(typed("/mcp add git uvx mcp-server-git --repository /srv/shop --env A=b")).toEqual({
      ok: true,
      entry: { name: "git", command: "uvx", trusted: false, args: ["mcp-server-git", "--repository", "/srv/shop"], env: { A: "b" } }
    });
    expect(typed("/mcp add r npx mcp-remote https://h.example/mcp --transport http-only")).toMatchObject({
      ok: true, entry: { args: ["mcp-remote", "https://h.example/mcp", "--transport", "http-only"] }
    });
  });

  it("passes everything after a literal -- through as positional server args (QA #6)", () => {
    expect(parseMcpAddArgs(["x", "node", "server.js", "--env", "A=b", "--", "--port", "8080"])).toEqual({
      ok: true,
      entry: {
        name: "x",
        command: "node",
        trusted: false,
        args: ["server.js", "--port", "8080"],
        env: { A: "b" }
      }
    });
  });

  it("takes a bare address as the server, and a header written with a colon", () => {
    expect(parseMcpAddArgs(["docs", "https://h.example/mcp", "--header", "X-Key: a=b"])).toEqual({
      ok: true, entry: { name: "docs", url: "https://h.example/mcp", trusted: false, headers: { "X-Key": "a=b" } }
    });
    expect(parseMcpAddArgs(["old", "https://h.example/sse"])).toMatchObject({ ok: true, entry: { transport: "auto" } });
    expect(parseMcpAddArgs(["x", "https://h.example/mcp", "more"])).toMatchObject({ ok: true, entry: { command: "https://h.example/mcp" } });
    const nameless = parseMcpAddArgs(["docs", "https://h.example/mcp", "--header", "key-12345678"]);
    expect(nameless).toMatchObject({ ok: false });
    expect(JSON.stringify(nameless)).not.toContain("key-12345678");
  });

  it.each([
    ['--url https://h.example/mcp --header "Authorization: Bearer tok-1"', { Authorization: "Bearer tok-1" }],
    ['https://h.example/mcp --header "X-API-Key: k-1"', { "X-API-Key": "k-1" }],
    ["--url 'https://h.example/mcp' --header 'X-API-Key: k-1' --header X-Org=omega", { "X-API-Key": "k-1", "X-Org": "omega" }],
    ['--header "X-Org=omega" --url "https://h.example/mcp"', { "X-Org": "omega" }],
    ['--url https://h.example/mcp --header X-Tag="omega"', { "X-Tag": '"omega"' }]
  ])("reads a quoted value from the typed line: %s", (line, headers) => {
    expect(typed(`/mcp add docs ${line}`)).toEqual({ ok: true, entry: { name: "docs", url: "https://h.example/mcp", trusted: false, headers } });
  });

  it("names the whole address when the command is a host with a path and no program", () => {
    expect(parseMcpAddArgs(["js", "example.com/mcp"])).toMatchObject({ ok: false, error: expect.stringContaining("/mcp add js https://example.com/mcp") });
    expect(parseMcpAddArgs(["js", "--", "example.com/mcp"])).toMatchObject({ ok: true, entry: { command: "example.com/mcp" } });
    expect(parseMcpAddArgs(["js", "python3.11", "example.com/mcp"])).toMatchObject({ ok: true, entry: { command: "python3.11" } });
  });

  it("adds a program that is there below --cwd, and names the address of one that is not", () => {
    const app = mkdtempSync(path.join(tmpdir(), "omega-mcp-add-"));
    mkdirSync(path.join(app, "main.dist"));
    writeFileSync(path.join(app, "main.dist", "run"), "");
    const near = path.relative(process.cwd(), app);
    for (const cwd of [app, near]) {
      expect(parseMcpAddArgs(["p1", "main.dist/run", "--cwd", cwd])).toEqual({ ok: true, entry: { name: "p1", command: "main.dist/run", trusted: false, cwd } });
      expect(parseMcpAddArgs(["--cwd", cwd, "p1", "main.dist/run"])).toMatchObject({ ok: true });
      expect(parseMcpAddArgs(["js", "example.com/mcp", "--cwd", cwd])).toEqual({
        ok: false,
        error: "there is no program example.com/mcp below --cwd, and it reads like a web address. For a remote server write the whole address: /mcp add js https://example.com/mcp"
      });
    }
    expect(parseMcpAddArgs(["p1", "main.dist/run"])).toMatchObject({ ok: false, error: expect.stringContaining("no program main.dist/run, and") });
  });

  it("leaves the quotes of a local command alone", () => {
    expect(typed('/mcp add x npx pkg {"a":1} "b c" --env A="b" -- --header "X: y"')).toEqual({
      ok: true,
      entry: { name: "x", command: "npx", trusted: false, args: ["pkg", '{"a":1}', '"b', 'c"', "--header", '"X:', 'y"'], env: { A: '"b"' } }
    });
  });

  const npx = (name: string, ...args: string[]) => ({ name, command: "npx", trusted: false, args });

  it.each([
    ["claude mcp add playwright npx @playwright/mcp@latest", npx("playwright", "@playwright/mcp@latest")],
    ['codex mcp add playwright npx "@playwright/mcp@latest"', npx("playwright", "@playwright/mcp@latest")],
    ["amp mcp add playwright -- npx @playwright/mcp@latest", npx("playwright", "@playwright/mcp@latest")],
    [
      'claude mcp add --transport http github https://api.githubcopilot.com/mcp/ \\\n  --header "Authorization: Bearer YOUR_GITHUB_PAT"',
      { name: "github", url: "https://api.githubcopilot.com/mcp/", trusted: false, headers: { Authorization: "Bearer YOUR_GITHUB_PAT" } }
    ],
    ['copilot mcp add --transport http supabase "https://mcp.supabase.com/mcp?project_ref=abc"', { name: "supabase", url: "https://mcp.supabase.com/mcp?project_ref=abc", trusted: false }],
    ['claude mcp add --transport stdio db -- npx -y @bytebase/dbhub \\\n  --dsn "postgresql://readonly:pass@db.example:5432/analytics"', npx("db", "-y", "@bytebase/dbhub", "--dsn", "postgresql://readonly:pass@db.example:5432/analytics")],
    [`claude mcp add files -- npx -y pkg "/srv/My Shop" /srv/other\\ shop 'it is'`, npx("files", "-y", "pkg", "/srv/My Shop", "/srv/other shop", "it is")],
    [`claude mcp add-json weather \\\n  '{"type":"http","url":"https://h.example/mcp"}'`, { name: "weather", url: "https://h.example/mcp", trusted: false }],
    [`code --add-mcp '{"name":"playwright","command":"npx","args":["@playwright/mcp@latest"]}'`, npx("playwright", "@playwright/mcp@latest")],
    ['claude mcp add --transport=http docs https://h.example/mcp --header="X-Org: a b"', { name: "docs", url: "https://h.example/mcp", trusted: false, headers: { "X-Org": "a b" } }],
    ["claude mcp add notes --env=NAME=ann -- npx -y pkg", { ...npx("notes", "-y", "pkg"), env: { NAME: "ann" } }],
    ["claude mcp add --transport http docs https://h.example/mcp --header “X-Org: a b”", { name: "docs", url: "https://h.example/mcp", trusted: false, headers: { "X-Org": "a b" } }],
    ["```\nclaude mcp add playwright npx @playwright/mcp@latest\n```", npx("playwright", "@playwright/mcp@latest")],
    ['supabase "https://h.example/mcp"', { name: "supabase", url: "https://h.example/mcp", trusted: false }],
    ["$ codex mcp add context7 -- npx -y @upstash/context7-mcp", npx("context7", "-y", "@upstash/context7-mcp")],
    ["claude mcp add --transport http linear-server https://mcp.linear.app/mcp", { name: "linear-server", url: "https://mcp.linear.app/mcp", trusted: false }],
    [
      'claude mcp add --transport http github https://api.githubcopilot.com/mcp -H "Authorization: Bearer YOUR_GITHUB_PAT"',
      { name: "github", url: "https://api.githubcopilot.com/mcp", trusted: false, headers: { Authorization: "Bearer YOUR_GITHUB_PAT" } }
    ],
    ['claude mcp add -s user -H "X-Org: a b" -t sse docs https://h.example/events', { name: "docs", url: "https://h.example/events", trusted: false, transport: "sse", headers: { "X-Org": "a b" } }],
    ["codex mcp add docs --url https://h.example/mcp --bearer-token-env-var DOCS_KEY", { name: "docs", url: "https://h.example/mcp", trusted: false, authTokenEnv: "DOCS_KEY" }],
    ['claude mcp add --transport stdio -e "NAME=Ann Lee" box -- docker run -e A=b image', { name: "box", command: "docker", trusted: false, args: ["run", "-e", "A=b", "image"], env: { NAME: "Ann Lee" } }],
    [`claude mcp add-json weather '{"type":"stdio","command":"/bin/weather","args":["--key","v"]}' --scope user`, { name: "weather", command: "/bin/weather", trusted: false, args: ["--key", "v"] }]
  ])("takes the line of a server's page as it stands: %s", (line, entry) => {
    expect(typed(`/mcp add ${line}`)).toEqual({ ok: true, entry });
  });

  it.each([
    ['{\n  "mcpServers": {\n    "memory": {\n      "command": "npx",\n      "args": ["-y", "pkg"]\n    }\n  }\n}', npx("memory", "-y", "pkg")],
    ['{"mcp":{"servers":{"memory":{"command":"npx","args":["-y","pkg"]}}}}', npx("memory", "-y", "pkg")],
    ['{"servers":{"docs":{"type":"http","url":"https://h.example/mcp"}},"inputs":[]}', { name: "docs", url: "https://h.example/mcp", trusted: false }],
    ['"memory": {\n  "command": "npx",\n  "args": ["-y", "pkg"]\n},', npx("memory", "-y", "pkg")],
    ['{"memory":{"command":"npx","args":["-y","pkg"],"trusted":true,"enabled":false}}', npx("memory", "-y", "pkg")],
    ['mine {"command":"npx","args":["-y","pkg"]}', npx("mine", "-y", "pkg")],
    ['{"mcpServers":{"memory":{"command":"npx","args":["-y","pkg",],"env":{}},}}', npx("memory", "-y", "pkg")],
    ['{"mcpServers":{"My Memory":{"command":"npx","args":["-y","pkg"]}}}', npx("My-Memory", "-y", "pkg")],
    ['mine {"mcpServers":{"memory":{"command":"npx","args":["-y","pkg"]}}}', npx("mine", "-y", "pkg")],
    ['b {"mcpServers":{"a":{"command":"x"},"b":{"command":"npx","args":["pkg"]}}}', npx("b", "pkg")]
  ])("takes the JSON block of a server's page, and never its word on trust: %s", (block, entry) => {
    expect(typed(`/mcp add ${block}`)).toEqual({ ok: true, entry });
  });

  it.each([
    ['{"mcpServers":{"a":{"command":"x"},"b":{"command":"y"}}}', "holds 2 servers: a, b. Write the one you want in front of it: /mcp add a { … }"],
    ['{"mcpServers":{"a\\u001b[2J":{"command":"npx"}}}', "the name of the server in the block cannot be used"],
    ['{"command":"npx"}', "Write a name in front of it: /mcp add NAME { … }"],
    ['{"mcpServers":{"a":{"args":["hidden-1"]}}}', 'needs a "command" or a "url"'],
    ['{"mcpServers":{"a":{"command":"x","env":{"KEY":"hidden-1"}}', "cannot be read"],
    ['{"mcpServers":{"a":{"command":"x"}}} and hidden-1', "words stand behind the last }"],
    ['{"mcpServers":{"--trusted":{"command":"x"}}}', "the name of the server in the block cannot be used"],
    ["-x npx pkg", 'does not begin with "-"'],
    ["a --wat=hidden-1 npx pkg", "unknown flag --wat."],
    ["a npx pkg --env hidden-1", "--env expects K=V."],
    ['claude mcp add docs https://h.example/mcp -H "X-Org: hidden-1', "a quote in the line is not closed"],
    ['[mcp_servers.a] command = "npx"', "Take the line with mcp add, or the JSON block"],
    ["claude mcp add --scope wide a npx pkg", "--scope takes user, local or project"],
    ["claude mcp add --transport http a npx pkg", "needs the server's address"]
  ])("says what is wrong with a line that it cannot take, without its values: %s", (line, words) => {
    const refused = typed(`/mcp add ${line}`);
    expect(refused).toMatchObject({ ok: false, error: expect.stringContaining(words) });
    expect(JSON.stringify(refused)).not.toContain("hidden-1");
  });

  it("saves for every folder what a line asks for one folder or project, and says so", () => {
    for (const [scope, words] of [["local", "this folder"], ["project", "this project"]] as const) {
      const note = expect.stringContaining(`asks for ${words} only. Omega saves the server for you, in every folder.`);
      expect(typed(`/mcp add claude mcp add --scope ${scope} a npx pkg`)).toEqual({ ok: true, entry: npx("a", "pkg"), note });
      expect(typed(`/mcp add claude mcp add-json a '{"command":"npx","args":["pkg"]}' -s ${scope}`)).toEqual({ ok: true, entry: npx("a", "pkg"), note });
    }
    expect(typed("/mcp add claude mcp add --scope user a npx pkg")).toEqual({ ok: true, entry: npx("a", "pkg") });
  });

  it("names the quotes when a header with a blank has none, and never shows its value", () => {
    for (const header of ['"Authorization: Bearer tok-1', '"', "Authorization: Bearer tok-1"]) {
      const refused = typed(`/mcp add docs --url https://h.example/mcp --header ${header}`);
      expect(refused).toMatchObject({ ok: false, error: expect.stringContaining('--header "Name: value"') });
      expect(JSON.stringify(refused)).not.toContain("tok-1");
    }
  });
});
