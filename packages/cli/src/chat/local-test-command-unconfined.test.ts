// `/test` and `/lint` run a line that the project wrote. Where the shell is not isolated they follow the rule of the agent's own
// commands, once the chat asks for them, and the help says that they ask only where they do.
import type { LocalSandbox } from "@omega/core";
import { describe, expect, it, vi } from "vitest";
import { createLocalWorkflowSlashCommands } from "./local-workflow-surface.js";
import * as posture from "./shell-confinement-posture.js";

// vitest.setup.ts pins an isolated shell for every test of the chat; this file is about the ones that are not.
vi.mock("./shell-confinement-posture.js", async (importOriginal) => await importOriginal());

const surface = (asksWhereNotIsolated?: true) => {
  const lines: unknown[][] = [];
  const commands = createLocalWorkflowSlashCommands<undefined>({
    io: { stdout: { write: () => true } },
    json: false,
    workspaceRoot: "/workspace",
    runShell: async (...line) => void lines.push(line),
    listFiles: async () => undefined,
    ...(asksWhereNotIsolated === undefined ? {} : { asksWhereNotIsolated }),
  });
  const named = (name: string) => commands.find((command) => command.name === name)!;
  return { lines, named };
};

describe("/test and /lint", () => {
  it("hand their line over under the rule of the agent's own commands; a line of one's own is not under it", async () => {
    const { lines, named } = surface();
    await named("/test").run("/test npm test", undefined);
    await named("/lint").run("/lint npm run lint --json", undefined);
    await named("/run").run("/run npm test", undefined);
    await named("/git").run("/git status", undefined);
    expect(lines).toEqual([
      ["npm test", false, "/test"],
      ["npm run lint", true, "/lint"],
      ["npm test", false],
      ["git status", false],
    ]);
  });

  it.each(["/test", "/lint"])(
    "the help of %s promises a question only where the chat asks one",
    (name) => {
      expect(surface().named(name).summary).not.toContain("ask");
      expect(surface(true).named(name).summary).toContain(
        "; asks first where the sandbox cannot isolate the shell",
      );
      expect(surface(true).named(name).summary).not.toContain("through the sandbox");
    },
  );
});

describe("whether the sandbox starts any command", () => {
  const sandbox = (report: object) =>
    ({ describeConfinement: () => report }) as unknown as LocalSandbox;
  const open = { shell: { mountNamespace: { enforced: false }, writableRoots: [] } };

  it("starts none where the confinement is required and cannot be held, or the network rule cannot", () => {
    const required = { shell: { ...open.shell, requested: "required" } };
    const network = { ...open, network: { enforcement: "refused" } };
    for (const report of [required, network])
      expect(posture.chatShellRefusesCommands(sandbox(report))).toBe(true);
  });

  it("starts them where the confinement holds, where none is required, and where the sandbox cannot say", () => {
    const held = {
      shell: { mountNamespace: { enforced: true }, writableRoots: [], requested: "required" },
    };
    for (const report of [held, open, {}])
      expect(posture.chatShellRefusesCommands(sandbox(report))).toBe(false);
  });
});
