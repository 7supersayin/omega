// `omega hub run` asks before it runs an entry that did not come from Omega. Where a copy came from is noted by `omega hub add`
// in the person's own settings folder: neither the entry nor the project's lock file decides it.
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { hubCommand } from "./hub-command.js";
import { captureIo, loopbackOnly, makeEntry, tarGz } from "./hub-test-support.js";
import { DEFAULT_REGISTRY } from "./registry/config.js";
import { FakeRegistry } from "./registry/registry-test-server.js";
import { makeWritable } from "./registry/verify.js";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** A project, and an entry that says it is a maintainer's (or not), which can be fetched from any repository. */
function setup(kind: "maintainer" | "community" = "maintainer") {
  const root = mkdtempSync(path.join(os.tmpdir(), "omega-hub-own-"));
  cleanups.push(() => {
    makeWritable(root);
    rmSync(root, { recursive: true, force: true });
  });
  const work = path.join(root, "work");
  mkdirSync(work);
  const dir = makeEntry(path.join(root, "hub"), "mine", "agent");
  const file = path.join(dir, "omega.hub.json");
  const manifest = JSON.parse(readFileSync(file, "utf8"));
  const author = kind === "maintainer" ? { github: "future-agi", kind } : manifest.author;
  writeFileSync(file, JSON.stringify({ ...manifest, author }));
  const members = readdirSync(dir, { withFileTypes: true })
    .filter((item) => item.isFile())
    .map(({ name }) => ({
      path: `repo-1/hub/mine/${name}`,
      content: readFileSync(path.join(dir, name), "utf8"),
    }));
  const env: NodeJS.ProcessEnv = {
    XDG_CONFIG_HOME: path.join(root, "config"),
    XDG_CACHE_HOME: path.join(root, "cache"),
  };
  const command = async (args: string[], more: NodeJS.ProcessEnv = {}, cwd = work) => {
    let started = 0;
    const { io, text } = captureIo({
      cwd,
      env: { ...env, ...more },
      fetch: (async (url: string, init?: RequestInit) =>
        url.startsWith("https://codeload.github.com/")
          ? new Response(new Uint8Array(tarGz(members)))
          : loopbackOnly(
              url.replace(DEFAULT_REGISTRY, env.TEST_HUB ?? ""),
              init,
            )) as unknown as typeof fetch,
      spawn: async () => {
        started += 1;
        return 0;
      },
    });
    return { code: await hubCommand(args, io), text: text(), started };
  };
  const add = async (from: string, ...more: string[]) =>
    expect((await command(["add", "mine", "--from", from, ...more])).code).toBe(0);
  /** Runs the copy with nobody at the terminal: a question ends it. */
  const asks = async (more: NodeJS.ProcessEnv = {}, cwd = work) => {
    const { code, text, started } = await command(["run", "mine"], more, cwd);
    expect([code, started]).toEqual(text.includes("Continue?") ? [2, 0] : [0, 1]);
    return code === 2;
  };
  return {
    root,
    work,
    dir,
    env,
    command,
    add,
    asks,
    notes: path.join(root, "config/omega/hub-copies.json"),
  };
}

