/** What a search really leaves out, name by name: each file that it does not find is one that Omega names, and no other. The searches run for real. */
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { grepLeavesOut } from "./grep-leaves-out.js";
import { holdsSecrets } from "./looking-commands.js";
import { withReplacedParts } from "./plain-command-line.js";
import { changesOfSearches, saysLeftOut } from "./yes-kinds.js";

const TEMPLATES = [".env.example", ".env.sample", ".env.template", ".env.dist", ".ENV.Example"];
const PRIVATE = [
  ...[
    ".env",
    ".ENV",
    ".Env.Prod",
    ".envrc",
    ".env-old",
    ".env.local",
    ".env.production",
    ".env.test",
  ],
  ...[".env.development", ".env.staging", ".env.dev", ".env.e", ".env.ex", ".env.exa", ".env.exam"],
  ...[
    ".env.examp",
    ".env.exampl",
    ".env.examples",
    ".env.example.local",
    ".env.temp",
    ".env.templat",
  ],
  ...[
    ".env.sampler",
    ".env.samp",
    ".env.di",
    ".env.dis",
    ".env.dist.bak",
    ".env.x",
    ".env.tmpl",
    ".env.",
  ],
  ...[
    ".env.exbmple",
    ".env.sbmple",
    ".env.district",
    "prod.env",
    ".npmrc",
    "id_rsa",
    "ID_RSA",
    "id_rsa.pub",
  ],
  ...[
    "a.pem",
    "Server.KEY",
    "credentials",
    "credentials.json",
    "secrets.yaml",
    "client_secret_1.json",
  ],
  ...[".ssh/config", ".Aws/credentials", ".config/gh/hosts.yml"],
];
/** Nobody looks for a file of their own in these, so they are left out without a word. */
const WITHOUT_A_WORD = [".omega/auth.json", ".git/config"];
/** Nothing private has to stand in these, and a pattern for the private ones takes them along: then Omega says so. */
const ALONG = ["example.env", ".config/app.json"];
const ORDINARY = [
  ...["env.ts", "environment.md", "a.env.ts", "src/keys.ts", "keyboard.json", "credentials.ts"],
  ...["secret.ts", "docs/env.md", "config/app.json", "my notes.txt", "pem.txt", "id_card.txt"],
];
let root: string;
beforeAll(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-leaves-out-")));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** Whether a search in a folder with only this file finds it, and what Omega says. */
function search(
  name: string,
  line = "grep -rn MARK .",
): { finds: boolean; says: string | undefined } {
  const folder = mkdtempSync(path.join(root, "f-"));
  mkdirSync(path.dirname(path.join(folder, name)), { recursive: true });
  writeFileSync(path.join(folder, name), "MARK\n");
  const own = withReplacedParts(line, changesOfSearches(folder, line, undefined));
  expect(own).not.toBe(line);
  const { stdout, stderr } = spawnSync("bash", ["-c", own], { cwd: folder, encoding: "utf8" });
  expect(stderr).toBe("");
  return { finds: stdout.includes("MARK"), says: saysLeftOut(folder, line) };
}

describe("a search that Omega runs by itself", () => {
  it.each([...TEMPLATES, ...ORDINARY])("finds what stands in %s", (name) => {
    expect(search(name)).toEqual({ finds: true, says: undefined });
    expect(holdsSecrets(name)).toBe(false);
  });
  it.each([...PRIVATE, ...ALONG])("leaves %s out and says so", (name) => {
    const { finds, says } = search(name);
    expect([finds, says?.startsWith("Not searched: ")]).toEqual([false, true]);
  });
  it.each(WITHOUT_A_WORD)("leaves %s out", (name) => {
    expect(search(name)).toEqual({ finds: false, says: undefined });
  });
  it("names a file that the line itself names", () => {
    for (const name of ["example.env", ".env.example"])
      writeFileSync(path.join(root, name), "MARK\n");
    expect(saysLeftOut(root, "grep -rn MARK example.env")).toBe(
      "Not searched: example.env. It can hold secrets; the person can look there.",
    );
    expect(saysLeftOut(root, "grep -rn MARK .env.example")).toBeUndefined();
  });
  it("finds a template next to its private file, and the one that is named", () => {
    writeFileSync(path.join(root, ".env"), "MARK\n");
    writeFileSync(path.join(root, ".env.example"), "MARK\n");
    for (const line of ["grep -rn MARK .", "grep -rnH MARK .env.example"]) {
      const own = withReplacedParts(line, changesOfSearches(root, line, undefined));
      const { stdout } = spawnSync("bash", ["-c", own], { cwd: root, encoding: "utf8" });
      expect(stdout).toContain(".env.example:1:MARK");
      expect(stdout).not.toContain(".env:1");
    }
  });
});

it("says 'and more' where it did not look at every name", () => {
  const folder = mkdtempSync(path.join(root, "wide-"));
  writeFileSync(path.join(folder, ".env"), "");
  mkdirSync(path.join(folder, "z"));
  for (let n = 0; n < 5_100; n += 1) writeFileSync(path.join(folder, "z", `n${n}`), "");
  expect(saysLeftOut(folder, "grep -rn x .")).toBe(
    "Not searched: .env and more. They can hold secrets; the person can look there.",
  );
});

describe("a grep that cannot leave files out", () => {
  it("is noticed", async () => {
    expect(await grepLeavesOut()).toBe(true);
    const bin = mkdtempSync(path.join(root, "bin-"));
    const real = execFileSync("bash", ["-c", "command -v sh"], { encoding: "utf8" }).trim();
    writeFileSync(
      path.join(bin, "grep"),
      `#!${real}\necho "grep: unrecognized option: exclude=" >&2\nexit 1\n`,
    );
    chmodSync(path.join(bin, "grep"), 0o755);
    expect(await grepLeavesOut({ PATH: bin })).toBe(false);
    expect(await grepLeavesOut({ PATH: path.join(root, "nothing") })).toBe(false);
  });
});
