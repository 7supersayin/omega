import { describe, expect, it } from "vitest";
import type { DoctorCheckResult } from "../doctor/checks.js";
import { renderCommandPalette, renderUnknownSlashCommand } from "./command-palette.js";
import {
  doctorForPerson,
  noChangesForPerson,
  settingsForPerson,
  startedForPerson,
  usageForPerson,
} from "./plain-answers.js";
import { refusalForPerson } from "./plain-command-words.js";
import { screenNotice } from "./tui/plain-screen.js";

/** What nobody who only wants to use the chat has to learn. */
const PROGRAMMER_WORDS = /--json|\[source|\||governed|receipt|route|workflow|sentinel|tok\b|alias/u;
const isPlain = (text: string): void => expect(text).not.toMatch(PROGRAMMER_WORDS);

describe("a command that did not run", () => {
  it("says what was wrong, how it is typed and where more stands", () => {
    const said = refusalForPerson(
      [
        "",
        "  Command not run: /permissions only accepts --json, status --json, or queue --json.",
        "  Extra arguments: ask",
        "  Valid: --json | status --json",
        "  Try: /permissions --json | /permissions status --json | /permissions status | /permissions queue --json",
        "  Safe next: /now --json",
        "  Search: /help permissions",
        "",
      ].join("\n"),
    );
    expect(
      said
        .trim()
        .split("\n")
        .map((row) => row.trim()),
    ).toEqual([
      "/permissions does not take “ask”.",
      "Try: /permissions · /permissions status · /permissions queue",
      "/help permissions says more.",
    ]);
  });

  it("keeps the reason where it is one", () => {
    const said = refusalForPerson(
      "\n  Command not run: /plan needs a goal.\n  Arguments: none\n  Try: /plan rename it --json\n",
    );
    expect(said).toBe("\n  /plan needs a goal.\n  Try: /plan rename it\n");
  });

  it("changes nothing else, and nothing that says more than the form", () => {
    const own =
      "\n  Command not run: /x took too long.\n  The server at 10.0.0.1 did not answer.\n";
    expect(refusalForPerson(own)).toBe(own);
    expect(refusalForPerson("fine\n")).toBe("fine\n");
  });

  it("is drawn that way, under the margin, and stays whole for /verbose", () => {
    const text = "\n  Command not run: /plan needs a goal.\n  Try: /plan x --json\n";
    expect(screenNotice({ id: "cmd-1", text }, false)).toBe(
      "\n/plan needs a goal.\nTry: /plan x\n",
    );
    expect(screenNotice({ id: "cmd-1", text }, true)).toBe(text);
  });
});

describe("a name that is no command", () => {
  it("offers the near ones in the words of the menu", () => {
    const said = renderUnknownSlashCommand("/modle", [], { person: true });
    expect(said).toContain("There is no /modle. Did you mean:");
    expect(said).toContain("/model   Choose the AI model");
    isPlain(said);
  });

  it("says where all of them stand when nothing is near", () => {
    expect(renderUnknownSlashCommand("/zzqqxx", [], { person: true })).toBe(
      "\n  There is no /zzqqxx.\n  Type / to see every command, or say what you want in your own words.\n",
    );
  });
});

describe("/help <word>", () => {
  it("one command: what it does, and nothing twice", () => {
    const undo = renderCommandPalette([], { query: "/undo", person: true });
    expect(undo).toContain("/undo: Undo the last file changes");
    expect(undo).not.toContain("typed: /undo\n");
    isPlain(undo);
  });

  it("several: a name and a sentence each", () => {
    const found = renderCommandPalette([], { query: "governed shell", person: true });
    expect(found).toMatch(/^\n {2}Commands for “governed shell”:\n( {4}\/\S+ {2,}\S.*\n)+$/u);
  });

  it("none: the way on", () => {
    expect(renderCommandPalette([], { query: "zzqqxx", person: true })).toContain(
      "No command for “zzqqxx”.",
    );
  });
});

describe("/usage, /settings, /doctor", () => {
  const cost = { inputTokens: 9100, outputTokens: 40, usd: 0, priced: false };

  it("/usage says what was used and what is left, and no zeros", () => {
    const said = usageForPerson({
      cost,
      backgroundTasks: [],
      providerUsage: { remainingRequests: 12, limitRequests: 50, remainingTokens: 30_000 },
      monthlyQuota: undefined,
    });
    expect(said).toContain("this chat: 9,100 tokens in · 40 out");
    expect(said).toContain("left at the provider: 12 of 50 requests · 30,000 tokens");
    expect(said).not.toMatch(/\b0 /u);
    isPlain(said);
  });

  it("/usage says how the limit of this chat stands, where the person set one", () => {
    const at = (
      totalTokens: number,
      limit: { readonly tokens?: number; readonly usd?: number },
    ): string =>
      usageForPerson({
        cost,
        backgroundTasks: [],
        providerUsage: undefined,
        monthlyQuota: undefined,
        limit,
        sentinel: { totalTokens, totalCostUsd: 0.4 } as NonNullable<
          Parameters<typeof usageForPerson>[0]["sentinel"]
        >,
      });
    expect(at(18, { tokens: 40_000, usd: 5 })).toContain(
      "limit for this chat: 40,000 tokens and $5 · not reached",
    );
    expect(at(18, { tokens: 4 })).toContain("limit for this chat: 4 tokens · it is over that now");
    expect(at(18, { usd: 0.1 })).toContain("limit for this chat: $0.1 · it is over that now");
    expect(at(18, {})).not.toContain("limit");
  });

  const settings = {
    json: false,
    model: "gpt-4o",
    providerId: "openai",
    backend: "openai",
    workspaceRoot: "/work/shop",
    projectId: "shop",
    rich: true,
    maxRetries: 3,
    learningEnabled: true,
    preactionDeny: false,
    config: {},
    mcpServerCount: 0,
    mcpToolCount: 0,
    operator: { permissionMode: "default", theme: "dark", effort: "high", fastMode: false },
  } as unknown as Parameters<typeof settingsForPerson>[0];

  it("/settings names the command that changes each, and no effort where there is none", () => {
    expect(settingsForPerson(settings, "/settings", false)).toContain(
      "model: gpt-4o from openai · /model changes it",
    );
    const said = settingsForPerson(settings, "/settings", true);
    expect(said).toContain("model: gpt-4o from openai, high effort · /model and /effort change it");
    expect(said).toContain("Omega asks first · /mode changes that");
    isPlain(said);
  });

  const status = { toolCount: 56, mcpNotes: [] } as unknown as Parameters<
    typeof doctorForPerson
  >[0];
  const check = (
    label: string,
    state: "ok" | "warn",
    measured: string,
    fixCommand?: string,
  ): DoctorCheckResult => ({
    id: label,
    group: "core",
    label,
    status: state,
    measured,
    expected: "",
    ...(fixCommand === undefined ? {} : { fixCommand }),
  });

  it("/doctor puts first what needs the person, and counts the rest", () => {
    const said = doctorForPerson(status, [
      check("Node.js", "ok", "Node v22"),
      check("browser tools", "ok", "not ready: no Chromium. Run npx playwright install"),
      check("AI connection", "warn", "none connected", "omega login"),
    ]);
    expect(
      said
        .trim()
        .split("\n")
        .slice(0, 4)
        .map((row) => row.trim()),
    ).toEqual([
      "One thing needs a look:",
      "AI connection: none connected · omega login repairs it",
      "not there: browser tools, no Chromium. Run npx playwright install",
      "in order: 1 other check of the model, this folder, the settings and MCP",
    ]);
    expect(doctorForPerson(status, [check("Node.js", "ok", "Node v22")])).toContain(
      "Everything works.",
    );
  });
});

describe("one sentence is enough", () => {
  it("for a diff without changes and a command that starts work", () => {
    expect(noChangesForPerson("uncommitted", undefined)).toBe(
      "No file has changed since the last commit.",
    );
    expect(noChangesForPerson("base", "main")).toBe("No changes against main.");
    const may = {
      mayReadFiles: true,
      mayRunShell: true,
      mayWriteFiles: false,
      mayModifyGit: false,
      liveNetwork: false,
    };
    expect(startedForPerson("/review", may)).toBe(
      "\n  /review has started. It can read files and run commands, and asks you as always.\n",
    );
  });
});
