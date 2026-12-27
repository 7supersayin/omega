/**
 * The gate is asked many times while a chat is drawn, and each time the whole log was checked again, hash by hash. A log that verified is
 * known again by its own bytes and those of the key; with any other byte in either of them it is checked anew.
 */
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const hashes = vi.hoisted(() => ({ made: 0 }));
vi.mock("node:crypto", async (original) => {
  const real = await original<typeof import("node:crypto")>();
  return {
    ...real,
    createHmac: (...args: Parameters<typeof real.createHmac>) => {
      hashes.made += 1;
      return real.createHmac(...args);
    },
  };
});

import {
  directoryTrustAllowsRelaxations,
  directoryTrustKeyPath,
  directoryTrustStorePath,
  loadDirectoryTrustLog,
  recordDirectoryTrustDecision,
} from "./directory-trust.js";

let home: string;
let env: NodeJS.ProcessEnv;
const folder = (name: string): string => path.join(home, name);
const decide = (name: string, decision: "trusted" | "reduced", to = env): void => {
  mkdirSync(folder(name), { recursive: true });
  recordDirectoryTrustDecision({ workspaceRoot: folder(name), decision, sessionId: "s1", env: to });
};
const allows = (name: string, from = env): boolean =>
  directoryTrustAllowsRelaxations({ workspaceRoot: folder(name), env: from });

beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), "omega-trust-again-"));
  env = { OMEGA_HOME: path.join(home, "omega") };
  for (let at = 0; at < 20; at += 1) decide(`other-${at}`, "trusted");
  decide("here", "trusted");
  expect(allows("here")).toBe(true);
  hashes.made = 0;
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

describe("a trust log that was checked already", () => {
  it("is not hashed again while neither the log nor the key has changed", () => {
    for (let asked = 0; asked < 50; asked += 1) expect(allows("here")).toBe(true);
    expect(allows("elsewhere")).toBe(false);
    expect(hashes.made).toBe(0);
  });

  it("takes a no from another window at once, and gives nothing for a log that is cut off", () => {
    const store = directoryTrustStorePath(env);
    const key = readFileSync(directoryTrustKeyPath(env), "utf8").trim();
    const good = readFileSync(store, "utf8");
    const script = `const fs = require("node:fs"), { createHmac } = require("node:crypto"); const [store, key] = process.argv.slice(1); const log = JSON.parse(fs.readFileSync(store, "utf8")); const last = log.entries.at(-1);
      const e = { ...last, seq: last.seq + 1, decision: "reduced", at: new Date().toISOString(), prevHash: last.hash };
      e.hash = createHmac("sha256", Buffer.from(key, "hex")).update([log.protocol, String(e.seq), e.dir, e.gitRoot, e.decision, e.contractVersion, e.at, e.sessionId, e.prevHash].join("\\n")).digest("hex");
      log.entries.push(e); fs.writeFileSync(store, JSON.stringify(log));`;
    execFileSync(process.execPath, ["-e", script, store, key]);
    expect(allows("here")).toBe(false);
    expect(loadDirectoryTrustLog(env)).toMatchObject({ chainOk: true });
    writeFileSync(store, good);
    expect(allows("here")).toBe(true);
    writeFileSync(store, good.slice(0, -9));
    expect(allows("here")).toBe(false);
    writeFileSync(store, good);
    expect(allows("here")).toBe(true);
  });

  it("the same size and the same time do not hide another letter", () => {
    const store = directoryTrustStorePath(env);
    const good = readFileSync(store, "utf8");
    const { atime, mtime } = statSync(store);
    writeFileSync(
      store,
      good.replace('"reduced"', '"trusted"').replace(folder("other-3"), folder("other-X")),
    );
    utimesSync(store, atime, mtime);
    expect(loadDirectoryTrustLog(env).chainOk).toBe(false);
  });

  it("cannot be changed by whoever gets its entries", () => {
    const { entries } = loadDirectoryTrustLog(env);
    expect(() => {
      (entries as unknown as { decision: string }[])[0]!.decision = "reduced";
    }).toThrow(TypeError);
    expect(() => (entries as unknown[]).pop()).toThrow(TypeError);
    expect(allows("here")).toBe(true);
    decide("new", "trusted");
    expect(allows("new")).toBe(true);
  });

  it("is checked anew with one other letter in it, and holds again when that is taken back", () => {
    const store = directoryTrustStorePath(env);
    const good = readFileSync(store, "utf8");
    const last = JSON.parse(good).entries.at(-1).hash as string;
    writeFileSync(store, good.replace(last, `${last[0] === "0" ? "1" : "0"}${last.slice(1)}`));
    for (let asked = 0; asked < 3; asked += 1) {
      expect(allows("here")).toBe(false);
      expect(loadDirectoryTrustLog(env).chainOk).toBe(false);
    }
    writeFileSync(store, good);
    expect(allows("here")).toBe(true);
  });

  it("gives nothing under another key, a broken one or none", () => {
    const key = directoryTrustKeyPath(env);
    const good = readFileSync(key, "utf8");
    for (const other of ["0".repeat(64), "not a key"]) {
      writeFileSync(key, other);
      expect(allows("here"), other).toBe(false);
    }
    unlinkSync(key);
    expect(allows("here")).toBe(false);
    writeFileSync(key, good);
    expect(allows("here")).toBe(true);
  });

  it("gives nothing once it is empty or away", () => {
    const store = directoryTrustStorePath(env);
    writeFileSync(store, '{"entries":[]}');
    expect(loadDirectoryTrustLog(env)).toMatchObject({ entries: [], chainOk: false });
    expect(allows("here")).toBe(false);
    unlinkSync(store);
    expect(allows("here")).toBe(false);
  });

  it("does not answer for another home, and a later no holds at once", () => {
    const other = { OMEGA_HOME: path.join(home, "omega-2") };
    decide("there", "trusted", other);
    expect(allows("here", other)).toBe(false);
    expect(allows("there", other)).toBe(true);
    expect(allows("here")).toBe(true);
    decide("here", "reduced");
    expect(allows("here")).toBe(false);
  });
});
