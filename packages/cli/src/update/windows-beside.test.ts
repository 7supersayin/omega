// Updates of an npm install on Windows while windows are open: the new version goes beside npm's own copy, which starts it
// (use-file.ts, scripts/launcher-starter.mjs). Elsewhere the same code and the same launcher are told that they run on Windows.
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import {
  closeSync,
  constants,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir, userInfo } from "node:os";
import path from "node:path";
import { runRegistryRollbackNpm, runRegistryUpdateNpm } from "@omega/studio";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { chatRelaunchArgv } from "../chat/chat-relaunch.js";
import { availableLine, createUpdateWatch } from "../chat/update-watch.js";
import { unmarkSession } from "../session-marker.js";
import { newStartCommand, newStartVersion } from "./new-start.js";
import {
  defaultRunStep,
  type PackageManagerInstall,
  type PackageManagerSeams,
  removeUnusedCopies,
  runPackageManagerUpdate,
  useKeptCopy,
} from "./package-manager-update.js";
import {
  keptCopyOf,
  lastingEntry,
  linkedCopy,
  npmCopyOf,
  npmPackageDir,
  readyCopies,
  startVersionOf,
} from "./ready-copy.js";
import { npmPrefixOf } from "./registry-rollback.js";
import { readUpdateCheckState } from "./start-notice.js";
import { detectInstallMethod } from "./update-command.js";
import { startNote, switchPlainStart } from "./use-file.js";

vi.mock("../own-programs.js", async (original) => ({
  ...(await original<typeof import("../own-programs.js")>()),
  ON_WINDOWS: true,
}));
vi.mock("@omega/studio", async (original) => ({
  ...(await original<typeof import("@omega/studio")>()),
  runRegistryRollbackNpm: vi.fn(() => ({ status: 0, stderr: "" })),
  runRegistryUpdateNpm: vi.fn(() => ({ status: 0, stderr: "" })),
}));
vi.mock("node:os", async (original) => {
  const os = await original<typeof import("node:os")>();
  return { ...os, userInfo: vi.fn(os.userInfo) };
});

