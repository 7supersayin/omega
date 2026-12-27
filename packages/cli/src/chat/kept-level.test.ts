import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  askWhileGuardsAreMissing,
  directoryTrustKeyPath,
  forgetDirectoryTrustDecision,
  holdDirectoryTrustForSession,
  recordDirectoryTrustDecision,
} from "./directory-trust.js";
import { keepLevel, keptLevel } from "./kept-level.js";
import { leaveOut } from "./omega-dir.js";
import { trustFolderAsItIs } from "./trusted-folder.test-helper.js";

let root: string;
let shop: { workspaceRoot: string; env: NodeJS.ProcessEnv };
const file = (): string => path.join(root, "home", "kept-levels.json");
const at = (folder: string) => ({ ...shop, workspaceRoot: path.join(root, folder) });
/** Decisions and choices carry a time in milliseconds. */
const aMoment = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 5));

beforeEach(async () => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-kept-level-")));
  shop = { workspaceRoot: path.join(root, "shop"), env: { OMEGA_HOME: path.join(root, "home") } };
  mkdirSync(path.join(root, "shop", "src"), { recursive: true });
  trustFolderAsItIs(shop);
  await aMoment();
});
afterEach(() => {
  askWhileGuardsAreMissing(() => true);
  rmSync(root, { recursive: true, force: true });
});

it("keeps the last choice for the folder, and nothing before there is one", () => {
  expect(keptLevel(shop, undefined)).toBeUndefined();
  keepLevel(shop, "auto-edit", undefined);
  expect(keptLevel(shop, undefined)).toEqual({ level: "auto-edit" });
  keepLevel(shop, "plan", undefined);
  expect(keptLevel(shop, undefined)).toEqual({ level: "plan" });
  keepLevel(shop, "default", undefined);
  expect(keptLevel(shop, undefined)).toEqual({ level: "default" });
});

it("neither uses nor changes a file that belongs to another account", () => {
  keepLevel(shop, "auto-edit", undefined);
  const before = readFileSync(file(), "utf8");
  leaveOut(file()); // the look at the home says so (home-entries.ts)
  expect(keptLevel(shop, undefined)).toBeUndefined();
  keepLevel(shop, "plan", undefined);
  expect(keptLevel(shop, undefined)).toBeUndefined();
  expect(readFileSync(file(), "utf8")).toBe(before);
});

it("never gives back the level at which nearly nothing asks", () => {
  keepLevel(shop, "auto-edit", undefined);
  keepLevel(shop, "full-access", undefined);
  expect(keptLevel(shop, undefined)).toEqual({ level: "default", wasFullAccess: true });
});

describe("a kept level counts only in the folder that is trusted now as it was then", () => {
  beforeEach(() => keepLevel(shop, "auto-edit", undefined));

  it("not after the yes was taken back, and not after a new yes behind that", async () => {
    await aMoment();
    recordDirectoryTrustDecision({ ...shop, decision: "reduced", sessionId: "test" });
    expect(keptLevel(shop, undefined)).toBeUndefined();
    await aMoment();
    trustFolderAsItIs(shop);
    expect(keptLevel(shop, undefined)).toBeUndefined();
  });

  it("not after the answer was forgotten and given again", async () => {
    forgetDirectoryTrustDecision(shop);
    expect(keptLevel(shop, undefined)).toBeUndefined();
    await aMoment();
    trustFolderAsItIs(shop);
    expect(keptLevel(shop, undefined)).toBeUndefined();
  });

  it("still after one more yes to a folder that was trusted all the time", async () => {
    await aMoment();
    trustFolderAsItIs(shop);
    expect(keptLevel(shop, undefined)).toEqual({ level: "auto-edit" });
  });

  it("not while a check that the yes counted on is missing", () => {
    askWhileGuardsAreMissing(() => false);
    expect(keptLevel(shop, undefined)).toBeUndefined();
    askWhileGuardsAreMissing(() => true);
    expect(keptLevel(shop, undefined)).toEqual({ level: "auto-edit" });
  });

  it("by a link it is the same folder; a folder in it, another one and a new one of its name are not", () => {
    symlinkSync(shop.workspaceRoot, path.join(root, "link"));
    expect(keptLevel(at("link"), undefined)).toEqual({ level: "auto-edit" });
    trustFolderAsItIs(at("shop/src"));
    expect(keptLevel(at("shop/src"), undefined)).toBeUndefined();
    mkdirSync(path.join(root, "other"));
    trustFolderAsItIs(at("other"));
    expect(keptLevel(at("other"), undefined)).toBeUndefined();
    renameSync(shop.workspaceRoot, path.join(root, "old"));
    mkdirSync(shop.workspaceRoot);
    expect(keptLevel(shop, undefined)).toBeUndefined();
  });

  it("not when the settings changed since", () => {
    expect(keptLevel(shop, "plan")).toBeUndefined();
    keepLevel(shop, "auto-edit", "plan");
    expect(keptLevel(shop, "plan")).toEqual({ level: "auto-edit" });
    expect(keptLevel(shop, undefined)).toBeUndefined();
  });
});

