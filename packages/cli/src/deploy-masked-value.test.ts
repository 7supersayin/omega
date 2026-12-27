import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { deployCommand, parseEnvFile } from "./deploy-command.js";

// The real commands against a control plane of before 24 December 2026: it shows "[redacted]" in place of every value, and stores whatever it is sent.
const BASE = "http://127.0.0.1:43126";
const ID = "dep-0123456789abcdef";
const ROUTE = "/workspace/deployments";
const folders: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(folders.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function setup() {
  const stored: Record<string, string> = { TONE: "plain-value-a", LEVEL: "plain-value-b" };
  const sent: string[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const { pathname } = new URL(String(input));
    if (init?.method !== "GET") {
      sent.push(`${init?.method} ${pathname}`);
      const body = JSON.parse(String(init?.body)) as { set?: object; env?: object };
      Object.assign(stored, body.set ?? body.env);
    }
    const env = Object.fromEntries(Object.keys(stored).map((name) => [name, "[redacted]"]));
    const view = {
      id: ID,
      name: "sample",
      revision: 1,
      status: "live",
      url: null,
      studioUrl: null,
      message: null,
      liveRevision: 1,
      revisions: [{ revision: 1, status: "live", env, secretRefs: ["WORD"] }],
    };
    return Response.json(
      pathname === ROUTE && init?.method === "GET" ? { deployments: [view] } : view,
    );
  });
  const dir = await mkdtemp(path.join(tmpdir(), "omega-masked-value-"));
  folders.push(dir);
  const token = path.join(dir, "token");
  await writeFile(token, "synthetic-token\n", { mode: 0o600 });
  const project = path.join(dir, "project");
  await mkdir(project);
  const file = (name: string, text: string) => writeFile(path.join(project, name), text);
  await file("package.json", JSON.stringify({ name: "sample", private: true, type: "module" }));
  await file("agent.mjs", "export const graph = {};\n");
  const graphs = { agent: "./agent.mjs:graph" };
  await file("langgraph.json", JSON.stringify({ graphs }));
  const run = async (...args: string[]) => {
    const lines: string[] = [];
    const print = (line: string) => void lines.push(line);
    const code = await deployCommand(args, { print, printError: print, env: {} });
    return { code, text: lines.join("\n") };
  };
  const remote = ["--control-plane", BASE, "--token-file", token, "--name", "sample"];
  const pulled = path.join(dir, "pulled.env");
  return { stored, sent, run, remote, pulled, project, file, graphs };
}

describe("a value that a control plane does not show", () => {
  it("is not written by env pull: the name is a comment, and the command says so", async () => {
    const { run, remote, pulled } = await setup();
    const { code, text } = await run("env", "pull", ...remote, "--out", pulled);
    expect(code).toBe(0);
    expect(text).toContain("Wrote 0 variables (1 secrets listed without values) to");
    expect(text).toContain(
      "does not show the value of a setting. 2 stand in the file as a comment",
    );
    expect(text).toContain("without a value: LEVEL, TONE.");
    const written = await readFile(pulled, "utf8");
    expect(parseEnvFile(written)).toEqual({});
    expect(written).not.toContain("redacted");
    expect(written).toContain(
      "# LEVEL=  (setting on the deployment; this control plane does not show its value)\n# TONE=  (setting",
    );
    const { text: json } = await run("env", "pull", ...remote, "--out", pulled, "--yes", "--json");
    expect(JSON.parse(json)).toMatchObject({
      variables: { count: 0, names: [] },
      masked: { count: 2, names: ["LEVEL", "TONE"] },
    });
  });

  it("is refused by env set, from a file that was pulled before and from the command line", async () => {
    const { stored, sent, run, remote, pulled } = await setup();
    const before = { ...stored };
    await writeFile(pulled, "LEVEL='[redacted]'\nNEW=c\nTONE='[redacted]'\n");
    const file = await run("env", "set", ...remote, "--env-file", pulled, "--yes");
    expect(file).toEqual({
      code: 1,
      text: "Nothing was sent: LEVEL, TONE would get the text [redacted], which a control plane shows in place of a value. Give the real values, or leave them out.",
    });
    const typed = await run("env", "set", ...remote, "TONE=[redacted]", "NEW=c", "--yes");
    expect(typed.text).toContain("Nothing was sent: TONE would get the text [redacted]");
    expect(typed.text).toContain("Give the real value, or leave it out.");
    expect(sent).toEqual([]);
    expect(stored).toEqual(before);
    // One real value on the command line wins over the file's line, so only the other one is left to refuse.
    const one = await run("env", "set", ...remote, "--env-file", pulled, "TONE=d", "--yes");
    expect(one.text).toContain("Nothing was sent: LEVEL would");
  });

  it("is refused by a deploy, wherever it stands", async () => {
    const { sent, run, remote, pulled, project, file, graphs } = await setup();
    const words = "Nothing was sent: TONE would get the text [redacted]";
    const deploy = (...args: string[]) => run("--project", project, ...args);
    expect((await deploy(...remote, "--env", "TONE=[redacted]")).text).toContain(words);
    await writeFile(pulled, "TONE='[redacted]'\n");
    expect((await deploy("--local-docker", "--env-file", pulled)).text).toContain(words);
    await file("langgraph.json", JSON.stringify({ graphs, env: { TONE: "[redacted]" } }));
    expect((await deploy(...remote)).text).toContain(words);
    await file("langgraph.json", JSON.stringify({ graphs, env: ".env" }));
    await file(".env", 'TONE="[redacted]"\n');
    expect(await deploy(...remote)).toMatchObject({
      code: 1,
      text: expect.stringContaining(words),
    });
    expect(sent).toEqual([]);
  });

  it("is that one text alone: a value that only holds it goes out", async () => {
    const { stored, run, remote } = await setup();
    const { code } = await run(
      "env",
      "set",
      ...remote,
      "TONE=[REDACTED]",
      "LEVEL=a [redacted]",
      "--yes",
    );
    expect(code).toBe(0);
    expect(stored).toEqual({ TONE: "[REDACTED]", LEVEL: "a [redacted]" });
  });
});
