// What a start on Windows runs: the version beside npm's own copy, and npm's own in any doubt. The starter stays on people's
// computers for years, so each case is asked twice: of the starter itself, and of src/update/use-file.ts, which writes what it reads.
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir, userInfo } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { usedCopy, useCopy } from "../src/update/use-file.ts";
import { renderOmegaLauncher } from "./launcher-env-file.mjs";

const LAUNCHER = renderOmegaLauncher({
  minNodeMajor: 22,
  minNodeMinor: 18,
  minNodeVersion: "22.18",
});
const PACKAGE = path.join("@future-agi", "omega");
const NEW = "1.15.1-abc123";
const roots = [];
const folder = (name) => {
  const root = realpathSync.native(mkdtempSync(path.join(tmpdir(), name)));
  roots.push(root);
  return root;
};
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

// The launcher is told which profile the system names, and elsewhere also that it runs on Windows. What needs the real one runs
// there too (src/update/npm-on-windows.win32.test.ts).
let asWindows = [];
let helper;
const SAYS_WINDOWS = 'Object.defineProperty(process, "platform", { value: "win32" });';
beforeAll(() => {
  helper = mkdtempSync(path.join(tmpdir(), "omega-as-windows-"));
  const file = path.join(helper, "as-windows.cjs");
  writeFileSync(
    file,
    `const os = require("node:os");
    if (process.env.PROFILE_OF_TEST) os.userInfo = () => ({ homedir: process.env.PROFILE_OF_TEST });
    ${process.platform === "win32" ? "" : SAYS_WINDOWS}`,
  );
  asWindows = ["--require", file];
});
afterAll(() => helper && rmSync(helper, { recursive: true, force: true }));

function install(own = "1.15.0") {
  const home = folder("omega Jörg starter-");
  const prefix = path.join(home, "npm");
  const copy = (dir, version, launcher = LAUNCHER) => {
    mkdirSync(dir, { recursive: true });
    const name = "@future-agi/omega";
    writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name, version }));
    writeFileSync(path.join(dir, "omega-launch.cjs"), launcher);
    const text = `console.log(JSON.stringify([${JSON.stringify(version)}, process.argv.slice(2)])); process.exitCode = 7;`;
    writeFileSync(path.join(dir, "omega.mjs"), text);
    return dir;
  };
  const npmCopy = copy(path.join(prefix, "node_modules", PACKAGE), own);
  const ready = path.join(npmCopy, ".omega-ready");
  const beside = (name, version = name.slice(0, -7), launcher = LAUNCHER) =>
    copy(path.join(ready, name, "node_modules", PACKAGE), version, launcher);
  const start = (args = [], env = {}, file = path.join(npmCopy, "omega-launch.cjs")) => {
    const {
      HTTP_PROXY: _a,
      http_proxy: _b,
      https_proxy: _c,
      HTTPS_PROXY: _d,
      ...rest
    } = process.env;
    const run = spawnSync(process.execPath, [...asWindows, file, ...args], {
      env: { ...rest, PROFILE_OF_TEST: home, OMEGA_PLAIN_START: "", ...env },
      encoding: "utf8",
      timeout: 20_000,
    });
    return [...JSON.parse(run.stdout || '["nothing"]'), run.status];
  };
  const put = (name, isBack) => useCopy(npmCopy, name, isBack, home);
  const used = () => usedCopy(npmCopy, home);
  return { home, npmCopy, ready, use: path.join(ready, "use"), beside, start, put, used };
}

