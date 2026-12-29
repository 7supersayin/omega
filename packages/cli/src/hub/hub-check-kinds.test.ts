// `omega hub check` looks at the kind of each file in a new version, and only warns about code that nothing names. A name
// that begins with a dot is copied from nowhere, on every way in. The other rules for new versions let an entry through that
// is published: on the Hub, or in Omega's own repository. The runner is injected, so nothing is started.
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
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("./hub-runner.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./hub-runner.js")>()),
  spawnCapture: async (args: readonly string[]) => ({
    code: 0,
    signal: null,
    timedOut: false,
    chunks: [],
    output: args.includes("--test") ? "" : "a fixed line\n",
  }),
}));

import { hubCommand } from "./hub-command.js";
import { captureIo, makeEntry, tarGz, tempHub } from "./hub-test-support.js";
import { FakeRegistry } from "./registry/registry-test-server.js";
import { makeWritable } from "./registry/verify.js";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function entryWith(file: string) {
  const hub = tempHub();
  cleanups.push(hub.cleanup);
  writeFileSync(path.join(makeEntry(hub.hubDir, "mine", "app"), file), "{}\n");
  const run = async (...args: string[]) => {
    const { io, text } = captureIo({ cwd: hub.work, env: { OMEGA_HUB_DIR: hub.hubDir } });
    return { code: await hubCommand(args, io), text: text() };
  };
  return { hub, run };
}

describe("omega hub check, the kinds of files", () => {
  it("passes with a warning about code that no other file names", async () => {
    const { run } = entryWith("helper.ts");
    const { code, text } = await run("check", "mine");
    expect([code, text]).toEqual([
      0,
      expect.stringContaining("PASS mine (R1-R15)\n  WARN R3 files  "),
    ]);
    expect(text).toContain("helper.ts: no other file of the entry names helper.ts");
    const json = JSON.parse((await run("check", "mine", "--json")).text);
    expect([json.ok, json.entries[0].findings, json.entries[0].warnings.length]).toEqual([
      true,
      [],
      1,
    ]);
  });

  it("refuses settings at the top of a new version", async () => {
    const { run } = entryWith("tsconfig.json");
    const checked = await run("check", "mine");
    expect(checked.code).toBe(1);
    expect(checked.text).toContain("fix: put it into a folder, such as data/tsconfig.json\n");
    expect(JSON.parse((await run("check", "mine", "--json")).text).entries[0]).not.toHaveProperty(
      "warnings",
    );
  });
});

/** An entry with one more file, and `omega hub add` of it by each way in. Everything that was copied is in `work`. */
async function entryOf(file: string) {
  const hub = tempHub();
  cleanups.push(hub.cleanup);
  const dir = makeEntry(hub.hubDir, "mine", "app");
  mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  writeFileSync(path.join(dir, file), "{}\n");
  const files = (root: string, below = ""): string[] =>
    readdirSync(path.join(root, below), { withFileTypes: true }).flatMap((item) =>
      item.isDirectory() ? files(root, `${below}${item.name}/`) : [`${below}${item.name}`],
    );
  const run = async (args: string[], io: Parameters<typeof captureIo>[0] = {}) => {
    const { io: made, text } = captureIo({ cwd: hub.work, ...io });
    return { code: await hubCommand(args, made), text: text() };
  };
  const tarball = (more: { path: string; content: string }[] = []) =>
    (async () =>
      new Response(
        new Uint8Array(
          tarGz([
            ...files(dir).map((rel) => ({
              path: `repo-1/hub/mine/${rel}`,
              content: readFileSync(path.join(dir, rel), "utf8"),
            })),
            ...more,
          ]),
        ),
      )) as unknown as typeof fetch;
  const from = (source: string) => run(["add", "mine", "--from", source], { fetch: tarball() });
  return {
    hub,
    dir,
    run,
    tarball,
    copied: () => existsSync(path.join(hub.work, "mine", file)),
    ways: {
      "another folder (OMEGA_HUB_DIR)": () =>
        run(["add", "mine"], { env: { OMEGA_HUB_DIR: hub.hubDir } }),
      "somebody's repository": () => from("github:somebody/entries@main"),
      "a pull request into Omega's repository": () =>
        from("github:future-agi/omega@refs/pull/1/head"),
      "a commit of Omega's repository": () => from(`github:future-agi/omega@${"b".repeat(40)}`),
      "Omega's repository": () => from("github:future-agi/omega@main"),
      "a release of Omega": () => from("github:Future-AGI/omega@v1.13.2"),
      "Omega's checkout": () => {
        mkdirSync(path.join(hub.root, "scripts", "hub"), { recursive: true });
        for (const name of ["preload.mjs", "live-preload.mjs"])
          writeFileSync(path.join(hub.root, "scripts", "hub", name), "");
        writeFileSync(
          path.join(hub.root, "package.json"),
          '{ "devDependencies": { "tsx": "1.0.0" } }\n',
        );
        mkdirSync(path.join(hub.root, "node_modules", "tsx"), { recursive: true });
        writeFileSync(
          path.join(hub.root, "node_modules", "tsx", "package.json"),
          '{ "name": "tsx", "version": "1.0.0", "main": "index.js" }\n',
        );
        writeFileSync(path.join(hub.root, "node_modules", "tsx", "index.js"), "");
        return run(["add", "mine"], { repoRoot: hub.root });
      },
      "the Hub": async () => {
        const registry = await new FakeRegistry().start();
        const xdg = mkdtempSync(path.join(os.tmpdir(), "omega-hub-kinds-"));
        cleanups.push(
          () => registry.close(),
          () => {
            makeWritable(xdg);
            rmSync(xdg, { recursive: true, force: true });
          },
        );
        registry.approve(dir, { version: "1.0.0" });
        const env = {
          XDG_CONFIG_HOME: path.join(xdg, "config"),
          XDG_CACHE_HOME: path.join(xdg, "cache"),
          OMEGA_HUB_REGISTRY: registry.url,
        };
        return run(["add", "hub:future-agi/mine@1.0.0"], { env });
      },
    },
  };
}
const WAYS = [
  "another folder (OMEGA_HUB_DIR)",
  "somebody's repository",
  "a pull request into Omega's repository",
  "a commit of Omega's repository",
  "Omega's repository",
  "a release of Omega",
  "Omega's checkout",
  "the Hub",
] as const;

