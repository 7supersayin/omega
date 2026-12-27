import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createBaselineBashTools, type JsonObject, LocalSandbox, type Sandbox } from "@omega/core";
import { chatSearchTool } from "./agent-runtime.js";
import { isPassedOver, leftOutPatterns } from "./looking-commands.js";
import { createReadRootSandbox } from "./read-root-sandbox.js";
import { chatSandboxPolicy } from "./sandbox-policy.js";
import { searchesLeaveOut } from "./searches-leave-out.js";

// Every case starts many real searches, which a busy machine runs slowly.
vi.setConfig({ testTimeout: 60_000 });

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function folder(files: readonly string[] = []): string {
  const root = mkdtempSync(path.join(tmpdir(), "omega-left-out-"));
  roots.push(root);
  for (const file of files) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), `MARK ${file}\n`);
  }
  return root;
}
const which = (program: string): string | undefined => {
  try {
    return execFileSync("which", [program], { encoding: "utf8" }).trim() || undefined;
  } catch {
    return undefined;
  }
};
/** A PATH with only what the search needs. */
function programs(...more: readonly string[]): string {
  const dir = folder();
  for (const program of ["bash", "sh", "find", "xargs", "grep", "head", "cat", ...more]) {
    const found = which(program);
    if (found !== undefined) symlinkSync(found, path.join(dir, program));
  }
  return dir;
}

const PRIVATE = [
  ".env",
  ".env.local",
  ".env.exampl",
  "sub/.env.examples",
  "sub/.envrc",
  "sub/.env.private",
  "sub/.ENV.Prod",
  ".npmrc",
  "sub/.netrc",
  "id_rsa",
  "sub/id_ed25519",
  "deploy.pem",
  "sub/Server.KEY",
  "credentials.json",
  "sub/service-account.json",
  ".aws/credentials",
  "sub/.ssh/config",
  "infra/terraform.tfstate",
];
const ORDINARY = [
  ".env.example",
  "sub/.env.sample",
  ".env.local.example",
  "sub/.env.production.dist",
  "app.ts",
  "src/credentials.ts",
  "src/secrets/read.ts",
  "docs/secrets.md",
  "src/env.ts",
  "keys/index.ts",
  "sub/pem-reader.py",
  "src/id-rsa.ts",
];
const ALL = { includeHidden: true, includeIgnored: true };

const tools = [...createBaselineBashTools({ loginShell: false }), chatSearchTool()];
const run = async (name: string, input: JsonObject, sandbox: Sandbox) =>
  (await tools
    .find((one) => one.name === name)!
    .execute(input, { sandbox } as never)) as unknown as Record<string, unknown>;
/** The files whose content stands in a result. */
const shown = (result: Record<string, unknown>): string[] =>
  [...JSON.stringify(result["matches"]).matchAll(/MARK ([\w./-]+)/gu)]
    .map(([, file]) => file!)
    .sort();

for (const engine of ["ripgrep", "grep"] as const)
  describe.skipIf(engine === "ripgrep" && which("rg") === undefined)(
    `the search tool with ${engine}`,
    () => {
      const sandboxAt = (root: string): LocalSandbox => {
        const bin = programs(...(engine === "ripgrep" ? ["rg"] : []));
        return new LocalSandbox({
          ...chatSandboxPolicy(root),
          extraWritablePaths: [bin],
          env: { PATH: bin },
        });
      };

      it("passes over the files that can hold secrets, at any depth, and finds all others", async () => {
        const sandbox = sandboxAt(folder([...PRIVATE, ...ORDINARY]));
        const found = await run("grep", { pattern: "MARK", ...ALL }, sandbox);
        expect(found["engine"]).toBe(engine);
        expect(shown(found)).toEqual([...ORDINARY].sort());
        for (const mode of ["files", "count"]) {
          const text = String(
            (await run("grep", { pattern: "MARK", mode, ...ALL }, sandbox))["matches"],
          );
          expect(text, mode).toContain("app.ts");
          for (const file of PRIVATE) expect(text, `${mode} ${file}`).not.toContain(`${file}\n`);
        }
      });

      it("says what it passed over, whatever stands in it, and nothing where there is no such file", async () => {
        const root = folder([...PRIVATE, ...ORDINARY]);
        const sandbox = sandboxAt(root);
        for (const pattern of ["MARK", "stands nowhere"])
          expect((await run("grep", { pattern, ...ALL }, sandbox))["notSearched"], pattern).toBe(
            "Not searched: .aws, .env, .env.exampl and 15 more. They can hold secrets; the person can look there.",
          );
        const sub = await run("grep", { pattern: "MARK", path: "infra", ...ALL }, sandbox);
        expect(sub["notSearched"]).toBe(
          "Not searched: infra/terraform.tfstate. It can hold secrets; the person can look there.",
        );
        expect(await run("grep", { pattern: "MARK", path: "src" }, sandbox)).not.toHaveProperty(
          "notSearched",
        );
        const other = await run("grep", { pattern: "MARK", glob: "*.ts" }, sandbox);
        expect(other).not.toHaveProperty("notSearched");
      });

      it("is not filled up by the rows of such a file", async () => {
        const root = folder([...PRIVATE, ...ORDINARY]);
        writeFileSync(path.join(root, "infra/terraform.tfstate"), "MARK infra/state\n".repeat(900));
        const found = await run("grep", { pattern: "MARK", ...ALL }, sandboxAt(root));
        expect(shown(found)).toEqual([...ORDINARY].sort());
        expect([found["matchCount"], found["truncated"]]).toEqual([ORDINARY.length, false]);
      });

      it("does not let a pattern for names take such a file back in", async () => {
        const sandbox = sandboxAt(folder([...PRIVATE, ...ORDINARY]));
        for (const glob of ["id_rsa", "*.pem", ".npmrc", ".env*", "**/*", "*"]) {
          const found = shown(await run("grep", { pattern: "MARK", glob, ...ALL }, sandbox));
          expect(
            found.filter((file) => PRIVATE.includes(file)),
            glob,
          ).toEqual([]);
        }
      });

      it("searches a file or folder that is named, as before", async () => {
        const sandbox = sandboxAt(folder([...PRIVATE, ...ORDINARY]));
        for (const file of [".npmrc", "id_rsa", ".env.local", "credentials.json", "deploy.pem"]) {
          const found = await run("grep", { pattern: "MARK", path: file }, sandbox);
          expect(shown(found), file).toEqual([file]);
          expect(found, file).not.toHaveProperty("notSearched");
        }
        const inside = await run("grep", { pattern: "MARK", path: ".aws", ...ALL }, sandbox);
        expect(shown(inside)).toEqual([".aws/credentials"]);
      });

      it("leaves the list of names as it was", async () => {
        const sandbox = sandboxAt(folder([...PRIVATE, ...ORDINARY]));
        const { paths } = await run("find_files", { name: "*", ...ALL }, sandbox);
        expect(paths).toEqual(
          expect.arrayContaining(["./id_rsa", "./.npmrc", "./credentials.json"]),
        );
      });
    },
  );

