import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { InMemoryMemoryStore } from "@omega/core";
import { functionModel } from "@omega/core/testing";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { classifyMcpFailure } from "../mcp-failure-hints.js";
import { createLiveTuiController } from "./live-controller.js";
import { mcpReconnectFailureNote } from "./mcp-reconnect-failure.js";
import type { ChatTuiController } from "./types.js";

let home: string;
let workspace: string;
let controller: ChatTuiController | undefined;

beforeEach(async () => {
  home = await mkdtemp(path.join(tmpdir(), "omega-mcp-reconnect-home-"));
  workspace = await mkdtemp(path.join(tmpdir(), "omega-mcp-reconnect-workspace-"));
  execFileSync("git", ["-C", workspace, "init", "--quiet"], { stdio: "ignore" });
  vi.stubEnv("HOME", home);
  vi.stubEnv("OMEGA_HOME", home);
});

afterEach(async () => {
  await controller?.shutdown?.();
  controller = undefined;
  vi.unstubAllEnvs();
  await Promise.all(
    [home, workspace].map((root) =>
      rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 25 }),
    ),
  );
});

it("says that the command of a server was not found when /mcp reconnect cannot start it", async () => {
  const live = createLiveTuiController({
    io: {
      provider: functionModel({ id: "fixture", stream: true, respond: () => "ok" }),
      memory: new InMemoryMemoryStore(),
      workspace,
      env: { HOME: home, OMEGA_HOME: home, PATH: process.env.PATH },
    },
    args: ["--model", "fixture", "--max-retries", "0", "--no-society-auto"],
    workspaceRoot: workspace,
  });
  controller = live;
  const ignore = (): void => {};
  await live.start({
    onMessage: ignore,
    onStreamDelta: ignore,
    onStreamEnd: ignore,
    onTool: ignore,
    onThinking: ignore,
    onStatus: ignore,
    onApproval: ignore,
    onModelOptions: ignore,
    onSocietyTree: ignore,
    onExit: ignore,
  });
  expect(live.addMcpServer!({ name: "ghost", command: "/nonexistent/bin/mcp-server" }).ok).toBe(
    true,
  );

  const answer = await live.reconnectMcp!("ghost");

  expect(answer.ok).toBe(false);
  expect(answer.note).toMatch(
    /^ghost still does not work\. The program “.*mcp-server” is not on this computer\./u,
  );
  expect(answer.note).toContain("/mcp shows what to do.");
  expect(answer.note).not.toContain("TUI-MCP");
  expect(answer.note).not.toContain("ENOENT");
}, 60_000);

it("leaves the server's own error text out, and keeps a sign-in note as it was", () => {
  const hint = (server: { name: string; command?: string; url?: string }, error: string) => {
    const { kind, note } = classifyMcpFailure({ ...server, placeholderEnvKeys: [] }, error, {});
    return { failure: kind, note };
  };
  const signIn = hint({ name: "docs", url: "https://docs.example/mcp" }, "Unauthorized");
  const refused = hint(
    { name: "local", command: "server" },
    "refused with marker-text-of-the-server",
  );

  expect(mcpReconnectFailureNote([signIn])).toBe(signIn.note.split("\n")[0]!.trim());
  const both = mcpReconnectFailureNote([signIn, refused])!;
  expect(both.split("\n")).toHaveLength(2);
  expect(both).toContain('MCP "local" failed to connect');
  expect(both).not.toContain("marker-text-of-the-server");
  // The words of the list win, except for a key or a sign-in: that line names what is needed. The next step stands once.
  const all = mcpReconnectFailureNote(
    [signIn, refused, { name: "other", failure: "timeout" as const, note: "raw" }].map(
      (one, at) => ({
        name: ["docs", "local", "other"][at]!,
        ...one,
      }),
    ),
    (name) => `${name} still does not work.`,
  );
  expect(all).toBe(
    [
      signIn.note.split("\n")[0]!.trim(),
      "local still does not work.",
      "other still does not work.",
      "/mcp shows what to do.",
    ].join("\n"),
  );
  const store = hint(
    { name: "local", command: "server" },
    "MCP credential store is unreadable: marker-path",
  );
  expect(mcpReconnectFailureNote([store])).toBeUndefined();
  expect(
    mcpReconnectFailureNote([{ name: "local", ...store }], () => "marker-path"),
  ).toBeUndefined();
});