it("keeps nothing in a folder without a saved yes", () => {
  mkdirSync(path.join(root, "new"));
  keepLevel(at("new"), "auto-edit", undefined);
  trustFolderAsItIs(at("new"));
  expect(keptLevel(at("new"), undefined)).toBeUndefined();
  mkdirSync(path.join(root, "once"));
  holdDirectoryTrustForSession({ ...at("once"), decision: "trusted" });
  keepLevel(at("once"), "auto-edit", undefined);
  expect(keptLevel(at("once"), undefined)).toBeUndefined();
});

describe("a file that Omega did not write like this counts for nothing", () => {
  const change = (edit: (row: Record<string, string>) => void): void => {
    keepLevel(shop, "plan", undefined);
    const saved = JSON.parse(readFileSync(file(), "utf8")) as {
      folders: Record<string, Record<string, string>>;
    };
    edit(Object.values(saved.folders)[0]!);
    writeFileSync(file(), JSON.stringify(saved));
  };
  it.each([
    ["another level", (row: Record<string, string>) => void (row["level"] = "auto-edit")],
    [
      "a level that does not exist",
      (row: Record<string, string>) => void (row["level"] = "everything"),
    ],
    [
      "another time",
      (row: Record<string, string>) => void (row["at"] = "2020-01-01T00:00:00.000Z"),
    ],
    ["other settings", (row: Record<string, string>) => void (row["over"] = "full-access")],
    ["no seal", (row: Record<string, string>) => void delete row["seal"]],
  ])("%s", (_name, edit) => {
    change(edit);
    expect(keptLevel(shop, undefined)).toBeUndefined();
    expect(keptLevel(shop, "full-access")).toBeUndefined();
  });

  it("a row of another folder, put under this one's name", () => {
    mkdirSync(path.join(root, "other"));
    trustFolderAsItIs(at("other"));
    keepLevel(shop, "plan", undefined);
    keepLevel(at("other"), "auto-edit", undefined);
    const saved = JSON.parse(readFileSync(file(), "utf8")) as { folders: Record<string, unknown> };
    const [mine, others] = Object.keys(saved.folders);
    saved.folders[mine!] = saved.folders[others!];
    writeFileSync(file(), JSON.stringify(saved));
    expect(keptLevel(shop, undefined)).toBeUndefined();
  });

  it.each([
    "",
    "x",
    "[]",
    "{}",
    '{"protocol":"omega-kept-level/v2","folders":{}}',
    '{"protocol":"omega-kept-level/v1","folders":7}',
  ])("%j, and the next choice is kept again", (text) => {
    keepLevel(shop, "auto-edit", undefined);
    writeFileSync(file(), text);
    expect(keptLevel(shop, undefined)).toBeUndefined();
    keepLevel(shop, "plan", undefined);
    expect(keptLevel(shop, undefined)).toEqual({ level: "plan" });
  });

  it("another key", () => {
    keepLevel(shop, "auto-edit", undefined);
    writeFileSync(directoryTrustKeyPath(shop.env), `${"a".repeat(64)}\n`);
    expect(keptLevel(shop, undefined)).toBeUndefined();
  });
});

it("writes no path down", () => {
  keepLevel(shop, "auto-edit", undefined);
  expect(readFileSync(file(), "utf8")).not.toContain("shop");
});
