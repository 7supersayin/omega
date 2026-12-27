import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { savedDirectoryTrustDecision } from "./directory-trust.js";
import { trustDirectoryCommand } from "./directory-trust-command.js";
import {
  buildDirectoryTrustInventory,
  directoryTrustInventoryLines,
} from "./directory-trust-inventory.js";
import { runLineModeTrustCard } from "./directory-trust-line-card.js";
import { projectPermissionSettings } from "./directory-trust-permissions.js";
import { directoryTrustPreview } from "./directory-trust-preview.js";

const MODE = "permissionMode full-access (.omega/chat.config.json)";
const PROFILES = ".omega/permission-profiles.json (2 profiles)";
const NOTE =
  "once you trust this folder, chat here starts in that mode; its permission profiles then replace yours of the same name";

describe("the approval settings that a folder brings, in every trust question", () => {
  let root: string;
  let folder: string;
  let env: NodeJS.ProcessEnv;
  const write = (file: string, value: unknown): void => {
    mkdirSync(path.join(folder, ".omega"), { recursive: true });
    writeFileSync(path.join(folder, ".omega", file), JSON.stringify(value));
  };
  const writeBoth = (): void => {
    write("chat.config.json", { chat: { permissionMode: "full-access" } });
    write("permission-profiles.json", {
      profiles: { "safe-dev": { mode: "full-access" }, ci: { mode: "plan" }, odd: { mode: "x" } },
    });
  };
  const question = async (answers: Iterable<string> = []): Promise<string> => {
    let shown = "";
    const next = answers[Symbol.iterator]();
    await runLineModeTrustCard({
      workspaceRoot: folder,
      env,
      write: (text) => {
        shown += text;
      },
      readAnswer: async () => next.next().value,
    });
    return shown;
  };

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "omega-trust-permissions-"));
    folder = path.join(root, "proj");
    mkdirSync(folder);
    env = { OMEGA_HOME: path.join(root, "home"), HOME: root };
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("names the permission mode and the profiles before anything else in the list", async () => {
    writeBoth();
    for (const name of ["AGENTS.md", "CLAUDE.md"]) writeFileSync(path.join(folder, name), "x\n");
    const inventory = await buildDirectoryTrustInventory({ workspaceRoot: folder, env });
    expect(inventory.groups[0]).toMatchObject({
      kind: "approvalSettings",
      items: [MODE, PROFILES],
      note: NOTE,
    });
    expect(inventory.groups.filter((group) => group.kind === "approvalSettings")).toHaveLength(1);
    expect(inventory.total).toBe(4);
    expect(directoryTrustInventoryLines(inventory)[1]).toBe(
      `  approval settings (2): ${MODE}, ${PROFILES} · ${NOTE}`,
    );
  });

  it.each(["default", "plan", "auto-edit"])("names the mode %s, too", async (mode) => {
    write("chat.config.json", { chat: { permissionMode: mode } });
    expect(projectPermissionSettings(folder)?.items).toEqual([
      `permissionMode ${mode} (.omega/chat.config.json)`,
    ]);
  });

  it("says which keys your own config sets the floor for when the folder also sets a mode", async () => {
    write("chat.config.json", { chat: { permissionMode: "auto-edit", preactionDeny: false } });
    const [first] = (await buildDirectoryTrustInventory({ workspaceRoot: folder, env })).groups;
    expect(first?.items).toEqual([
      "permissionMode auto-edit (.omega/chat.config.json)",
      ".omega/chat.config.json preactionDeny",
    ]);
    expect(first?.note).toBe(
      "once you trust this folder, chat here starts in that mode; your user config sets the floor for preactionDeny",
    );
  });

  it("names a profile file that holds none, and nothing for a mode that chat does not know", async () => {
    write("chat.config.json", { chat: { permissionMode: "anything" } });
    expect(projectPermissionSettings(folder)).toBeUndefined();
    expect(directoryTrustPreview(folder, env)[0]).toMatch(/^nothing: /);
    writeFileSync(path.join(folder, ".omega", "permission-profiles.json"), "{");
    expect(projectPermissionSettings(folder)?.items).toEqual([
      ".omega/permission-profiles.json (0 profiles)",
    ]);
  });

  it.skipIf(process.platform === "win32")("does not wait for a profile file that is a pipe", () => {
    mkdirSync(path.join(folder, ".omega"));
    execFileSync("mkfifo", [path.join(folder, ".omega", "permission-profiles.json")]);
    expect(projectPermissionSettings(folder)?.items).toEqual([
      "Omega could not read .omega/permission-profiles.json (it is a named pipe); it may set more",
    ]);
  });

  it("line mode shows settings that changed while the question was open, and asks again", async () => {
    write("chat.config.json", { chat: { permissionMode: "plan" } });
    let trusted: string | undefined = "not asked again";
    function* answers(): Generator<string> {
      writeBoth();
      yield "trust";
      trusted = savedDirectoryTrustDecision({ workspaceRoot: folder, env });
      yield "trust";
    }
    const [before, after] = (await question(answers())).split("Not trusted yet: ");
    expect(before).not.toContain("full-access");
    expect(after!.replace(/\s+/gu, " ")).toContain(
      `the folder's approval settings changed while the question was open. Its files change what chat may do here: ${MODE} ${PROFILES}`,
    );
    expect(trusted).toBeUndefined();
    expect(savedDirectoryTrustDecision({ workspaceRoot: folder, env })).toBe("trusted");
  });

  it("omega permissions trust-directory records no yes to settings it did not show", async () => {
    let said = "";
    const trust = (during: () => void): Promise<number> =>
      trustDirectoryCommand(["trusted"], {
        cwd: folder,
        env,
        isTty: true,
        stdout: { write: () => undefined },
        stderr: { write: (text) => (said += text) },
        ask: async () => {
          during();
          return "y";
        },
        ancestry: () => [{ pid: 2, ppid: 1, command: "-zsh" }],
      });
    expect(await trust(writeBoth)).toBe(1);
    expect(said.replace(/\s+/gu, " ")).toContain(
      "changed while the question was open; run it again",
    );
    expect(savedDirectoryTrustDecision({ workspaceRoot: folder, env })).toBeUndefined();
    expect(await trust(() => undefined)).toBe(0);
  });

  it("names them in the line-mode question and in the preview", async () => {
    const before = await question(["p"]);
    expect(before).not.toContain("Its files change what chat may do here");
    writeBoth();
    const asked = await question();
    expect(asked.replace(/\s+/gu, " ")).toContain(
      `Its files change what chat may do here: ${MODE} ${PROFILES} (${NOTE})`,
    );
    expect(directoryTrustPreview(folder, env)).toEqual([
      `approval settings ${MODE}`,
      `approval settings ${PROFILES}`,
    ]);
    expect(await question(["p"])).toContain(`  approval settings ${MODE}\n`);
  });
});
