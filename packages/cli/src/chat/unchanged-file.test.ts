import {
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  directoryTrustAllowsRelaxations,
  directoryTrustKeyPath,
  directoryTrustStorePath,
  loadDirectoryTrustLog,
  recordDirectoryTrustDecision,
} from "./directory-trust.js";
import { readIfChanged } from "./unchanged-file.js";

let home: string;
let file: string;
/** From now on every file that was written before counts as an old one. */
const later = (ms = 60_000): void => {
  const real = Date.now.bind(Date);
  vi.spyOn(Date, "now").mockImplementation(() => real() + ms);
};

beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), "omega-unchanged-"));
  file = path.join(home, "file");
  writeFileSync(file, "first");
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(home, { recursive: true, force: true });
});

describe("a file that is asked for again", () => {
  it("is not read again while nothing has changed", () => {
    later();
    const first = readIfChanged(file, undefined);
    expect(first.bytes.toString()).toBe("first");
    expect(readIfChanged(file, first)).toBe(first);
  });

  it("is read again when it is new, and known from when it is old enough", () => {
    const first = readIfChanged(file, undefined);
    expect(first.state).toBeUndefined();
    const second = readIfChanged(file, first);
    expect(second).not.toBe(first);
    later();
    const third = readIfChanged(file, second);
    expect(readIfChanged(file, third)).toBe(third);
  });

  it("is read again after a change of the same size whose time was put back", () => {
    later();
    const first = readIfChanged(file, undefined);
    const { atime, mtime } = statSync(file);
    writeFileSync(file, "other");
    utimesSync(file, atime, mtime);
    expect(readIfChanged(file, first).bytes.toString()).toBe("other");
  });

  it("is read again when another file has taken its place", () => {
    later();
    const first = readIfChanged(file, undefined);
    const { atime, mtime } = statSync(file);
    writeFileSync(`${file}.new`, "other");
    utimesSync(`${file}.new`, atime, mtime);
    renameSync(`${file}.new`, file);
    expect(readIfChanged(file, first).bytes.toString()).toBe("other");
  });

  it("throws when it is away", () => {
    later();
    const first = readIfChanged(file, undefined);
    unlinkSync(file);
    expect(() => readIfChanged(file, first)).toThrow(/ENOENT/u);
  });

  it("is not remembered when its time lies in the future", () => {
    later(-60_000);
    expect(readIfChanged(file, undefined).state).toBeUndefined();
  });
});

describe("the trust log, asked for while it has not changed", () => {
  const decide = (decision: "trusted" | "reduced"): void => {
    recordDirectoryTrustDecision({ workspaceRoot: home, decision, sessionId: "s1", env: env() });
  };
  const env = (): NodeJS.ProcessEnv => ({ OMEGA_HOME: path.join(home, "omega") });
  const allows = (): boolean =>
    directoryTrustAllowsRelaxations({ workspaceRoot: home, env: env() });

  beforeEach(() => {
    decide("trusted");
    later();
    expect(allows()).toBe(true);
    expect(allows()).toBe(true);
  });

  it("gives a no at the very next question", () => {
    decide("reduced");
    expect(allows()).toBe(false);
    decide("trusted");
    expect(allows()).toBe(true);
  });

  it("gives nothing after a letter was changed and both the size and the time put back", () => {
    const store = directoryTrustStorePath(env());
    const { atime, mtime } = statSync(store);
    const good = readFileSync(store, "utf8");
    writeFileSync(store, good.replace('"s1"', '"s2"'));
    utimesSync(store, atime, mtime);
    expect(allows()).toBe(false);
    expect(loadDirectoryTrustLog(env()).chainOk).toBe(false);
    writeFileSync(store, good);
    expect(allows()).toBe(true);
  });

  it("gives nothing without its key or without the log", () => {
    const key = directoryTrustKeyPath(env());
    const good = readFileSync(key, "utf8");
    unlinkSync(key);
    expect(allows()).toBe(false);
    writeFileSync(key, good);
    expect(allows()).toBe(true);
    unlinkSync(directoryTrustStorePath(env()));
    expect(allows()).toBe(false);
  });
});