const PACKAGE = "@future-agi/omega";
const START = "node_modules\\@future-agi\\omega\\omega-launch.cjs";
// A build script, outside the folder that the types of this package cover.
const script = new URL("../../scripts/launcher-env-file.mjs", import.meta.url).href;
const { renderOmegaLauncher } = (await import(script)) as {
  renderOmegaLauncher(input: Readonly<Record<string, unknown>>): string;
};
const LAUNCHER = renderOmegaLauncher({
  minNodeMajor: 22,
  minNodeMinor: 18,
  minNodeVersion: "22.18",
});
const isWindows = process.platform === "win32";
const roots: string[] = [];
const children: ChildProcess[] = [];
let asWindows = "";
beforeAll(() => {
  if (isWindows) return;
  const file = path.join(mkdtempSync(path.join(tmpdir(), "omega-as-windows-")), "as-windows.cjs");
  roots.push(path.dirname(file));
  writeFileSync(
    file,
    `Object.defineProperty(process, "platform", { value: "win32" });
    require("node:os").userInfo = () => ({ homedir: process.env.HOME });`,
  );
  asWindows = `--require=${file}`;
  Object.defineProperty(process, "platform", { value: "win32" });
});
const platform = process.platform;
afterAll(() => {
  Object.defineProperty(process, "platform", { value: platform });
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});
afterEach(async () => {
  for (const child of children.splice(0)) {
    const gone = new Promise((resolve) => child.once("exit", resolve));
    if (child.kill()) await gone;
  }
  for (const root of roots.splice(1))
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

/** What `npm i -g --prefix` writes on Windows. The program answers `--version`, opens a "chat", or stays open. */
function writeInstall(prefix: string, version: string, launcher = LAUNCHER): void {
  const dir = npmPackageDir(prefix, PACKAGE);
  mkdirSync(dir, { recursive: true });
  const bin = { omega: "./omega-launch.cjs" };
  const omegaRelease = {
    schemaVersion: 1,
    published: { cli: PACKAGE, core: `${PACKAGE}-core`, sdk: `${PACKAGE}-sdk` },
  };
  const manifest = { name: PACKAGE, version, type: "module", bin, omegaRelease };
  writeFileSync(path.join(dir, "package.json"), JSON.stringify(manifest));
  writeFileSync(path.join(dir, "omega-launch.cjs"), launcher);
  writeFileSync(
    path.join(dir, "omega.mjs"),
    `const what = process.argv[2];
    if (what === "stay") setInterval(() => console.log("open ${version}"), 50);
    else console.log(what === "chat" ? "ready" : "${version}");`,
  );
  for (const name of ["omega", "omega.cmd", "omega.ps1"])
    writeFileSync(path.join(prefix, name), `"node" "%dp0%\\${START}" %*\r\n`);
}

/** The system says that this is the person's profile folder. */
const profileIs = (home: string): void =>
  void vi.mocked(userInfo).mockReturnValue({ ...userInfo(), homedir: home } as never);

function world(version = "1.0.1", launcher = LAUNCHER) {
  // A space and a letter outside ASCII, as in a person's name.
  const home = realpathSync(mkdtempSync(path.join(tmpdir(), "omega Jörg ")));
  roots.push(home);
  profileIs(home);
  const prefix = path.join(home, "npm");
  writeInstall(prefix, version, launcher);
  const live = npmPackageDir(prefix, PACKAGE);
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    OMEGA_HOME: path.join(home, "omega home"),
    NODE_OPTIONS: asWindows,
    // Every name by which Omega knows a build server: there it does not update itself.
    CI: "", GITHUB_ACTIONS: "", BUILDKITE: "", GITLAB_CI: "", CIRCLECI: "", JENKINS_URL: "", TF_BUILD: "",
    OMEGA_PLAIN_START: "",
    OMEGA_AUTO_UPDATE: "1",
  };
  const method: PackageManagerInstall = {
    kind: "npm-registry",
    packageName: PACKAGE,
    version,
    prefix,
  };
  const update = async (
    args: readonly string[],
    latest: string,
    seams: Partial<PackageManagerSeams> = {},
  ): Promise<{ code: number; text: string; npm: number }> => {
    let [text, npm] = ["", 0];
    const code = await runPackageManagerUpdate({
      args,
      io: { env, stdout: { write: (value: string) => ((text += value), true) } },
      env,
      method,
      seams: {
        fetchLatestVersion: async () => latest,
        publishedSize: async () => undefined,
        isServed: async () => true,
        isTakenBack: async () => false,
        hasNpm: () => true,
        waitForLauncherExit: async () => true,
        waitForOthers: async () => undefined,
        otherInstallProcesses: () => [4242],
        runStep: (step) => {
          npm += 1;
          if (step.tool === "npm") writeInstall(step.prefix, latest);
          return { status: 0 };
        },
        ...seams,
      },
    });
    return { code, text, npm };
  };
  const start = (args = ["--version"], more: NodeJS.ProcessEnv = {}) => {
    const run = spawnSync(process.execPath, [path.join(live, "omega-launch.cjs"), ...args], {
      env: { ...env, ...more },
      encoding: "utf8",
    });
    return { says: run.stdout.trim(), status: run.status, error: run.stderr };
  };
  return {
    home,
    prefix,
    live,
    env,
    method,
    start,
    look: (latest: string, seams?: Partial<PackageManagerSeams>) =>
      update(["--check", "--background"], latest, seams),
    byHand: (latest: string, seams?: Partial<PackageManagerSeams>) => update([], latest, seams),
    copies: () =>
      readyCopies(prefix, PACKAGE)
        .map((copy) => copy.version)
        .sort(),
    own: () => JSON.parse(readFileSync(path.join(live, "package.json"), "utf8")).version as string,
  };
}
/** As if the versions that no start runs any more had been left an hour ago. */
function retire(prefix: string): void {
  const longAgo = new Date(Date.now() - 60 * 60 * 1000);
  for (const { root } of readyCopies(prefix, PACKAGE))
    if (existsSync(path.join(root, "retired")))
      utimesSync(path.join(root, "retired"), longAgo, longAgo);
}
/** Open `file` so that nobody else can read it, until the answer is called. Elsewhere a folder stands in its place. */
function hold(file: string): () => void {
  if (isWindows) {
    const at = openSync(file, 0x10000000 | constants.O_RDWR); // UV_FS_O_EXLOCK
    return () => closeSync(at);
  }
  const text = readFileSync(file);
  rmSync(file);
  mkdirSync(file);
  return () => {
    rmSync(file, { recursive: true });
    writeFileSync(file, text);
  };
}
const said = (child: ChildProcess): Promise<string> =>
  new Promise((resolve) => child.stdout!.once("data", (text) => resolve(String(text))));

describe("an update on Windows while windows are open", () => {
  it("goes beside npm's own copy by itself: the next start runs it, and an open window keeps its files", async () => {
    const { live, prefix, env, method, start, look, own, copies } = world();
    const window = spawn(process.execPath, [path.join(live, "omega-launch.cjs"), "stay"], {
      env,
      stdio: ["ignore", "pipe", "inherit"],
    });
    children.push(window);
    expect(await said(window)).toContain("open 1.0.1");
    const files = readdirSync(live).sort();
    expect((await look("1.4.0")).code).toBe(0);
    expect([start().says, own(), copies()]).toEqual(["1.4.0", "1.0.1", ["1.4.0"]]);
    expect(
      readdirSync(live)
        .filter((name) => name !== ".omega-ready")
        .sort(),
    ).toEqual(files);
    expect(readdirSync(path.dirname(live))).toEqual(["omega"]);
    expect(await said(window)).toContain("open 1.0.1");
    // An open chat says that it is ready, and /restart runs npm's launcher, which starts it.
    const watch = createUpdateWatch({
      cwd: prefix,
      env,
      running: "1.0.1",
      method,
      startCheck: () => undefined,
    });
    expect(watch.poll()?.(undefined)).toBe(
      "Omega 1.4.0 is ready. It starts next time, or now with /restart.",
    );
    expect(newStartVersion(method)).toBe("1.4.0");
    expect(newStartCommand(method)).toBe(path.join(live, "omega-launch.cjs"));
    const { args } = chatRelaunchArgv(
      { args: ["--session", "s"], cwd: prefix, launcher: newStartCommand(method)! },
      { execPath: "node", argv: ["node", path.join(live, "omega.mjs")], execArgv: [] },
    );
    expect(args).toEqual([path.join(live, "omega-launch.cjs"), "chat", "--session", "s"]);
  });

  it("knows the install from a window that runs the new version", async () => {
    const { live, prefix, look } = world();
    // Also before the first update beside it: a service would else stay at the version npm installed.
    expect(lastingEntry(path.join(live, "omega.mjs"))).toBe(path.join(live, "omega-launch.cjs"));
    await look("1.4.0");
    const running = linkedCopy(prefix, PACKAGE)!;
    expect(running).toContain(".omega-ready");
    expect(npmCopyOf(running, PACKAGE)).toBe(live);
    expect(npmPrefixOf(running, PACKAGE)).toBe(prefix);
    expect(detectInstallMethod(path.join(running, "omega.mjs"))).toMatchObject({
      kind: "npm-registry",
      prefix,
      version: "1.4.0",
    });
    // A service that this window writes runs the newest version later on, not a copy that goes away.
    expect(lastingEntry(path.join(running, "omega.mjs"))).toBe(path.join(live, "omega-launch.cjs"));
    expect(lastingEntry(path.join(live, "omega.mjs"))).toBe(path.join(live, "omega-launch.cjs"));
    expect(startNote({}, path.join(running, "omega.mjs"))).toBe(
      "omega 1.4.0, beside npm's own copy (omega 1.0.1); omega update --plain on goes back to npm's",
    );
    writeFileSync(path.join(running, "omega-launch.cjs"), "changed");
    expect(startNote({}, path.join(live, "omega.mjs"))).toContain(
      "The version beside it is not used, because",
    );
  });

  it("keeps the version before and one that a window uses, and removes older ones", async () => {
    const { live, prefix, env, start, look, copies } = world();
    await look("1.4.0");
    const window = spawn(process.execPath, [path.join(live, "omega-launch.cjs"), "stay"], {
      env,
      stdio: ["ignore", "pipe", "inherit"],
    });
    children.push(window);
    expect(await said(window)).toContain("open 1.4.0");
    for (const next of ["1.5.0", "1.6.0"]) await look(next);
    expect([start().says, copies()]).toEqual(["1.6.0", ["1.4.0", "1.5.0", "1.6.0"]]);
    retire(prefix);
    removeUnusedCopies(prefix, PACKAGE);
    expect(copies()).toEqual(["1.4.0", "1.5.0", "1.6.0"]); // the window still runs 1.4.0
    const gone = new Promise((resolve) => window.once("exit", resolve));
    window.kill();
    await gone;
    writeFileSync(path.join(live, ".omega-ready", "use.77777"), "half"); // from an update that was killed
    removeUnusedCopies(prefix, PACKAGE);
    expect(copies()).toEqual(["1.5.0", "1.6.0"]);
    expect(existsSync(path.join(live, ".omega-ready", "use.77777"))).toBe(false);
    expect(start().says).toBe("1.6.0");
  });

  it.each([["use"], ["before"], ["owner"], ["omega-launch.cjs"]])(
    "removes nothing while another program holds the file %s",
    async (name) => {
      const { live, prefix, start, look, copies } = world();
      for (const next of ["1.4.0", "1.5.0"]) await look(next);
      const running = linkedCopy(prefix, PACKAGE)!;
      const [{ root } = { root: "" }] = readyCopies(prefix, PACKAGE).filter(
        ({ version }) => version === "1.5.0",
      );
      const file = path.join(
        { use: path.join(live, ".omega-ready"), before: root, owner: root }[name] ?? running,
        name,
      );
      const release = hold(file);
      removeUnusedCopies(prefix, PACKAGE);
      retire(prefix);
      removeUnusedCopies(prefix, PACKAGE);
      // Nothing is loaded either while it is not known which version is in use.
      if (name === "use") expect((await look("1.6.0")).npm).toBe(0);
      release();
      expect([copies(), existsSync(path.join(root, "retired"))]).toEqual([
        ["1.4.0", "1.5.0"],
        false,
      ]);
      expect(start().says).toBe("1.5.0");
    },
  );

  it("a process that only waits after /restart keeps no version", async () => {
    const { prefix, look } = world();
    await look("1.4.0");
    const running = linkedCopy(prefix, PACKAGE)!;
    const marker = path.join(running, ".omega-sessions", String(process.pid));
    mkdirSync(path.dirname(marker), { recursive: true });
    writeFileSync(marker, "");
    unmarkSession(path.join(running, "omega.mjs"));
    expect(existsSync(marker)).toBe(false);
  });

  it("opens no console window for npm when it updates by itself", () => {
    const latest = { tool: "npm", prefix: "C:\\npm", packageName: PACKAGE } as const;
    defaultRunStep({ ...latest, version: "1.4.0" }, { fd: 3 }, {}, 1000);
    defaultRunStep(latest, "inherit", {}, undefined);
    const options = [runRegistryRollbackNpm, runRegistryUpdateNpm].map((run) =>
      vi.mocked(run).mock.lastCall?.at(-1),
    );
    expect(options).toMatchObject([{ windowsHide: true }, { windowsHide: false }]);
  });

  it("a version that npm took back before anybody started it is not started, and one that was started stays", async () => {
    const { live, prefix, start, look, copies } = world();
    const isTakenBack = async (): Promise<boolean> => true;
    await look("1.4.0");
    await look("1.0.1", { isTakenBack });
    expect([start().says, copies()]).toEqual(["1.0.1", ["1.4.0"]]);
    await look("1.5.0");
    expect(start().says).toBe("1.5.0");
    await look("1.0.1", { isTakenBack });
    expect([start().says, linkedCopy(prefix, PACKAGE)?.startsWith(live)]).toEqual(["1.5.0", true]);
  });

  it("by hand: beside the open windows, and in npm's own place when none is open", async () => {
    const { live, start, byHand, own } = world();
    const beside = await byHand("1.4.0");
    expect(beside.text).toContain("updated omega 1.0.1 → 1.4.0");
    expect(beside.text).toContain("Type /restart in each one to move it.");
    expect([start().says, own()]).toEqual(["1.4.0", "1.0.1"]);
    const alone = await byHand("1.5.0", { otherInstallProcesses: () => [] });
    expect(alone.text).toContain("updated omega 1.4.0 → 1.5.0");
    expect(alone.text).not.toContain("/restart");
    expect([start().says, own(), existsSync(path.join(live, ".omega-ready"))]).toEqual([
      "1.5.0",
      "1.5.0",
      false,
    ]);
  });
});

describe("the way back on Windows", () => {
  const breakIt = (prefix: string): void =>
    writeFileSync(path.join(linkedCopy(prefix, PACKAGE)!, "omega.mjs"), "throw new Error('no');");

  it("a version that does not start twice in a row gives the start back to the one before it, then to npm's own", async () => {
    const { env, prefix, start, look, copies } = world();
    await look("1.4.0");
    await look("1.5.0");
    breakIt(prefix);
    expect(start()).toMatchObject({ says: "", status: 1 });
    // The second start says so and goes on in that version at once, with the same arguments and exit code.
    const second = start();
    expect(second).toMatchObject({ says: "1.4.0", status: 0 });
    expect(second.error).toContain("the omega command is back at the version before it");
    expect(second.error).not.toContain("execve");
    expect(start()).toMatchObject({ says: "1.4.0", status: 0 });
    breakIt(prefix);
    expect([start(), start(), start()].map(({ says }) => says)).toEqual(["", "1.0.1", "1.0.1"]);
    // It is not loaded a second time; a newer one is.
    expect((await look("1.5.0")).npm).toBe(0);
    removeUnusedCopies(prefix, PACKAGE);
    retire(prefix);
    expect(startNote(env, path.join(npmPackageDir(prefix, PACKAGE), "omega.mjs"))).toBeUndefined();
    await look("1.6.0");
    expect([start().says, copies().includes("1.6.0")]).toEqual(["1.6.0", true]);
  });

  it.each([
    ["empty", ""],
    ["all zeros", "\\0".repeat(200)],
    ["cut in half", "const what = process."],
  ])("a version whose program file is %s after a power cut is left too", async (_name, text) => {
    const { prefix, start, look } = world();
    await look("1.4.0");
    writeFileSync(path.join(linkedCopy(prefix, PACKAGE)!, "omega.mjs"), text);
    expect([start(), start(), start()].map(({ says, status }) => `${says} ${status}`)).toEqual([
      " 1",
      "1.0.1 0",
      "1.0.1 0",
    ]);
  });

  it("a version whose file another program holds for a moment is not left", async () => {
    const { prefix, start, look } = world();
    await look("1.4.0");
    const program = path.join(linkedCopy(prefix, PACKAGE)!, "omega.mjs");
    const whole = readFileSync(program);
    writeFileSync(program, 'throw Object.assign(new Error("held"), { code: "EBUSY" });');
    for (const args of [["--version"], ["--version"], ["chat"]])
      expect(start(args)).toMatchObject({
        says: "",
        status: 1,
        error: expect.stringContaining(
          "set OMEGA_PLAIN_START=1 to start the version that npm installed",
        ),
      });
    writeFileSync(program, whole);
    expect(start().says).toBe("1.4.0");
  });

  it("a version from before is never put beside: it could not give the start back", async () => {
    const { start, byHand, own } = world("1.4.0");
    const { text } = await byHand("1.5.0", {
      runStep: (step) => {
        if (step.tool === "npm")
          writeInstall(step.prefix, "1.5.0", LAUNCHER.replaceAll("goBackOnWindows", "goBackThere"));
        return { status: 0 };
      },
    });
    expect(text).not.toContain("/restart");
    expect([start().says, own()]).toEqual(["1.5.0", "1.5.0"]);
  });

  it("a person goes back without a download, also to a version older than npm's own", async () => {
    const { prefix, env, start, look } = world();
    await look("1.4.0");
    const back = (version: string, isBack: boolean): string | undefined =>
      useKeptCopy(keptCopyOf(prefix, PACKAGE, version)!, prefix, PACKAGE, env, isBack);
    expect([back("1.0.1", true), start().says]).toEqual([undefined, "1.0.1"]);
    expect([back("1.4.0", true), start().says]).toEqual([undefined, "1.4.0"]);
    back("1.0.1", true);
    const file = path.join(npmPackageDir(prefix, PACKAGE), "package.json");
    writeFileSync(file, readFileSync(file, "utf8").replace("1.0.1", "1.5.0"));
    writeFileSync(path.join(path.dirname(file), "omega.mjs"), 'console.log("1.5.0")');
    // Nothing but a person's word starts an older one.
    expect(back("1.4.0", false)).toContain("did not start from its place (it reported 1.5.0)");
    expect(start().says).toBe("1.5.0");
    expect([back("1.4.0", true), start().says]).toEqual([undefined, "1.4.0"]);
  });

  it("omega update --plain on starts npm's own copy from then on, and updates take its place again", async () => {
    const { live, env, start, look, byHand, own } = world();
    await look("1.4.0");
    const [text, code] = switchPlainStart(["--plain", "on"], env, live);
    expect([code, text]).toEqual([
      0,
      expect.stringContaining("the copy that npm installed (omega 1.0.1)"),
    ]);
    expect(start().says).toBe("1.0.1");
    expect(startNote(env, path.join(live, "omega.mjs"))).toBe(
      "npm's own copy (omega 1.0.1). An update cannot go beside it, because omega update --plain on was run (--plain off ends that): close your Omega windows before you run omega update",
    );
    expect((await look("1.5.0")).npm).toBe(0);
    const { text: line } = await byHand("1.5.0");
    expect(line).not.toContain("/restart");
    expect([start().says, own()]).toEqual(["1.5.0", "1.5.0"]);
    expect(switchPlainStart(["--plain", "off"], env, live)[1]).toBe(0);
    await look("1.6.0");
    expect([start().says, own()]).toEqual(["1.6.0", "1.5.0"]);
    expect(switchPlainStart(["--plain"], env, live)).toEqual([
      expect.stringContaining("say on or off"),
      2,
    ]);
    expect(switchPlainStart(["--plain", "on"], env, undefined)).toEqual([
      expect.stringContaining("Nothing was changed"),
      1,
    ]);
  });

  it("with OMEGA_PLAIN_START=1 a start runs npm's own copy, and nothing is put beside it", async () => {
    const { env, method, start, look } = world();
    await look("1.4.0");
    expect(start(["--version"], { OMEGA_PLAIN_START: "1" }).says).toBe("1.0.1");
    env["OMEGA_PLAIN_START"] = "1";
    expect((await look("1.5.0")).npm).toBe(0);
    vi.stubEnv("OMEGA_PLAIN_START", "1");
    expect(newStartVersion(method)).toBe("1.0.1"); // so this window does not offer /restart for 1.4.0
    vi.unstubAllEnvs();
  });
});

describe("where Windows could not start a version beside npm's own copy", () => {
  it.each([
    ["npm's folder is outside the person's profile", LAUNCHER, true],
    ["npm installed a version from before", LAUNCHER.replaceAll("starter v1", "starter v0"), false],
  ])(
    "nothing happens by itself, and by hand it takes npm's place: %s",
    async (_name, launcher, isElsewhere) => {
      const { prefix, env, method, start, look, byHand, own, copies } = world("1.0.1", launcher);
      if (isElsewhere) profileIs(path.join(prefix, "elsewhere"));
      expect((await look("1.4.0")).npm).toBe(0);
      expect(readUpdateCheckState(env)).toMatchObject({
        latestVersion: "1.4.0",
        updateAvailable: true,
      });
      expect(startNote(env, path.join(npmPackageDir(prefix, PACKAGE), "omega.mjs"))).toContain(
        `An update cannot go beside it, because ${isElsewhere ? "npm's folder is not in your own user profile" : "npm installed a version that cannot start another one yet"}: close`,
      );
      const line = availableLine(method, "1.4.0", "win32", () => true, false, env)?.(undefined);
      expect(line).toBe(
        "Omega 1.4.0 is available. To use it: close your Omega windows, run omega update, then start omega again",
      );
      const { text } = await byHand("1.4.0");
      expect(text).toContain(
        "another omega process runs from this install. Restart it afterwards.",
      );
      expect([start().says, own(), copies()]).toEqual(["1.4.0", "1.4.0", []]);
      expect(startVersionOf(prefix, PACKAGE)).toBe("1.4.0");
    },
  );
});