describe("a folder that the person has added for reading", () => {
  it("is searched, and is not named as passed over", async () => {
    const root = folder(["secrets/notes.txt", "secrets/deep/plan.txt", ".npmrc", "app.ts"]);
    const added: string[] = [];
    const sandbox = createReadRootSandbox({ primaryRoot: root, getExtraReadDirs: () => added });
    const closed = await run("grep", { pattern: "MARK", ...ALL }, sandbox);
    expect(shown(closed)).toEqual(["app.ts"]);
    expect(closed["notSearched"]).toContain("Not searched: .npmrc, secrets.");
    added.push("secrets");
    const opened = await run("grep", { pattern: "MARK", ...ALL }, sandbox);
    expect(shown(opened)).toEqual(["app.ts", "secrets/deep/plan.txt", "secrets/notes.txt"]);
    expect(opened["notSearched"]).toContain("Not searched: .npmrc.");
  });
});

describe("what a search says", () => {
  afterEach(() => vi.restoreAllMocks());
  it("is said on Windows too, where Omega changes no search in a line of the shell", () => {
    const root = folder([...PRIVATE, ...ORDINARY]);
    vi.spyOn(process, "platform", "get").mockReturnValue("win32");
    expect(searchesLeaveOut(root)("sub")?.says({ hidden: true })).toMatch(
      /^Not searched: sub\/\.ENV\.Prod, /u,
    );
  });
  it("follows links to the open folder and to an added one", async () => {
    const real = folder(["secrets/notes.txt", ".ssh/config", "app.ts", ".npmrc"]);
    const link = path.join(folder(), "link");
    symlinkSync(real, link);
    for (const [primaryRoot, at] of [
      [link, real],
      [real, link],
      [link, link],
    ] as const) {
      const added = [path.join(at, "secrets"), path.join(at, ".ssh")];
      const leaves = searchesLeaveOut(primaryRoot, added)("");
      expect(
        ["secrets/notes.txt", ".ssh/config", "app.ts", ".npmrc"].map((one) => leaves?.hides(one)),
      ).toEqual([false, false, false, true]);
      expect(leaves?.says({ hidden: true })).toBe(
        "Not searched: .npmrc. It can hold secrets; the person can look there.",
      );
    }
  });
});

describe("file_search", () => {
  it("passes over the same files and says so", async () => {
    const root = folder([...PRIVATE, ...ORDINARY]);
    const sandbox = createReadRootSandbox({ primaryRoot: root });
    const found = await run("file_search", { query: "MARK" }, sandbox);
    expect(shown(found)).toEqual([...ORDINARY].sort());
    expect(found["notSearched"]).toContain("Not searched: .aws, .env, .env.exampl and 15 more.");
  });
});

describe("the patterns for grep and rg", () => {
  it("say the same as the rule that Omega itself reads names by", () => {
    const words = ["example", "sample", "template", "dist"];
    const ends = words.flatMap((word) => [...word].map((_, at) => word.slice(at)));
    const names = [
      "",
      ".",
      ".local",
      ".local.",
      "rc",
      ".x",
      "." + "prod-",
      ".EXAMPLE",
      ".a.b.",
    ].flatMap((start) =>
      ["", "s", ...ends, ...words.map((word) => `${word}s`)].map((end) => `.env${start}${end}`),
    );
    const all = [
      ...new Set([
        ...names,
        ...PRIVATE.map((one) => path.basename(one)),
        ...ORDINARY.map((one) => path.basename(one)),
      ]),
    ];
    const root = folder(all.map((name, at) => `${at}/${name}`));
    const { files, folders } = leftOutPatterns();
    const expected = all.filter((name) => !isPassedOver(name, false)).sort();
    const listed = (program: string, args: readonly string[]): string[] =>
      execFileSync(program, [...args, "MARK", "."], { cwd: root, encoding: "utf8" })
        .trim()
        .split("\n")
        .map((line) => path.basename(line))
        .sort();
    const options = [
      ...files.map((one) => `--exclude=${one}`),
      ...folders.map((one) => `--exclude-dir=${one}`),
    ];
    expect(listed("grep", ["-rl", ...options])).toEqual(expected);
    if (which("rg") === undefined) return;
    const globs = [...files, ...folders].flatMap((one) => ["-g", `!${one}`]);
    expect(listed("rg", ["-l", "--hidden", "--no-ignore", ...globs])).toEqual(expected);
  });
});
