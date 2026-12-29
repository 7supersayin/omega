import { describe, expect, it } from "vitest";
import type { ChatMcpBridgeDiagnostic } from "./mcp-bridge.js";
import { brokenServerLine, serversLine, serversNow } from "./server-state.js";

const failed = (
  name: string,
  over: Partial<ChatMcpBridgeDiagnostic> = {},
): ChatMcpBridgeDiagnostic => ({
  name,
  transport: "stdio",
  trusted: false,
  status: "unavailable",
  toolCount: 0,
  toolNames: [],
  note: "",
  ...over,
});

const now = (
  configured: Parameters<typeof serversNow>[0]["configured"],
  diagnostics: readonly ChatMcpBridgeDiagnostic[],
  loaded: Readonly<Record<string, number>> = {},
) =>
  serversNow({
    configured,
    diagnostics,
    isLoaded: (name) => name in loaded,
    isConnecting: () => false,
    toolCount: (name) => loaded[name] ?? 0,
  });

describe("serversNow", () => {
  it("says of each server how it is", () => {
    const servers = now(
      [
        { name: "tickets", command: "node" },
        { name: "notion", url: "https://notion.example/mcp" },
        { name: "database", command: "node" },
        { name: "search", command: "search-mcp" },
        { name: "maps", command: "maps", enabled: false },
        { name: "slow", command: "slow" },
      ],
      [
        failed("notion", { failure: "needs-oauth" }),
        failed("database", {
          failure: "unavailable",
          note: "  ⚠ MCP \"database\" failed to connect\n    details: exited with code 1\n    server said: Error: Cannot find module 'gone.mjs'",
        }),
        failed("search", {
          failure: "needs-key",
          note: '  ⚠ MCP "search" needs its key — set SEARCH_KEY · fastest: /mcp key SEARCH_KEY (input masked)',
        }),
        failed("slow", { connecting: true }),
      ],
      { tickets: 3 },
    );
    expect(servers).toEqual([
      { name: "tickets", state: "works", tools: 3, isRemote: false },
      { name: "notion", state: "sign-in", tools: 0, isRemote: true },
      {
        name: "database",
        state: "broken",
        tools: 0,
        isRemote: false,
        why: "It stops as soon as it is started.",
        said: "Cannot find module 'gone.mjs'",
      },
      { name: "search", state: "key", tools: 0, isRemote: false, key: "SEARCH_KEY" },
      { name: "maps", state: "off", tools: 0, isRemote: false },
      { name: "slow", state: "connecting", tools: 0, isRemote: false },
    ]);
    expect(serversLine(servers)).toBe(
      [
        "Connected: tickets (3 tools)",
        "notion wants you to sign in, database does not work, search needs its key, slow is still starting. /mcp shows what to do.",
      ].join("\n"),
    );
  });

  it("has a reason for each kind of failure, and never names an error of the connection", () => {
    const why = (over: Partial<ChatMcpBridgeDiagnostic>, url?: string) =>
      now(
        [{ name: "one", ...(url === undefined ? { command: "one-mcp" } : { url }) }],
        [failed("one", { error: "secret-in-an-error", ...over })],
      )[0]?.why;
    expect(why({ failure: "spawn-missing" })).toBe(
      "The program “one-mcp” is not on this computer.",
    );
    expect(why({ failure: "timeout" })).toBe("It did not answer in time.");
    expect(why({ failure: "unavailable" }, "https://one.example/mcp")).toBe(
      "It does not answer at its address.",
    );
    expect(why({ failure: "unavailable", error: "circuit breaker open" })).toContain("too often");
    expect(why({ note: "  · one is blocked by your company" })).toBe(
      "one is blocked by your company",
    );
    // Its error names no fault: Omega left it off, and the note has the command that changes it.
    const off =
      "acme: server not started, you said No. To change it: omega plugins enable acme --unconfined";
    expect(
      why({
        failure: "unavailable",
        error: "not started: it would run without limits",
        note: `  · ${off}`,
      }),
    ).toBe(off);
  });

  it("tells why a server that was asked again still does not work", () => {
    const [server] = now(
      [{ name: "database", command: "node" }],
      [failed("database", { failure: "timeout" })],
    );
    expect(brokenServerLine(server)).toBe(
      "database still does not work. It did not answer in time.",
    );
    expect(brokenServerLine(undefined)).toBeUndefined();
  });

  it("names the first four and counts the others", () => {
    const names = ["a", "b", "c", "d", "e", "f"];
    const loaded = Object.fromEntries(names.map((name) => [name, 1]));
    expect(
      serversLine(
        now(
          names.map((name) => ({ name, command: name })),
          [],
          loaded,
        ),
      ),
    ).toBe("Connected: a (1 tool), b (1 tool), c (1 tool), d (1 tool) and 2 more");
    expect(serversLine([])).toBeUndefined();
  });
});
