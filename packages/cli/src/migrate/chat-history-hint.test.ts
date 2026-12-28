/** `omega migrate` for a person whose other tool has chats here, but no settings. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { migrateCommand } from "./command.js";
import "../mcp-command.js"; // loaded on demand by the command; here, before the first test starts its clock
import "./chat-takeover.js";
import "./detect.js";
import "./plan.js";
import { scanForeignSessions } from "../chat/session-import.js";

const folders: string[] = [];

afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

const NOTHING =
  "No existing Claude Code, OpenCode, Codex, Cursor, Windsurf, Gemini CLI, Claude Desktop, VS Code, or framework configs detected to migrate.\n";

function computer(
  files: (at: {
    readonly home: string;
    readonly project: string;
  }) => Readonly<Record<string, string>>,
) {
  const root = mkdtempSync(path.join(tmpdir(), "omega-migrate-history-"));
  folders.push(root);
  const at = { home: path.join(root, "home"), project: path.join(root, "project") };
  mkdirSync(at.home);
  mkdirSync(at.project);
  for (const [name, text] of Object.entries(files(at))) {
    mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    writeFileSync(path.join(root, name), text);
  }
  const run = async (
    args: readonly string[],
    env: NodeJS.ProcessEnv = {},
  ): Promise<{ code: number; out: string; notes: string }> => {
    let out = "";
    let notes = "";
    const code = await migrateCommand(args, {
      stdout: {
        write: (text) => {
          out += text;
          return true;
        },
      },
      stderr: {
        write: (text) => {
          notes += text;
          return true;
        },
      },
      workspaceRoot: at.project,
      env: { HOME: at.home, OMEGA_HOME: path.join(root, "omega-home"), ...env },
    });
    return { code, out, notes };
  };
  return { ...at, root, run };
}

const CLAUDE_CODE_CHAT = path.join("home", ".claude", "projects", "-project", "s1.jsonl");
const CODEX_CHAT = path.join("sessions", "2026", "01", "02", "rollout-1.jsonl");
const claudeChat = (project: string): string =>
  `${JSON.stringify({ type: "user", sessionId: "s1", cwd: project, timestamp: "2026-01-02T03:04:05.000Z", message: { role: "user", content: "Fix the parser." } })}\n`;
const codexChat = (project: string): string =>
  `${JSON.stringify({ type: "session_meta", payload: { id: "c1", cwd: project, timestamp: "2026-01-02T03:04:05.000Z" } })}\n${JSON.stringify({ type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "Fix the parser." }] } })}\n`;

describe("omega migrate with chats and no settings", () => {
  it("names the command that brings the chats over, on stderr", async () => {
    const { home, run } = computer((at) => ({
      [CLAUDE_CODE_CHAT]: claudeChat(at.project),
      [path.join("home", ".codex", CODEX_CHAT)]: codexChat(at.project),
    }));
    for (const source of ["claude-code", "codex"] as const)
      expect(scanForeignSessions(source, { home }).sessions).toHaveLength(1);
    const detected = await run(["detect"]);
    expect(detected).toMatchObject({ code: 0, out: NOTHING });
    expect(detected.notes).toContain("omega sessions import --from claude-code");
    expect(detected.notes).toContain("omega sessions import --from codex");
    expect((await run(["apply"])).notes).toBe(detected.notes);
    const onlyCodex = await run(["detect", "--from", "codex"]);
    expect(onlyCodex.notes).toContain("--from codex");
    expect(onlyCodex.notes).not.toContain("claude-code");
    expect((await run(["detect", "--json"])).notes).toBe("");
  });

  it("looks where CODEX_HOME says", async () => {
    const { root, run } = computer((at) => ({
      [path.join("elsewhere", CODEX_CHAT)]: codexChat(at.project),
    }));
    expect((await run(["detect"])).notes).toBe("");
    expect((await run(["detect"], { CODEX_HOME: path.join(root, "elsewhere") })).notes).toContain(
      "--from codex",
    );
  });

  it("says nothing when there are no chats, or when there are settings to bring over", async () => {
    expect(await computer(() => ({})).run(["detect"])).toEqual({
      code: 0,
      out: NOTHING,
      notes: "",
    });
    const both = computer((at) => ({
      "project/CLAUDE.md": "# Rules\nAlways test.\n",
      [CLAUDE_CODE_CHAT]: claudeChat(at.project),
    }));
    expect((await both.run(["detect"])).notes).toBe("");
  });
});
