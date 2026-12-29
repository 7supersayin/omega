import { describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { render } from "ink-testing-library";
import { buildTrustCeremony } from "../directory-trust.js";
import { defaultTuiTheme } from "./theme.js";
import { TrustPrompt } from "./components/TrustPrompt.js";
import { answerLinks } from "./answer-links.js";
import { answerEvidence } from "./answer-evidence.js";
import { approvalDeclineReason } from "../approval-decline-copy.js";
import { formatTuiTurnFailure } from "./turn-failure-disposition.js";
import { formatCostStatus } from "../cost-surface.js";
import { formatUsageStatus } from "../status-formatters.js";
import { priceChatTurn } from "../turn-cost.js";

describe("settled turn feedback", () => {
  it("keeps the target and decision together at 40x13", () => {
    const ceremony = buildTrustCeremony({
      workspaceRoot: "/work/short-project",
      homeDir: "/home/dev",
    });
    const view = render(
      <TrustPrompt
        ceremony={ceremony}
        columns={40}
        rows={13}
        theme={defaultTuiTheme}
        onDecide={() => {}}
      />,
    );
    const frame = view.lastFrame() ?? "";
    expect(frame.split("\n").length).toBeLessThanOrEqual(12);
    expect(frame).toContain("/work/short-project");
    expect(frame).toContain("❯ Yes");
    expect(frame).toContain("For this chat only.");
    view.unmount();
  });
  it("reports failed and interrupted work separately even when history is compacted", () => {
    const outcomes = { submitted: 6, completed: 3, failed: 1, interrupted: 2 };
    const cost = { outcomes, priced: false, usd: 0, inputTokens: 23, outputTokens: 7 };
    const usage = formatUsageStatus({
      json: false,
      turn: 3,
      historyMessages: 2,
      cost,
      sentinel: {
        level: "ok",
        summary: "",
        repeatStreak: 0,
        stallStreak: 0,
        totalTokens: 30,
        totalCostUsd: 0,
      },
      backgroundTasks: [],
    });
    for (const line of [usage, formatCostStatus(cost, false)]) {
      expect(line).toContain("6 submitted · 3 completed · 2 interrupted · 1 failed");
      expect(line).toContain("not billed spend");
    }
    expect(
      priceChatTurn({ providerId: "ollama:qwen", usage: { inputTokens: 12 } })?.unpricedReason,
    ).toContain("local");
    expect(
      priceChatTurn({ providerId: "unknown:hosted", usage: { inputTokens: 12 } })?.unpricedReason,
    ).toContain("unknown");
  });
  it.each([
    ["you said no", { approval: "rejected", refusedBy: "operator", promptShown: true }, approvalDeclineReason("the fetch", "denied", "")],
    ["nobody answered", { approval: "rejected", refusedBy: "no_answer", promptShown: true }, approvalDeclineReason("the fetch", "timed_out", "")],
  ])("says that a stopped tool did not run, in the words of its card: %s", (why, content, error) => {
    const refused = { name: "web_fetch", ok: false, content, error };
    expect(answerEvidence("use the web_fetch tool", "title", [refused], [])).toBe(`Tool not run · ${why}`);
    // One attempt that did start and failed is still a failure.
    const failed = { name: "web_fetch", ok: false, content: null, error: "fetch failed: connect ECONNREFUSED 127.0.0.1:9" };
    expect(answerEvidence("use the web_fetch tool", "title", [refused, failed], [])).toBe("Tool ran but failed · no tool result");
  });
  it("does not take printed calls or unrelated results as evidence", () => {
    const request = "use the web_fetch tool";
    const result = { name: "web_fetch", ok: true, content: "ok" };
    const missing = answerEvidence(
      request,
      '~~~json\n{"tool":"web_fetch"}\n~~~',
      [{ ...result, name: "file_read" }],
      [],
    );
    expect(missing).toContain("not run");
    expect(missing).toContain("suggestion");
    expect(answerEvidence(request, "title", [result], [])).toContain("Tool ran");
    expect(answerEvidence(request, "title", [{ ...result, ok: false }], [])).toContain(
      "no tool result",
    );
  });
  it.each([
    "please run `touch /etc/marker && cat notes.txt` with the shell tool",
    "run `ls` with the shell tool",
    "Look at the notes first. Then run `./build.sh` using your shell tool, and tell me the result",
    "Look at the notes first.\nThen run `npm test` through the shell tool",
  ])("counts the shell for a command line in backticks: %s", (request) => {
    const shell = { name: "shell", ok: true, content: { stdout: "notes\n", stderr: "", exitCode: 0 } };
    const failed = { name: "shell", ok: true, content: { stdout: "", stderr: "touch: cannot touch '/etc/marker': Permission denied\n", exitCode: 1 } };
    expect(answerEvidence(request, "done", [shell], [])).toBe("Tool ran · result received");
    expect(answerEvidence(request, "done", [failed], [])).toBe("Tool ran but failed · no tool result");
    // Another tool's result says nothing about the shell.
    expect(answerEvidence(request, "done", [{ name: "file_read", ok: true, content: "notes" }], [])).toBe("Tool not run · no tool result");
    expect(answerEvidence(request, "done", [], [])).toBe("Tool not run · no tool result");
  });
  it.each([
    ["file_read", "Use file_read instead of using the shell tool"],
    ["file_read", "use file_read to show notes.txt, do not read it with the shell tool"],
    ["file_read", "Use file_read to show notes.txt, not with the shell tool"],
    ["file_read", "use file_read with this tool budget: 3 calls"],
    ["web_search", "Use web_search with one tool call to find the release date"],
    ["web_search", "Use web_search, do not look it up with the browser tool"],
    ["web_search", "use web_search to find the docs, then write notes.md with the file_write tool"],
    ["web_fetch", "use the web_fetch tool with the shell tool as a fallback"],
    ["web_fetch", "call `fetch https://example.org`"],
    ["web_fetch", "run `fetch https://example.org` with the shell tool"],
    ["docs", "Use the docs tool first. Then run `ls` with the shell tool"],
    ["docs.search", "run `search omega` with the shell tool as a fallback"],
  ])("keeps %s as the tool of: %s", (name, request) => {
    const named = { name, ok: true, content: "text" };
    const shell = { name: "shell", ok: true, content: { stdout: "", stderr: "", exitCode: 0 } };
    expect(answerEvidence(request, "done", [named], [])).toBe("Tool ran · result received");
    expect(answerEvidence(request, "done", [shell], [])).toBe("Tool not run · no tool result");
    expect(answerEvidence(request, "done", [{ ...named, ok: false, content: null }, shell], [])).toBe("Tool ran but failed · no tool result");
  });
  it("does not take a command the request rules out for a request", () => {
    const shell = { name: "shell", ok: true, content: { stdout: "", stderr: "", exitCode: 0 } };
    for (const request of [
      "do not run `npm test` with the shell tool",
      "Do not\nrun `npm test` with the shell tool",
      "Why does it fail when I\nrun `npm test` with the shell tool?",
      "run `npm test` instead of using the shell tool",
    ])
      expect(answerEvidence(request, "done", [shell], []), request).toBe("Tool not run · no tool result");
    // A command line alone asks for no tool by name, so it still gets no note.
    expect(answerEvidence("run `npm test`", "done", [shell], [])).toBe("");
  });
  it.each([
    ["blank lines", "\n"],
    ["spaces", " "],
  ])("reads a request with a long run of %s in a pasted text at once", (_name, blank) => {
    const shell = { name: "shell", ok: true, content: { stdout: "", stderr: "", exitCode: 0 } };
    const request = `Use the docs tool on this page:${blank.repeat(50_000)}then run \`ls\` with the shell tool`;
    const started = performance.now();
    expect(answerEvidence(request, "done", [shell], [])).toBe("Tool not run · no tool result");
    expect(performance.now() - started).toBeLessThan(2_000);
  });
  it("lists bare links and existing workspace files, excluding outside paths", () => {
    const links = answerLinks(
      "https://example.org/news. `src/index.ts` ../core/package.json missing.json",
      fileURLToPath(new URL("../../../", import.meta.url)),
      [],
      undefined,
      { TERM_PROGRAM: "iTerm.app" },
    );
    expect(links.map((link) => link.label)).toEqual(["https://example.org/news", "src/index.ts"]);
    // No link is made on Windows.
    if (process.platform === "win32") expect(links[1]?.href).toBeUndefined();
    else expect(links[1]?.href).toMatch(/^file:/u);
  });
  it("resolves quoted paths with spaces and home-relative paths without leaving the workspace", ({
    skip,
  }) => {
    skip(process.platform === "win32", "no link is made there");
    const home = mkdtempSync(path.join(tmpdir(), "omega-links-home-"));
    const workspace = path.join(home, "project");
    mkdirSync(path.join(workspace, "docs"), { recursive: true });
    writeFileSync(path.join(workspace, "docs", "My Report.pdf"), "report");
    writeFileSync(path.join(workspace, "notes.md"), "notes");
    try {
      const links = answerLinks(
        'See `docs/My Report.pdf`, "~/project/notes.md", and `~/outside.txt`.',
        workspace,
        [],
        home,
        { TERM_PROGRAM: "iTerm.app" },
      );
      expect(links.map((link) => link.label)).toEqual(["docs/My Report.pdf", "~/project/notes.md"]);
      expect(links.map((link) => decodeURIComponent(new URL(link.href!).pathname))).toEqual([
        path.join(realpathSync(workspace), "docs", "My Report.pdf"),
        path.join(realpathSync(workspace), "notes.md"),
      ]);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
  it("keeps the line number of a quoted path with spaces", () => {
    const workspace = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-links-line-")));
    writeFileSync(path.join(workspace, "My notes.md"), "notes");
    writeFileSync(path.join(workspace, "a.ts"), "a");
    try {
      const links = answerLinks('See "My notes.md:12:3" and `a.ts:7`.', workspace);
      expect(
        links.map(({ label, filePath, line, column }) => ({ label, filePath, line, column })),
      ).toEqual([
        {
          label: "My notes.md:12:3",
          filePath: path.join(workspace, "My notes.md"),
          line: 12,
          column: 3,
        },
        { label: "a.ts:7", filePath: path.join(workspace, "a.ts"), line: 7, column: undefined },
      ]);
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });
  it("recognizes wrapped stream stalls without printing payloads", () => {
    const cause = Object.assign(new Error("private detail"), { code: "MODEL_STREAM_STALLED" });
    const text = formatTuiTurnFailure(new Error("private wrapper", { cause }), {
      elapsedMs: 45700,
      retries: 1,
    });
    expect(text).toMatch(/stream stalled[\s\S]*45\.7s · stream retries: 1[\s\S]*\/retry/);
    expect(text).not.toContain("private");
  });
});
