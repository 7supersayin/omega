/** A line in which one program starts the next, again and again: it is read in a bounded time, and what was not read is never taken for harmless. */
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { commandsStartedBy, commandsWrittenIn } from "./commands-for-rules.js";
import { LocalSandbox } from "./sandbox.js";

const LETTERS = 120_000; // Linux takes at most 131,072 bytes in one argument of a program
/** About a second here; a slow computer has room. */
const MOST_MS = 20_000;

let root: string;
let sandbox: LocalSandbox;
beforeAll(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-programs-in-programs-")));
  sandbox = new LocalSandbox({
    mode: "local",
    root,
    commandDenylist: ["shutdown"],
    antiLeak: { forbiddenPaths: [".git"] },
  });
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

const line = (unit: string, letters: number): string =>
  unit.repeat(Math.ceil(letters / unit.length));
const started = (command: string) =>
  commandsStartedBy({
    argv: ["bash", "-lc", command],
    line: command,
    cwd: root,
    env: { PATH: process.env["PATH"] },
  });
const asked = (command: string) =>
  sandbox.inspectCommand({ command: "bash", args: ["-lc", command] });

const CHAINS = [
  "xargs ",
  "xargs -I{} ",
  "xargs env ",
  "xargs sudo ",
  "find . -exec ",
  "find . -execdir ",
  "find . -ok ",
  "find . -exec env ",
  "find . -exec xargs ",
  "timeout 1 xargs find . -exec ",
  "strace -f find . -exec ",
  "sudo ",
  "env ",
  "env A=1 ",
  "nice ",
  "timeout 1 ",
  "nohup ",
  "$(",
];
const OTHERS = ["sh -c ", "sh -c '", "xargs sh -c ", "eval ", "flock /tmp/l ", "echo a; ", "( "];

describe("a line of programs that start programs", () => {
  it.each([...CHAINS, ...OTHERS])(
    "of %j is read in a bounded time",
    async (unit) => {
      const command = line(unit, LETTERS);
      const from = performance.now();
      const found = await started(command);
      const { refusal, unresolved } = await asked(command);
      expect(performance.now() - from).toBeLessThan(MOST_MS);
      if (OTHERS.includes(unit)) return;
      // A rule may name a program that was not reached, so nobody may take the line for read.
      expect(found.unread).toBe(true);
      expect(refusal !== undefined || unresolved.length > 0).toBe(true);
    },
    120_000,
  );

  it.each(["xargs ", "find . -exec ", "xargs env ", "find . -exec xargs "])(
    "of %j shows the last one, or says that it was not reached",
    async (unit) => {
      for (const count of [1, 5, 100, 1_000, 3_000]) {
        const { commands, unread } = await started(`${unit.repeat(count)}git push`);
        expect([count, commands.includes("git push") || unread]).toEqual([count, true]);
      }
      expect((await started(`${unit.repeat(100)}git push`)).commands).toContain("git push");
    },
    120_000,
  );

  it.each(["xargs ", "find . -exec "])(
    "of very many %j counts as not read to its end, and a short one does not",
    async (unit) => {
      const isUnread = async (count: number): Promise<boolean> =>
        (await asked(`${unit.repeat(count)}ls`)).refusal?.includes("too long to check") === true;
      expect([await isUnread(3), await isUnread(5_000)]).toEqual([false, true]);
    },
    60_000,
  );

  it("finds a program that may not run also behind more of them than are followed", async () => {
    for (const count of [1, 100, 5_000])
      expect([count, (await asked(`${"xargs ".repeat(count)}shutdown now`)).refusal]).toEqual([
        count,
        expect.stringContaining("shutdown"),
      ]);
  });

  it("keeps a long list of files in one command as it is", async () => {
    const files = Array.from({ length: 10_000 }, (_, at) => `src/a${at}.ts`).join(" ");
    const { commands, unread } = await started(`git ls-files -z | xargs -0 nice rm ${files}`);
    expect(unread).toBe(false);
    expect(commands).toContain(`rm ${files}`);
    expect(commandsWrittenIn(`rm ${files}`)).toEqual({ commands: [`rm ${files}`], unread: false });
  });
});
