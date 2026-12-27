/**
 * A script starts `omega chat` or `omega run` where Omega has something to say beside the result: a config that is broken
 * or of an earlier version, an update that waits. Its stdout is the one of a start without all that.
 */
import { spawn } from "node:child_process";
import {
  closeSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const CLI = path.resolve(import.meta.dirname, "../../dist/index.js");
const root = mkdtempSync(path.join(tmpdir(), "omega-script-notices-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const COMMANDS = {
  "chat -p": { args: ["chat", "-p", "hi", "--backend", "echo"] },
  "chat with a prompt": { args: ["chat", "--backend", "echo", "hi"] },
  "a piped chat": { args: ["chat", "--backend", "echo"], input: "hi\n" },
  "chat -p --json": { args: ["chat", "-p", "hi", "--json", "--backend", "echo"] },
  "a piped chat --json": { args: ["chat", "--json", "--backend", "echo"], input: "hi\n" },
  run: { args: ["run", "--spec", "omega.agent.json", "--input", "hi"] },
} satisfies Record<string, { readonly args: readonly string[]; readonly input?: string }>;
type Command = keyof typeof COMMANDS;

/** What lies in the home and in the project, and what the chat says about it. */
const STATES = {
  "nothing to say": { home: {}, project: {}, says: [] },
  "a broken config": {
    home: { "config.json": "{broken" },
    project: { "chat.config.json": "{broken" },
    says: ["user chat config ignored", "project chat config ignored"],
  },
  "a config of an earlier version": {
    home: { "config.json": JSON.stringify({ chat: { learning: false } }) },
    project: {
      "chat.config.json": JSON.stringify({
        learning: true,
        permissionMode: "full-access",
        mcpServers: [{ name: "example", command: "example" }],
      }),
    },
    says: ["learning=true", "permissionMode relaxation", "1 MCP server(s)"],
  },
  "an update that waits": {
    home: {
      "update-check.json": JSON.stringify({ lastCheck: Date.now(), behind: 3 }),
    },
    project: {},
    says: ["3 updates available"],
  },
} satisfies Record<
  string,
  {
    readonly home: Readonly<Record<string, string>>;
    readonly project: Readonly<Record<string, string>>;
    readonly says: readonly string[];
  }
>;
type State = keyof typeof STATES;

interface Result {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

let starts = 0;
/** One start in a home and a project of its own. `joined`: both streams go to one place, as with `2>&1`. */
async function start(command: Command, state: State, joined = false): Promise<Result> {
  const folder = path.join(root, `${(starts += 1)}`);
  const [home, project] = [path.join(folder, "home"), path.join(folder, "project")];
  mkdirSync(home, { recursive: true, mode: 0o700 });
  mkdirSync(path.join(project, ".omega"), { recursive: true });
  const { home: inHome, project: inProject } = STATES[state];
  for (const [name, text] of Object.entries(inHome)) writeFileSync(path.join(home, name), text);
  for (const [name, text] of Object.entries(inProject))
    writeFileSync(path.join(project, ".omega", name), text);
  writeFileSync(
    path.join(project, "omega.agent.json"),
    JSON.stringify({ id: "example", name: "Example", model: "echo", instructions: "Say hi." }),
  );
  const files = [path.join(folder, "stdout"), path.join(folder, "stderr")] as const;
  const out = openSync(files[0], "w");
  const err = joined ? out : openSync(files[1], "w");
  const { args, input = "" }: { readonly args: readonly string[]; readonly input?: string } =
    COMMANDS[command];
  const child = spawn(process.execPath, [CLI, ...args], {
    cwd: project,
    stdio: ["pipe", out, err],
    env: {
      PATH: process.env["PATH"],
      HOME: folder,
      OMEGA_HOME: home,
      OMEGA_TELEMETRY: "0",
      TMPDIR: folder,
    },
  });
  child.stdin!.end(input);
  const code = await new Promise<number | null>((resolve) => child.on("close", resolve));
  for (const opened of new Set([out, err])) closeSync(opened);
  /** What differs between two starts that say the same. */
  const tidy = (text: string) =>
    text
      .replaceAll(folder, "<folder>")
      .replace(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/gu, "<id>");
  const read = (file: string) => tidy(readFileSync(file, "utf8"));
  return { code, stdout: read(files[0]), stderr: joined ? "" : read(files[1]) };
}
const lastLine = (text: string) => text.trimEnd().split("\n").at(-1);
const isJson = (command: Command) => command.endsWith("--json");

describe.each(Object.keys(COMMANDS) as Command[])("%s", (command) => {
  let usual: Result;
  beforeAll(async () => {
    usual = await start(command, "nothing to say");
  }, 60_000);

  it.each((Object.keys(STATES) as State[]).slice(1))(
    "%s",
    async (state) => {
      const [apart, joined] = await Promise.all([
        start(command, state),
        start(command, state, true),
      ]);
      expect(apart.code).toBe(usual.code);
      expect(joined.code).toBe(usual.code);
      const says: readonly string[] = STATES[state].says;
      if (isJson(command)) {
        const records = apart.stdout.trimEnd().split("\n");
        for (const record of records)
          expect(() => JSON.parse(record) as unknown, record).not.toThrow();
        // The warnings of a config are a record there, before the one of the turn, as in every 1.x.
        const warned = state !== "an update that waits";
        expect(records.filter((record) => record.startsWith('{"configWarnings"'))).toHaveLength(
          warned ? 1 : 0,
        );
        if (warned) for (const text of says) expect(records[0]).toContain(text);
        expect(records).toHaveLength(warned ? 2 : 1);
        return;
      }
      expect(apart.stdout).toBe(usual.stdout);
      if (command !== "run") for (const text of says) expect(apart.stderr).toContain(text);
      // A script that reads both streams as one finds the same line at the end.
      if (command !== "run") expect(lastLine(joined.stdout)).toBe(lastLine(usual.stdout));
    },
    60_000,
  );
});
