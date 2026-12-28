import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { formatNodeTooOldError } from "./index-node-floor.js";

const distEntry = fileURLToPath(new URL("../dist/index.js", import.meta.url));

describe("direct omega.mjs / dist/index.js old-Node error handling", () => {
  it("reports a clear Node >= 22.18 upgrade message for Node 22.8 and 22.14 errors even when node:sqlite is a builtin", () => {
    const sqliteErr = Object.assign(new Error("No such built-in module: node:sqlite"), {
      code: "ERR_UNKNOWN_BUILTIN_MODULE",
    });
    const tsErr = Object.assign(new Error('Unknown file extension ".ts" for /tmp/agent.ts'), {
      code: "ERR_UNKNOWN_FILE_EXTENSION",
    });
    expect(
      formatNodeTooOldError(sqliteErr, { nodeVersion: "22.8.0", hasSqliteBuiltin: false }),
    ).toContain("omega requires Node.js 22.18 or later (this is v22.8.0).");
    expect(
      formatNodeTooOldError(tsErr, { nodeVersion: "22.14.0", hasSqliteBuiltin: true }),
    ).toContain("omega requires Node.js 22.18 or later (this is v22.14.0).");
    expect(
      formatNodeTooOldError(sqliteErr, { nodeVersion: "22.18.0", hasSqliteBuiltin: true }),
    ).toBeUndefined();
    expect(
      formatNodeTooOldError(new SyntaxError("Unexpected token } in JSON"), {
        nodeVersion: "22.8.0",
        hasSqliteBuiltin: false,
      }),
    ).toBeUndefined();
  });

  it("prints the clear upgrade message instead of a raw ERR_UNKNOWN_BUILTIN_MODULE when dist/index.js runs without node:sqlite", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "omega-old-node-"));
    try {
      const store = path.join(dir, "events.sqlite");
      writeFileSync(store, "SQLite format 3\0".padEnd(512, "\0"));
      const run = spawnSync(
        process.execPath,
        ["--no-experimental-sqlite", distEntry, "memory", "event-log", "repair", "--store", store],
        { encoding: "utf8" },
      );
      expect(run.status).toBe(1);
      expect(run.stderr).toContain("omega requires Node.js 22.18 or later");
      expect(run.stderr).not.toContain("ERR_UNKNOWN_BUILTIN_MODULE");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("still allows --help on a Node without node:sqlite", () => {
    const run = spawnSync(process.execPath, ["--no-experimental-sqlite", distEntry, "--help"], {
      encoding: "utf8",
    });
    expect(run.status).toBe(0);
    expect(run.stderr).toBe("");
  });
});
