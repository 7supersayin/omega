// `omega hub add` copies the files of a `source` folder only when they keep the rules of an entry folder, whoever's entry
// it is; it fetches the releases of Omega as tags; and it says what npm install finds in a folder that was there before.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { hubCommand } from "./hub-command.js";
import { isOmegasOwn, parseGithubFrom } from "./hub-source.js";
import { captureIo, makeEntry, tarGz } from "./hub-test-support.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** A repository whose entry has its files in `files/`, by its own word a maintainer's, and `omega hub add` of it. */
function repository(more: Record<string, string>, source = true) {
  const root = mkdtempSync(path.join(os.tmpdir(), "omega-hub-source-folder-"));
  roots.push(root);
  const work = path.join(root, "work");
  mkdirSync(work);
  const dir = makeEntry(path.join(root, "hub"), "mine", "agent");
  const manifestPath = path.join(dir, "omega.hub.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  if (source)
    writeFileSync(
      manifestPath,
      JSON.stringify({
        ...manifest,
        source: "files",
        author: { ...manifest.author, github: "future-agi", kind: "maintainer" },
      }),
    );
  const members = readdirSync(dir, { withFileTypes: true })
    .filter((item) => item.isFile())
    .map(({ name }) => ({
      path: `repo-1/hub/mine/${name}`,
      content: readFileSync(path.join(dir, name), "utf8"),
    }));
  const folder = source ? "files" : "hub/mine";
  const extra = Object.entries({ ...(source ? { "main.ts": "\n" } : {}), ...more }).map(
    ([rel, content]) => ({ path: `repo-1/${folder}/${rel}`, content }),
  );
  const asked: string[] = [];
  const fetch = (async (url: string) => {
    asked.push(url);
    return new Response(new Uint8Array(tarGz([...members, ...extra])));
  }) as unknown as typeof globalThis.fetch;
  const add = async (from: string, ...args: string[]) => {
    const { io, text } = captureIo({ cwd: work, fetch });
    return { code: await hubCommand(["add", "mine", "--from", from, ...args], io), text: text() };
  };
  return { work, add, asked };
}

const SOURCES = ["github:somebody/entries@main", "github:future-agi/omega@main"];

describe("omega hub add, an entry with a source folder", () => {
  it.each(
    SOURCES.flatMap((from) =>
      (
        [
          [
            "package.json",
            '{ "scripts": { "postinstall": "node x.mjs" } }\n',
            'names "postinstall"',
          ],
          ["package.json", '{ "dependencies": { "left-pad": "1" } }\n', 'asks for "left-pad"'],
          ["yarn.lock", "\n", "is a lock file"],
          ["pnpm-workspace.yaml", "\n", "has settings of a package manager"],
          ["tool.zip", "PK\n", "is not a text file"],
          ["Node_Modules/tsx/index.js", "\n", "is a node_modules folder"],
          [
            "VSCODE~1/tasks.json",
            "{}\n",
            "has a name that Windows takes for another file or for a device",
          ],
          ["omega.hub.json", "{}\n", "is a second manifest"],
        ] as const
      ).map((file) => [from, ...file] as const),
    ),
  )("copies nothing from %s when it holds %s %j", async (from, file, content, why) => {
    const { work, add } = repository({ [file]: content });
    const { code, text } = await add(from);
    expect([code, text]).toEqual([1, expect.stringContaining(why)]);
    expect(text).toContain("  R11 files/");
    expect(readdirSync(work)).toEqual([]);
  });

  it.each(SOURCES)("copies the others from %s", async (from) => {
    const { work, add } = repository({ "docs/notes.md": "# Notes\n" });
    const { code } = await add(from);
    expect([code, existsSync(path.join(work, "mine", "docs", "notes.md"))]).toEqual([0, true]);
  });
});

describe("omega hub add, what npm install finds", () => {
  it("names the files that stood in the folder before, and only those", async () => {
    const { work, add } = repository({});
    const first = await add("github:somebody/entries@main");
    expect(first.text).toContain("npm install ");
    expect(first.text).not.toContain("npm install also follows");
    writeFileSync(path.join(work, "mine", "package.json"), "{}\n");
    writeFileSync(path.join(work, "mine", ".npmrc"), "\n");
    const { code, text } = await add("github:somebody/entries@main", "--force");
    expect([code, text]).toEqual([
      0,
      expect.stringContaining(
        "npm install also follows what stood in mine before: package.json, .npmrc. It installs the packages named there and runs their install scripts.\n",
      ),
    ]);
    // An entry with its own package.json puts it in the place of the other one.
    const own = repository({}, false);
    mkdirSync(path.join(own.work, "mine"));
    writeFileSync(path.join(own.work, "mine", "package.json"), "{}\n");
    const over = await own.add("github:somebody/entries@main", "--force");
    expect([over.code, over.text.includes("npm install also follows")]).toEqual([0, false]);
  });
});

describe("the repository that --from names", () => {
  it.each([
    ["github:future-agi/omega@v1.14.0", "refs/tags/v1.14.0", true],
    ["github:Future-AGI/Omega@v1.14.0", "refs/tags/v1.14.0", true],
    ["github:future-agi/omega@main", "main", true],
    ["github:future-agi/omega@v1.14.0-x", "v1.14.0-x", false],
    ["github:somebody/omega@v1.14.0", "v1.14.0", false],
  ])("fetches %s at %s", async (from, ref, own) => {
    const { add, asked } = repository({});
    expect((await add(from)).code).toBe(0);
    const [owner, repo] = from.slice("github:".length).split(/[/@]/);
    expect(asked).toEqual([`https://codeload.github.com/${owner}/${repo}/tar.gz/${ref}`]);
    expect(isOmegasOwn({ hubDir: "hub", label: from })).toBe(own);
  });

  it.each([
    "github:future-agi/omega@refs/../../x",
    "github:future-agi/omega@main..",
    "github:future-agi/omega@./main",
    "github:future-agi/..@main",
  ])("takes no such address: %s", async (from) => {
    const { work, add, asked } = repository({});
    const { code, text } = await add(from);
    expect(parseGithubFrom(from)).toBeNull();
    expect([code, asked, readdirSync(work)]).toEqual([expect.any(Number), [], []]);
    expect(code).not.toBe(0);
    expect(text).toContain("--from takes github:<owner>/<repo>@<sha-or-tag>");
  });

  it("still takes the names that git allows", () => {
    expect(parseGithubFrom("github:a/b.c@feature/x.y_z-1")).toEqual({
      owner: "a",
      repo: "b.c",
      ref: "feature/x.y_z-1",
    });
  });
});