describe("omega hub add, the kinds of files", () => {
  it.each(
    WAYS.flatMap((way) =>
      [
        ".vscode/tasks.json",
        ".claude/settings.json",
        ".mcp.json",
        ".github/workflows/x.yml",
        ".Omega/hooks.json",
      ].map((file) => [way, file] as const),
    ),
  )("copies nothing of an entry from %s that has %s", async (way, file) => {
    const { hub, ways } = await entryOf(file);
    const { code, text } = await ways[way]();
    expect([code, text]).toEqual([
      1,
      expect.stringContaining(`${file} has a name that begins with a dot`),
    ]);
    expect(readdirSync(hub.work)).toEqual([]);
  });

  it.each(WAYS)(
    "takes settings at the top only from an entry that is published: %s",
    async (way) => {
      const { ways, copied } = await entryOf("tsconfig.json");
      const { code, text } = await ways[way]();
      const published = WAYS.indexOf(way) >= WAYS.indexOf("Omega's repository");
      expect([code, copied(), text]).toEqual([
        published ? 0 : 1,
        published,
        expect.stringContaining(
          published ? "Copied " : "tsconfig.json stands where tools look for their settings",
        ),
      ]);
    },
  );

  it("looks at the source folder of an entry too, because its files are the ones that are copied", async () => {
    const { hub, dir, run, tarball } = await entryOf("notes.md");
    const manifest = JSON.parse(readFileSync(path.join(dir, "omega.hub.json"), "utf8"));
    writeFileSync(
      path.join(dir, "omega.hub.json"),
      JSON.stringify({
        ...manifest,
        source: "examples/mine",
        author: { ...manifest.author, kind: "maintainer" },
      }),
    );
    const fetch = tarball(
      [".vscode/tasks.json", "main.ts"].map((rel) => ({
        path: `repo-1/examples/mine/${rel}`,
        content: "\n",
      })),
    );
    const { code, text } = await run(["add", "mine", "--from", "github:somebody/entries@main"], {
      fetch,
    });
    expect([code, text]).toEqual([
      1,
      expect.stringContaining(
        "R11 examples/mine/.vscode/tasks.json: .vscode/tasks.json has a name that begins with a dot",
      ),
    ]);
    expect(readdirSync(hub.work)).toEqual([]);
  });

  it("copies nothing into a remix of an entry that has such a name", async () => {
    const { hub, run } = await entryOf(".claude/settings.json");
    const { code, text } = await run(["new", "my-mine", "--from", "mine", "--dir", hub.work], {
      env: { OMEGA_HUB_DIR: hub.hubDir },
    });
    expect([code, text]).toEqual([
      1,
      expect.stringContaining(".claude/settings.json has a name that begins with a dot"),
    ]);
    expect(readdirSync(hub.work)).toEqual([]);
  });
});