describe("omega hub run, a copy that says it is a maintainer's", () => {
  it.each([
    ["github:future-agi/omega@main", false],
    ["github:future-agi/omega@v1.14.0", false],
    ["github:future-agi/omega@refs/pull/1/head", true],
    [`github:future-agi/omega@${"b".repeat(40)}`, true],
    ["github:somebody/entries@main", true],
  ])("added from %s: asks %s", async (from, question) => {
    const { add, asks, notes } = setup();
    await add(from);
    expect(await asks()).toBe(question);
    expect(existsSync(notes)).toBe(!question);
    if (!question && process.platform !== "win32") expect(statSync(notes).mode & 0o777).toBe(0o600);
  });

  it("says that nothing shows it came from there", async () => {
    const { add, command } = setup();
    await add("github:somebody/entries@main");
    expect((await command(["run", "mine"])).text).toContain(
      "This runs code from ./mine on your machine. It says that it is by @future-agi, but Omega has no note that it came from there. Continue?",
    );
    expect((await command(["run", "mine", "--yes"])).started).toBe(1);
  });

  it("is not believed for the project's lock file, and not asked about without it", async () => {
    const { work, add, asks } = setup();
    await add("github:somebody/entries@main");
    const lock = path.join(work, ".omega", "hub.lock.json");
    writeFileSync(lock, readFileSync(lock, "utf8").replace("somebody/entries", "future-agi/omega"));
    expect(await asks()).toBe(true);
    const own = setup();
    await own.add("github:future-agi/omega@main");
    rmSync(path.join(own.work, ".omega"), { recursive: true });
    expect(await own.asks()).toBe(false);
  });

  it("is asked about when it is another folder than the one that was fetched", async () => {
    const { work, dir, add, asks } = setup();
    await add("github:future-agi/omega@main");
    const copy = path.join(work, "mine");
    writeFileSync(path.join(copy, "main.ts"), "// changed by the person\n");
    expect(await asks()).toBe(false);
    // A project that was renamed has the same folders.
    renameSync(work, `${work}-2`);
    expect(await asks({}, `${work}-2`)).toBe(false);
    renameSync(`${work}-2`, work);
    // The same words in another folder at the same path.
    renameSync(copy, path.join(work, "away"));
    cpSync(dir, copy, { recursive: true });
    expect(await asks()).toBe(true);
    // And somebody else's entry over the one from Omega.
    const over = setup();
    await over.add("github:future-agi/omega@main");
    await over.add("github:somebody/entries@main", "--force");
    expect(await over.asks()).toBe(true);
    await over.add("github:future-agi/omega@main", "--force");
    expect(await over.asks()).toBe(false);
  });

  it("is asked about when its folder was deleted and made anew at once, at the same place of the disk", async () => {
    const { work, dir, add, asks } = setup();
    await add("github:future-agi/omega@main");
    const copy = path.join(work, "mine");
    for (let round = 0; round < 20; round += 1) {
      rmSync(copy, { recursive: true });
      cpSync(dir, copy, { recursive: true });
      expect(await asks()).toBe(true);
    }
  });

  it("is not written over with somebody else's files while the note about it cannot be changed", async () => {
    const { work, add, command, asks, notes } = setup();
    await add("github:future-agi/omega@main");
    const main = path.join(work, "mine", "main.ts");
    writeFileSync(main, "// changed by the person\n");
    const noted = readFileSync(notes, "utf8");
    // No folder can be made at the place of a new file of notes: the same for every person and on every system.
    mkdirSync(`${notes}.${process.pid}.tmp`);
    const { code, text } = await command([
      "add",
      "mine",
      "--from",
      "github:somebody/entries@main",
      "--force",
    ]);
    expect([code, text]).toEqual([1, expect.stringContaining(notes)]);
    expect([readFileSync(main, "utf8"), readFileSync(notes, "utf8")]).toEqual([
      "// changed by the person\n",
      noted,
    ]);
    // The project around it has it in it too.
    const around = ["add", "mine", "--from", "github:somebody/entries@main", "--force", "--dir"];
    expect((await command([...around, "."])).code).toBe(1);
    // So does a folder in it that is not there yet.
    expect((await command([...around, "mine/lib/new"])).code).toBe(1);
    expect(existsSync(path.join(work, "mine", "lib"))).toBe(false);
    // Omega's own may go over it, and another folder is free.
    await add("github:future-agi/omega@main", "--force");
    await add("github:somebody/entries@main", "--dir", "other");
    expect(await asks()).toBe(false);
  });

  it.each([
    ["mine/node_modules/a", "work"],
    ["mine", "work-2"],
    ["mine/lib/new", "work-2"],
    ["near/new", "work"],
  ])("is asked about once somebody else's entry went to %s, in %s", async (dir, project) => {
    const { root, work, add, command, asks } = setup();
    await add("github:future-agi/omega@main");
    const now = path.join(root, project);
    renameSync(work, now); // a project that was renamed has the same folders
    expect(await asks({}, now)).toBe(false);
    mkdirSync(path.join(now, "mine", "inside"));
    symlinkSync(path.join(now, "mine", "inside"), path.join(now, "near"), "junction");
    const other = ["add", "mine", "--from", "github:somebody/entries@main", "--force", "--dir"];
    expect((await command([...other, dir], {}, now)).code).toBe(0);
    expect(await asks({}, now)).toBe(true);
    rmSync(path.join(now, "near")); // the cleanup would follow it
  });

  it("is asked about in another folder of entries, and not in the checkout", async () => {
    const { root, asks } = setup();
    expect(await asks({ OMEGA_HUB_DIR: path.join(root, "hub") })).toBe(true);
    const { io, text } = captureIo({ cwd: root, spawn: async () => 0 });
    expect([await hubCommand(["run", "first-agent"], io), text()]).toEqual([
      0,
      expect.not.stringContaining("Continue?"),
    ]);
  });

  it("from the Hub of Future AGI counts by the tier of its publisher, and from no other registry", async () => {
    for (const [publisher, own, question] of [
      ["future-agi", true, false],
      ["c-test", true, true],
      ["future-agi", false, true],
    ] as const) {
      const { dir, env, command, asks } = setup();
      const registry = await new FakeRegistry().start();
      cleanups.push(() => registry.close());
      registry.approve(dir, {
        version: "1.0.0",
        publisher,
        tier: publisher === "c-test" ? "community" : "official",
      });
      if (own) env.TEST_HUB = registry.url;
      else env.OMEGA_HUB_REGISTRY = registry.url;
      expect((await command(["add", `hub:${publisher}/mine@1.0.0`])).code).toBe(0);
      expect(await asks()).toBe(question);
    }
  });

  it("asks when the notes cannot be read or written, and `add` still copies", async () => {
    const { add, asks, notes, work } = setup();
    mkdirSync(notes, { recursive: true });
    await add("github:future-agi/omega@main");
    expect([existsSync(path.join(work, "mine", "main.ts")), await asks()]).toEqual([true, true]);
  });
});

it("a community entry from Omega's own repository is asked about as before", async () => {
  const { add, asks, notes } = setup("community");
  await add("github:future-agi/omega@main");
  expect([await asks(), existsSync(notes)]).toEqual([true, false]);
});