describe("a start on Windows", () => {
  it("runs the version beside npm's own copy, with its arguments and its exit code", () => {
    const { beside, start, put, used } = install();
    expect(start(["chat", "--session", "s 1"])).toEqual([
      "1.15.0",
      ["chat", "--session", "s 1"],
      7,
    ]);
    beside(NEW);
    expect(start()).toEqual(["1.15.0", [], 7]); // it lies there, and nothing names it
    put(NEW);
    expect(used()).toBe(NEW);
    expect(start(["chat", "--session", "s 1"])).toEqual([
      "1.15.1",
      ["chat", "--session", "s 1"],
      7,
    ]);
    beside("1.15.10-abc123");
    put("1.15.10-abc123"); // 10 is more than 9
    expect(start()[0]).toBe("1.15.10");
    put(undefined);
    expect([used(), start()[0]]).toEqual([undefined, "1.15.0"]);
  });

  it("runs npm's own copy for a person who says so", () => {
    const { beside, start, put } = install();
    beside(NEW);
    put(NEW);
    expect(start([], { OMEGA_PLAIN_START: "1" })[0]).toBe("1.15.0");
  });

  const text = (use) => readFileSync(use, "utf8");
  it.each([
    ["the file is empty", ({ use }) => writeFileSync(use, "")],
    ["it has another form", ({ use }) => writeFileSync(use, text(use).replace("-v1", "-v2"))],
    ["something stands before it", ({ use }) => writeFileSync(use, `x\n${text(use)}`)],
    ["it goes on behind its end", ({ use }) => appendFileSync(use, "more\n")],
    [
      "it has the line ends of Windows",
      ({ use }) => writeFileSync(use, text(use).replaceAll("\n", "\r\n")),
    ],
    [
      "it names a folder further up",
      ({ use }) => writeFileSync(use, text(use).replace(NEW, "../../x")),
    ],
    [
      "it names a version with a label",
      ({ use }) => writeFileSync(use, text(use).replace("1.15.1-", "1.15.1-rc.1-")),
    ],
    [
      "the checksum is another one",
      ({ use }) =>
        writeFileSync(
          use,
          text(use).replace(/\n[0-9a-f]/u, (sign) => (sign === "\n0" ? "\n1" : "\n0")),
        ),
    ],
    ["the copy is gone", ({ ready }) => rmSync(path.join(ready, NEW), { recursive: true })],
    ["the copy is half removed", ({ copy }) => rmSync(path.join(copy, "package.json"))],
    ["its launcher is gone", ({ copy }) => rmSync(path.join(copy, "omega-launch.cjs"))],
    [
      "its launcher was changed",
      ({ copy }) => appendFileSync(path.join(copy, "omega-launch.cjs"), " "),
    ],
    [
      "it is another version than its name says",
      ({ copy, use }) => {
        renameSync(path.join(copy, "../../.."), path.join(copy, "../../../../1.15.2-abc123"));
        writeFileSync(use, text(use).replace(NEW, "1.15.2-abc123"));
      },
    ],
    [
      "it did not start twice in a row",
      ({ ready }) => writeFileSync(path.join(ready, NEW, "broken"), ""),
    ],
    [
      "npm has installed the same version since",
      ({ npmCopy }) =>
        writeFileSync(
          path.join(npmCopy, "package.json"),
          JSON.stringify({ name: "@future-agi/omega", version: "1.15.1" }),
        ),
    ],
    [
      "npm has installed a newer one since",
      ({ npmCopy }) =>
        writeFileSync(
          path.join(npmCopy, "package.json"),
          JSON.stringify({ name: "@future-agi/omega", version: "1.16.0" }),
        ),
    ],
    [
      "npm's own copy is another package",
      ({ npmCopy }) =>
        writeFileSync(
          path.join(npmCopy, "package.json"),
          JSON.stringify({ name: "omega", version: "1.15.0" }),
        ),
    ],
    [
      "npm's own copy does not say its version",
      ({ npmCopy }) => writeFileSync(path.join(npmCopy, "package.json"), "{"),
    ],
    [
      "the copy is a link to another folder",
      ({ ready, home }) => {
        const elsewhere = path.join(home, NEW);
        renameSync(path.join(ready, NEW), elsewhere);
        symlinkSync(elsewhere, path.join(ready, NEW), "junction");
      },
    ],
    [
      "all copies lie behind a link",
      ({ ready, home }) => {
        const elsewhere = path.join(home, "ready");
        renameSync(ready, elsewhere);
        symlinkSync(elsewhere, ready, "junction");
      },
    ],
  ])("runs npm's own copy when %s", (_name, change) => {
    const world = install();
    const copy = world.beside(NEW);
    world.put(NEW);
    change({ ...world, copy });
    expect(world.start()).toEqual(["1.15.0", [], 7]);
    expect(world.used()).toBeUndefined();
  });

  it("runs npm's own copy wherever the file was cut off", () => {
    const { use, beside, start, put, used } = install("1.15.2");
    beside(NEW);
    put(NEW, true);
    const whole = text(use);
    expect(start()[0]).toBe("1.15.1");
    for (let length = 0; length < whole.length; length += 1) {
      writeFileSync(use, whole.slice(0, length));
      expect(used(), `${length}`).toBeUndefined();
      if (length % 9 === 0 || length > whole.length - 7)
        expect(start()[0], `${length}`).toBe("1.15.2");
    }
  });

  it("runs an older version only when a person went back to it", () => {
    const { beside, start, put, used } = install("1.15.2");
    beside(NEW);
    put(NEW);
    expect([start()[0], used()]).toEqual(["1.15.2", undefined]);
    put(NEW, true);
    expect([start()[0], used()]).toEqual(["1.15.1", NEW]);
  });

  it("runs npm's own copy outside the profile of the person: another user could have put a version beside it", () => {
    const { npmCopy, home, beside, start, put, used } = install();
    beside(NEW);
    put(NEW);
    const other = folder("omega-other-user-");
    expect([start()[0], used()]).toEqual(["1.15.1", NEW]);
    const begins = home.slice(0, -1); // the profile "ann" is not in the one of "anna"
    mkdirSync(begins);
    roots.push(begins);
    for (const profile of [other, begins, "no/such"])
      expect(start([], { PROFILE_OF_TEST: profile })[0], profile).toBe("1.15.0");
    // The system is asked, whatever the variables say.
    const isInside = home
      .toLowerCase()
      .startsWith(`${userInfo().homedir}${path.sep}`.toLowerCase());
    const lie = isInside ? other : home;
    expect(start([], { PROFILE_OF_TEST: "", HOME: lie, USERPROFILE: lie })[0]).toBe(
      isInside ? "1.15.1" : "1.15.0",
    );
    expect(usedCopy(npmCopy, other)).toBeUndefined();
    expect(() => useCopy(npmCopy, NEW, false, other)).toThrow("is no copy that can be used");
  });

  it.each([
    ["1.15.9", "1.15.10"],
    ["1.9.30", "1.10.0"],
    ["1.99.99", "2.0.0"],
  ])("knows that %s is older than %s", (older, newer) => {
    const [up, down] = [install(older), install(newer)];
    up.beside(`${newer}-abc123`);
    up.put(`${newer}-abc123`);
    expect([up.start()[0], up.used()]).toEqual([newer, `${newer}-abc123`]);
    down.beside(`${older}-abc123`);
    down.put(`${older}-abc123`);
    expect([down.start()[0], down.used()]).toEqual([newer, undefined]);
  });

  it("goes on with npm's own copy when the other one cannot be loaded", () => {
    const { beside, start, put } = install();
    beside(NEW, "1.15.1", "goBackOnWindows this is no program (");
    put(NEW);
    expect(start()).toEqual(["1.15.0", [], 7]);
  });

  it("goes on with npm's own copy when the other one needs a newer Node", () => {
    const { beside, start, put } = install();
    const next = { minNodeMajor: 99, minNodeMinor: 0, minNodeVersion: "99.0" };
    const launcher = path.join(
      beside(NEW, "1.15.1", renderOmegaLauncher(next)),
      "omega-launch.cjs",
    );
    put(NEW);
    expect(start()).toEqual(["1.15.0", [], 7]);
    // Started by itself it says what is missing.
    const run = spawnSync(process.execPath, [launcher], { encoding: "utf8" });
    expect([run.status, run.stderr]).toEqual([
      1,
      expect.stringContaining("omega requires Node.js 99.0 or later"),
    ]);
  });

  it("names no version that could not give the start back, and 1.15.0 beside npm's own 1.15.0-rc.1", () => {
    const { beside, start, put, used } = install("1.15.0-rc.1");
    beside(NEW, "1.15.1", LAUNCHER.replaceAll("goBackOnWindows", "goBackThere"));
    expect(() => put(NEW)).toThrow("is no copy that can be used");
    beside("1.15.0-abc123");
    put("1.15.0-abc123");
    expect([start()[0], used()]).toEqual(["1.15.0", "1.15.0-abc123"]);
  });

  it("does not ask again in the version that it has started", () => {
    const { home, beside, start, put } = install();
    const first = beside(NEW);
    beside("1.15.2-abc123");
    put("1.15.2-abc123");
    expect(start([], {}, path.join(first, "omega-launch.cjs"))[0]).toBe("1.15.1");
    const third = path.join(first, ".omega-ready", "1.15.3-abc123", "node_modules", PACKAGE);
    cpSync(beside("1.15.3-abc123"), third, { recursive: true });
    useCopy(first, "1.15.3-abc123", false, home);
    put(NEW);
    expect(start()[0]).toBe("1.15.1");
  });

  it("reads the old name or the new one while an update writes it, and nothing is left behind", () => {
    const { ready, beside, put, used } = install();
    beside(NEW);
    beside("1.15.2-abc123");
    for (let time = 0; time < 200; time += 1) {
      const name = time % 2 === 0 ? NEW : "1.15.2-abc123";
      put(name);
      expect(used()).toBe(name);
    }
    expect(readdirSync(ready).sort()).toEqual([NEW, "1.15.2-abc123", "use"]);
  });

  it("writes no name that the starter could not read", () => {
    const { beside, put, used } = install();
    beside("1.15.1-rc.1-abc123", "1.15.1-rc.1");
    beside("1.15.3-abc123", "1.15.1");
    for (const name of ["1.15.1-rc.1-abc123", "1.15.3-abc123", "1.15.9-abc123", "../x", ""])
      expect(() => put(name), name).toThrow();
    expect(used()).toBeUndefined();
  });
});

it("macOS and Linux do not read the file: the link decides there", () => {
  const { home, npmCopy, beside, put } = install();
  beside(NEW);
  put(NEW);
  const asLinux = path.join(home, "as-linux.cjs");
  writeFileSync(
    asLinux,
    `Object.defineProperty(process, "platform", { value: "linux" });
    require("node:os").userInfo = () => ({ homedir: ${JSON.stringify(home)} });`,
  );
  const launcher = path.join(npmCopy, "omega-launch.cjs");
  const run = spawnSync(process.execPath, ["--require", asLinux, launcher], { encoding: "utf8" });
  expect(JSON.parse(run.stdout)[0]).toBe("1.15.0");
});
