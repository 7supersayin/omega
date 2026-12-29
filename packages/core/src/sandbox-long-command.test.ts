/** A command whose text is very long: the check of its words, and the words for one this system cannot start. */
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LocalSandbox } from "./sandbox.js";

let root = "";
let sandbox: LocalSandbox;
beforeAll(async () => {
  root = await realpath(await mkdtemp(path.join(tmpdir(), "omega-long-command-")));
  await writeFile(path.join(root, ".env"), "A=1\n");
  sandbox = new LocalSandbox({ root, antiLeak: { forbiddenPaths: [".env"] } });
});
afterAll(async () => {
  await sandbox.dispose();
  await rm(root, { recursive: true, force: true });
});
const refusal = async (line: string) =>
  (await sandbox.inspectCommand({ command: "bash", args: ["-lc", line], cwd: "." })).refusal;

describe("a word that the line holds many times", () => {
  const text = "a b 'c' d=e\n".repeat(3_000);

  it.each([
    ["behind the text", `python3 - <<'PY'\n${text}PY\ncat .env`],
    ["in the text", `python3 - <<'PY'\n${text}open('.env')\n${text}PY`],
    // a word may name a file for git only
    ["for git, after another command said it", "echo HEAD:.env\ngit show HEAD:.env"],
    ["for git, before another command says it", "git show HEAD:.env\necho HEAD:.env"],
  ])("a protected file is found %s", async (_where, line) => {
    expect(await refusal(line)).toContain(".env");
  });

  it("nothing is refused without one", async () => {
    expect(await refusal(`python3 - <<'PY'\n${text}PY`)).toBeUndefined();
  });

  it("a text to search for is read to its end", async () => {
    expect(await refusal(`grep -c 'x y ${"x y ".repeat(40_000)}' notes.txt`)).toBeUndefined();
  });
});

it("a command this system cannot start says so, and what to do", async () => {
  const result = await sandbox.run({
    command: "bash",
    args: ["-lc", `: ${"x".repeat(1_200_000)}`],
    cwd: ".",
  });
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("nothing of it ran");
  expect(result.stderr).toContain("Write the long text to a file first");
});
