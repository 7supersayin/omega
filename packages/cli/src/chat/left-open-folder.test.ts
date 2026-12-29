import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { recordDirectoryTrustDecision } from "./directory-trust.js";
import { trustCeremonyNeededAfterArgv } from "./directory-trust-argv.js";
import {
  forgetLeftOpen,
  isLeftOpen,
  leftOpenPath,
  noteLeftOpen,
  staysUnasked,
} from "./left-open-folder.js";
import { startSafetyLine } from "./start-safety-line.js";
import { nextStartHere, startWithoutQuestion } from "./trust-answer-kept.js";

const base = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-left-")));
let made = 0;
function setup() {
  const home = path.join(base, `ada-${(made += 1)}`),
    workspaceRoot = path.join(home, "shop");
  mkdirSync(path.join(workspaceRoot, ".omega"), { recursive: true });
  const env = { HOME: home, OMEGA_HOME: path.join(home, ".omega") };
  return {
    workspaceRoot,
    env,
    put: (name: string, text: string) => writeFileSync(path.join(workspaceRoot, name), text),
  };
}
const HOOK = (command: string): string =>
  JSON.stringify({ hooks: { PreToolUse: [{ hooks: [{ type: "command", command }] }] } });

describe("a folder whose question was left open by a message", () => {
  it("is not asked about after the second time, and a start says so", async () => {
    const folder = setup();
    const { workspaceRoot, env } = folder;
    expect([
      await staysUnasked(folder),
      nextStartHere(workspaceRoot, env),
      existsSync(leftOpenPath(env)),
    ]).toEqual([false, "asks again", false]);
    await noteLeftOpen(folder);
    expect([await staysUnasked(folder), startWithoutQuestion(workspaceRoot, env)]).toEqual([
      false,
      undefined,
    ]);
    await noteLeftOpen(folder);
    expect([
      await staysUnasked(folder),
      startWithoutQuestion(workspaceRoot, env),
      nextStartHere(workspaceRoot, env),
    ]).toEqual([true, "left", "does not trust it"]);
    expect(trustCeremonyNeededAfterArgv({}, { workspaceRoot, env })).toBe(true); // it has no answer all the same
    const line = { mode: "default", trusted: false, place: "left", trustFix: "/trust" } as const;
    expect(startSafetyLine(line)).toBe(
      "Omega asks before it does more than read here. This folder is not trusted yet. /trust changes that.",
    );
    expect(startSafetyLine(line, "It")).toBe(
      "It asks before it does more than read here. This folder is not trusted yet. /trust changes that.",
    );
    expect(startSafetyLine({ ...line, withheldFiles: ["AGENTS.md"] }, "It")).toBe(
      "It asks before it does more than read here. AGENTS.md is not used until you trust this folder: /trust",
    );
  });

  it.each([
    ["a hook", ".omega/hooks.json", HOOK("npm run check")],
    [
      "a model service",
      ".omega/models.json",
      JSON.stringify({
        providers: { team: { baseUrl: "https://llm.example.com/v1", models: [{ id: "t1" }] } },
      }),
    ],
    ["a setting", ".omega/chat.config.json", JSON.stringify({ permissionMode: "full-access" })],
  ])("is asked about again when it brings something new: %s", async (_what, name, text) => {
    const folder = setup();
    for (let time = 0; time < 2; time += 1) await noteLeftOpen(folder);
    folder.put("AGENTS.md", "Be kind.\n"); // that is only read
    expect(await staysUnasked(folder)).toBe(true);
    folder.put(name, text);
    expect(await staysUnasked(folder)).toBe(false);
    await noteLeftOpen(folder); // the first time for what is there now
    expect(await staysUnasked(folder)).toBe(false);
    await noteLeftOpen(folder);
    expect(await staysUnasked(folder)).toBe(true);
  });

  it("is asked about again when a hook runs something else", async () => {
    const folder = setup();
    folder.put(".omega/hooks.json", HOOK("npm run check"));
    for (let time = 0; time < 2; time += 1) await noteLeftOpen(folder);
    expect(await staysUnasked(folder)).toBe(true);
    folder.put(".omega/hooks.json", HOOK("npm run other"));
    expect(await staysUnasked(folder)).toBe(false);
  });

  it("an answer ends it, /trust reset too, and a damaged file asks", async () => {
    const folder = setup();
    const { workspaceRoot, env } = folder;
    for (let time = 0; time < 3; time += 1) await noteLeftOpen(folder);
    recordDirectoryTrustDecision({ workspaceRoot, decision: "reduced", sessionId: "s", env });
    expect(startWithoutQuestion(workspaceRoot, env)).toBeUndefined();
    forgetLeftOpen(folder);
    expect(isLeftOpen(folder)).toBe(false);
    for (const text of [
      "",
      "[]",
      '{"folders":7}',
      `{"folders":{${JSON.stringify(workspaceRoot)}:{"times":"9","brings":"x"}}}`,
    ]) {
      writeFileSync(leftOpenPath(env), text);
      expect(isLeftOpen(folder)).toBe(false);
    }
    await noteLeftOpen(folder);
    expect(JSON.parse(readFileSync(leftOpenPath(env), "utf8"))).toMatchObject({
      version: 1,
      folders: { [workspaceRoot]: { times: 1 } },
    });
  });
});
