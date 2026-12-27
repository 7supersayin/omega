// A version that npm took back: never installed by itself, not started when nobody has started it, and named at the start.
import { existsSync, mkdirSync, mkdtempSync, readlinkSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { writeNpmInstall } from "./npm-install.test-helper.js";
import {
  type PackageManagerSeams,
  runPackageManagerUpdate,
  useKeptCopy,
} from "./package-manager-update.js";
import { keptCopyOf, linkedCopy, readyCopies } from "./ready-copy.js";
import { defaultProbeVersion } from "./staged-install.js";
import { readUpdateCheckState } from "./start-notice.js";
import { isTakenBackByNpm } from "./taken-back.js";
import { maybeShowUpdateNotice } from "./update-command.js";

const PACKAGE = "@future-agi/omega";
const roots: string[] = [];
afterEach(() => {
  vi.unstubAllGlobals();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function world() {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-taken-back-")));
  roots.push(root);
  const prefix = path.join(root, "prefix");
  writeNpmInstall(prefix, "1.15.0");
  const env = { OMEGA_HOME: path.join(root, "home"), PATH: process.env["PATH"] };
  const method = { kind: "npm-registry", packageName: PACKAGE, version: "1.15.0", prefix } as const;
  const npm = {
    latest: "1.15.1" as string | undefined,
    back: [] as string[],
    answers: true,
    loads: [] as string[],
  };
  const update = async (
    args: readonly string[],
    seams: PackageManagerSeams = {},
  ): Promise<string> => {
    let text = "";
    const io = { env, stdout: { write: (value: string) => ((text += value), true) } };
    await runPackageManagerUpdate({
      args,
      io,
      env,
      method,
      seams: {
        fetchLatestVersion: async () => npm.latest,
        isServed: async () => true,
        isTakenBack: async (_name, version) =>
          npm.answers ? npm.back.includes(version) : undefined,
        publishedSize: async () => undefined,
        waitForLauncherExit: async () => true,
        waitForOthers: async () => undefined,
        otherInstallProcesses: () => [4242], // a chat is open
        platform: "linux",
        runStep: (step) => {
          npm.loads.push(npm.latest!);
          if (step.tool === "npm") writeNpmInstall(step.prefix, npm.latest!);
          return { status: 0 };
        },
        ...seams,
      },
    });
    return text;
  };
  const command = (): string | undefined =>
    defaultProbeVersion(path.join(prefix, "bin", "omega"), env);
  return {
    prefix,
    env,
    npm,
    command,
    look: async () => void (await update(["--check", "--background"])),
    byHand: () => update([]),
    check: () => update(["--check"]),
    /** What the launcher of a version leaves when somebody starts it. */
    begin: () => void mkdirSync(path.join(linkedCopy(prefix, PACKAGE)!, ".omega-sessions")),
    says: (): string => {
      let text = "";
      const io = { env, stdout: { write: (value: string) => ((text += value), true) } };
      maybeShowUpdateNotice(io as never, root, env, {
        spawn: () => ({ unref: () => undefined }),
        detectMethod: () => method,
        interactive: true,
        running: command() ?? "",
      });
      return text;
    },
    state: () => readUpdateCheckState(env),
  };
}

describe("a version that npm took back", () => {
  it("is not installed by itself, also while npm still names it as the newest", async () => {
    const { npm, look, command, says, state } = world();
    npm.back = ["1.15.1"];
    await look();
    expect([command(), npm.loads, says(), state()?.updateAvailable]).toEqual([
      "1.15.0",
      [],
      "",
      false,
    ]);
    npm.latest = "1.15.2"; // the repaired one
    await look();
    expect([command(), npm.loads]).toEqual(["1.15.2", ["1.15.2"]]);
  });

  it.each([
    ["npm names the one before", "1.15.0"],
    ["npm still names it", "1.15.1"],
  ])("is not started when it was ready and nobody had started it: %s", async (_name, latest) => {
    const { prefix, npm, look, command, says } = world();
    await look();
    expect(command()).toBe("1.15.1");
    Object.assign(npm, { latest, back: ["1.15.1"] });
    await look();
    expect([command(), says(), npm.loads]).toEqual(["1.15.0", "", ["1.15.1"]]);
    await look(); // and it does not come again
    expect([command(), npm.loads]).toEqual(["1.15.0", ["1.15.1"]]);
    expect(
      readyCopies(prefix, PACKAGE).map(({ root }) => existsSync(path.join(root, "retired"))),
    ).toEqual([true]);
  });

  it("stays when somebody has started it: each start names it, and `omega update` goes to the newest, also to an older one", async () => {
    const { prefix, npm, look, command, begin, says, byHand, check } = world();
    await look();
    begin();
    Object.assign(npm, { latest: "1.15.0", back: ["1.15.1"] });
    await look();
    expect(command()).toBe("1.15.1");
    const line = "! omega 1.15.1 was taken back — `omega update` brings 1.15.0\n";
    expect([says(), says()]).toEqual([line, line]);
    expect(await check()).toBe(
      "omega update — 1.15.1 was taken back, and 1.15.0 is the newest.\n  go to it with: `omega update`.\n",
    );
    const text = await byHand();
    expect(text).toContain("omega 1.15.1 was taken back, and 1.15.0 is the newest");
    expect(text).toContain("✓ updated omega 1.15.1 → 1.15.0.");
    expect(text).not.toContain("puts 1.15.1 back");
    expect([command(), says()]).toEqual(["1.15.0", ""]);
    expect(npm.loads).toEqual(["1.15.1"]); // 1.15.0 was still here
    expect(readlinkSync(path.join(prefix, "bin", "omega"))).not.toContain(".omega-ready");
  });

  it("changes nothing while npm does not answer", async () => {
    const { npm, look, command, says, byHand } = world();
    await look();
    Object.assign(npm, { latest: "1.15.0", back: ["1.15.1"], answers: false });
    await look();
    expect([command(), says()]).toEqual(["1.15.1", ""]);
    expect(await byHand()).toContain("already up to date (omega 1.15.1)");
  });

  it("a person who went back to it is not brought to the newer one that was left", async () => {
    const { prefix, env, npm, look, command } = world();
    await look();
    npm.latest = "1.15.2";
    await look();
    expect(
      useKeptCopy(keptCopyOf(prefix, PACKAGE, "1.15.1")!, prefix, PACKAGE, env),
    ).toBeUndefined();
    Object.assign(npm, { latest: "1.15.1", back: ["1.15.1"] });
    await look();
    expect(command()).toBe("1.15.1");
  });
});

describe("what npm says about one version", () => {
  const answer = async (status: number, body: unknown): Promise<boolean | undefined> => {
    vi.stubGlobal("fetch", async (url: string) => {
      expect(url).toBe("https://registry.npmjs.org/%40future-agi%2Fomega/1.15.1");
      return new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
    });
    return isTakenBackByNpm(PACKAGE, "1.15.1");
  };
  it.each([
    [200, { version: "1.15.1" }, false],
    [200, { version: "1.15.1", deprecated: "" }, false],
    [200, { version: "1.15.1", deprecated: false }, false],
    [200, { version: "1.15.1", deprecated: "it loses files" }, true],
    [404, '"version not found: 1.15.1"', true],
    [404, { error: "Not found" }, undefined], // a mirror without this package
    [200, { version: "1.15.0", deprecated: "another one" }, undefined],
    [200, "<html>Sign in</html>", undefined],
    [403, {}, undefined],
    [502, {}, undefined],
  ])("%s %j: %s", async (status, body, isBack) => {
    expect(await answer(status, body)).toBe(isBack);
  });
  it("nothing without a network", async () => {
    vi.stubGlobal("fetch", async () => Promise.reject(new TypeError("fetch failed")));
    expect(await isTakenBackByNpm(PACKAGE, "1.15.1")).toBeUndefined();
  });
});
