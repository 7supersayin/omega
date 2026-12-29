/** Long outputs that Omega stored in the project (`.tool-output`) are left out of its searches, without a word. Whoever names the folder reads it. */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createBaselineBashTools, type JsonObject, LocalSandbox } from "@omega/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chatSearchTool } from "./agent-runtime.js";
import { withReplacedParts } from "./plain-command-line.js";
import { chatSandboxPolicy } from "./sandbox-policy.js";
import { changesOfSearches, saysLeftOut } from "./yes-kinds.js";

const STORED = ".tool-output/1798400000000-shell-stdout-abc-9b.txt";
let root: string;
beforeAll(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-own-outputs-")));
  for (const name of [STORED, "src/a.ts"]) {
    mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    writeFileSync(path.join(root, name), `MARK <${name}>\n`);
  }
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

const HAS_RG = spawnSync("rg", ["--version"]).status === 0;
const found = (line: string): string[] => {
  const runs = withReplacedParts(line, changesOfSearches(root, line, undefined));
  const { stdout } = spawnSync("bash", ["-c", runs], { cwd: root, encoding: "utf8" });
  return [STORED, "src/a.ts"].filter((name) => stdout.includes(`<${name}>`));
};

describe("a search in a line", () => {
  it.each(["grep -rn MARK .", "grep -r MARK", "grep -rn MARK . | head -5"])("%s", (line) => {
    expect(found(line)).toEqual(["src/a.ts"]);
    expect(saysLeftOut(root, line)).toBeUndefined();
  });
  it.each([
    "grep -rn MARK .tool-output",
    "grep -rn MARK ./.tool-output/",
    `grep -rn MARK ${STORED}`,
    `grep -n MARK ${STORED}`,
  ])("%s reads what it names", (line) => expect(found(line)).toEqual([STORED]));
  it.skipIf(!HAS_RG)("rg MARK .tool-output reads what it names", () =>
    expect(found("rg MARK .tool-output --no-ignore")).toEqual([STORED]),
  );
});

describe("Omega's own search tools", () => {
  const tools = [...createBaselineBashTools({ loginShell: false }), chatSearchTool()];
  const run = async (name: string, input: JsonObject) =>
    (await tools
      .find((one) => one.name === name)!
      .execute(input, { sandbox: new LocalSandbox(chatSandboxPolicy(root)) } as never)) as unknown;

  it("pass over it and do not speak of it", async () => {
    const all = { includeHidden: true, includeIgnored: true };
    const result = JSON.stringify(await run("grep", { pattern: "MARK", ...all }));
    expect(result).toContain("<src/a.ts>");
    expect(result).not.toContain(".tool-output");
  });
  it("search it when it is named, and read a file of it", async () => {
    const all = { includeHidden: true, includeIgnored: true };
    const named = await run("grep", { pattern: "MARK", path: ".tool-output", ...all });
    expect(JSON.stringify(named)).toContain(`<${STORED}>`);
    expect(await new LocalSandbox(chatSandboxPolicy(root)).readFile(STORED)).toContain(
      `<${STORED}>`,
    );
  });
});
