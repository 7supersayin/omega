// The process that becomes another command: what it starts, and what it does before. One case really replaces a process.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { becomeCommand, commandProblem } from "./become-command.js";

const roots: string[] = [];
const cwd = process.cwd();
afterEach(() => {
  process.chdir(cwd);
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function folder(): string {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-become-")));
  roots.push(root);
  return root;
}

it("runs npm's link with this Node, and a wrapper script as it is, after the exit handlers and its children", async () => {
  const root = folder();
  writeFileSync(path.join(root, "omega-launch.cjs"), "");
  const link = path.join(root, "omega");
  symlinkSync("omega-launch.cjs", link);
  const wrapper = path.join(root, "wrapper");
  writeFileSync(wrapper, "#!/bin/sh\n");
  chmodSync(wrapper, 0o755);
  const order: unknown[] = [];
  vi.spyOn(process, "chdir").mockImplementation((dir) => void order.push(dir));
  vi.spyOn(process, "emit").mockImplementation(
    ((name: string) => (order.push(name), true)) as never,
  );
  let isWanted = true;
  const start = (command: string): Promise<void> =>
    becomeCommand(
      command,
      ["chat", "--session", "s1"],
      {
        node: process.execPath,
        env: { A: "1", B: undefined },
        cwd: root,
        isWanted: () => isWanted,
      },
      {
        endChildren: async () => void order.push("children"),
        replace: (file, args, env) =>
          void order.push([file, args.slice(process.execArgv.length), env]),
      },
    );
  await start(link);
  expect(order.slice(0, 3)).toEqual([root, "exit", "children"]);
  const [file, args, env] = order[3] as [string, string[], NodeJS.ProcessEnv];
  expect(file).toBe(process.execPath);
  expect(args.slice(-4)).toEqual([link, "chat", "--session", "s1"]);
  expect(env).toEqual({ A: "1" });
  order.length = 0;
  await start(wrapper);
  expect((order[3] as [string])[0]).toBe(wrapper);
  await expect(start("omega")).rejects.toThrow("absolute path");
  order.length = 0;
  isWanted = false; // a signal ended the chat in the last moment
  await start(link);
  expect(order).toEqual([root, "exit", "children"]);
});

it("loads nothing at the restart, when the files of this version can be gone, and nothing heavy before", () => {
  for (const name of ["become-command.ts", "chat-relaunch.ts", "own-children.ts"]) {
    const source = readFileSync(new URL(name, import.meta.url), "utf8");
    expect(source, name).not.toMatch(/\bimport\(|from "@omega\//u);
  }
});

it("says before anything is closed why a command cannot be started", () => {
  const root = folder();
  expect(commandProblem(path.join(root, "gone"))).toMatch(/is missing or cannot be run$/u);
  expect(commandProblem(root)).toMatch(/is not a file$/u);
  const wrapper = path.join(root, "wrapper");
  writeFileSync(wrapper, "#!/bin/sh\n", { mode: 0o644 });
  expect(commandProblem(wrapper)).toMatch(/is missing or cannot be run$/u);
  writeFileSync(path.join(root, "omega.mjs"), "", { mode: 0o644 });
  expect(commandProblem(path.join(root, "omega.mjs"))).toBeUndefined(); // Node only has to read it
});

it.skipIf(process.platform === "win32")(
  "keeps the process id and gives the exit code of the new program",
  () => {
    const root = folder();
    writeFileSync(
      path.join(root, "next.cjs"),
      "console.log(process.pid, process.argv[2], process.env.WORD); process.exit(7);",
    );
    // What becomeCommand does last, in a process of its own: a test runner cannot replace itself.
    writeFileSync(
      path.join(root, "first.cjs"),
      `console.log(process.pid); process.execve(process.argv[0], [process.argv[0], ${JSON.stringify(path.join(root, "next.cjs"))}, "chat"], { WORD: "here" });`,
    );
    const run = spawnSync(process.execPath, [path.join(root, "first.cjs")], { encoding: "utf8" });
    const [first, next] = run.stdout.trim().split("\n");
    expect(next).toBe(`${first} chat here`);
    expect(run.status).toBe(7);
  },
);
