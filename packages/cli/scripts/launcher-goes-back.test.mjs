// A version that an update put beside the old one and that does not start: the launcher puts the command back by itself
// after the second time in a row. The layout is npm's (ready-copy.ts), the programs are a few lines.
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { renderOmegaLauncher } from "./launcher-env-file.mjs";

const LAUNCHER = renderOmegaLauncher({
  minNodeMajor: 22,
  minNodeMinor: 18,
  minNodeVersion: "22.18",
});
const SAYS =
  "this version did not start twice in a row, so the omega command is back at the version before it.";
const roots = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const program = (version) => `console.log(${JSON.stringify(version)}, ...process.argv.slice(2));`;

/** npm's copy is 1.0.0, 1.1.0 was put beside it, then 1.2.0, which the command names. */
function install(newest) {
  const prefix = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-goes-back-")));
  roots.push(prefix);
  const own = path.join(prefix, "lib", "node_modules", "@future-agi", "omega");
  const bin = path.join(prefix, "bin", "omega");
  const copy = (dir, text) => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "omega-launch.cjs"), LAUNCHER, { mode: 0o755 });
    writeFileSync(path.join(dir, "omega.mjs"), text);
    return path.join(dir, "omega-launch.cjs");
  };
  const beside = (name, text) =>
    copy(path.join(own, ".omega-ready", name, "lib", "node_modules", "@future-agi", "omega"), text);
  copy(own, program("1.0.0"));
  const before = beside("1.1.0-aaaaaa", program("1.1.0"));
  const launcher = beside("1.2.0-bbbbbb", newest);
  mkdirSync(path.dirname(bin));
  const target = (file) => path.relative(path.dirname(bin), file);
  symlinkSync(target(launcher), bin);
  const root = path.join(own, ".omega-ready", "1.2.0-bbbbbb");
  writeFileSync(path.join(root, "before"), target(before));
  const { HTTP_PROXY: _a, http_proxy: _b, https_proxy: _c, HTTPS_PROXY: _d, ...env } = process.env;
  const omega = (...args) => {
    const run = spawnSync(process.execPath, [bin, ...args], {
      cwd: prefix,
      env,
      encoding: "utf8",
      timeout: 20_000,
    });
    return {
      out: run.stdout.trim(),
      said: run.stderr.includes(SAYS),
      status: run.status,
      err: run.stderr,
    };
  };
  return {
    omega,
    root,
    own,
    before,
    names: () => path.resolve(path.dirname(bin), readlinkSync(bin)),
    launcher,
  };
}

// CI and the release make the bundle from the top of the repository, a person often from packages/cli.
it.each(["../../..", ".."])(
  "the release check lets this launcher go back, made from %s",
  (folder) => {
    const make = `import { pathToFileURL } from "node:url";
    const [{ default: esbuild }, launcher, check] = await Promise.all(process.argv.slice(1).map((file) => import(pathToFileURL(file))));
    const compileCache = { code: await launcher.compileCacheCode(esbuild), version: "1.2.3" };
    const text = launcher.renderOmegaLauncher({ minNodeMajor: 22, minNodeMinor: 18, minNodeVersion: "22.18", compileCache });
    const { problems, sites } = check.checkLoadSites({ "omega-launch.cjs": text, "omega.mjs": "export {};" });
    const kind = "process-replacement";
    process.stdout.write(JSON.stringify([sites.filter((site) => site.kind === kind).length, problems.filter((line) => line.includes(kind))]));`;
    const here = path.dirname(fileURLToPath(import.meta.url));
    const files = [
      createRequire(import.meta.url).resolve("esbuild"),
      path.join(here, "launcher-env-file.mjs"),
      path.join(here, "../../../scripts/release/load-sites.mjs"),
    ];
    const args = ["--input-type=module", "-e", make, ...files];
    const cwd = path.join(here, folder);
    expect(JSON.parse(execFileSync(process.execPath, args, { cwd, encoding: "utf8" }))).toEqual([
      1,
      [],
    ]);
  },
);

describe.skipIf(process.platform === "win32")("a version that does not start", () => {
  it("is left after the second time, and the command it was asked for runs on the version before", () => {
    const { omega, root, before, names, launcher } = install("syntax error here (");
    expect(omega("--version")).toMatchObject({ out: "", said: false, status: 1 });
    expect(names()).toBe(launcher); // once can be anything
    expect(omega("chat", "--session", "s 1")).toMatchObject({
      out: "1.1.0 chat --session s 1",
      said: true,
      status: 0,
    });
    expect(names()).toBe(before);
    expect(existsSync(path.join(root, "broken"))).toBe(true); // the updater does not take it again
    expect(omega("--version")).toMatchObject({ out: "1.1.0 --version", said: false, status: 0 });
  });

  it("goes back to npm's own copy when the version before is gone", () => {
    const { omega, own, before, names } = install("syntax error here (");
    rmSync(path.dirname(before), { recursive: true });
    omega();
    expect(omega()).toMatchObject({ out: "1.0.0", said: true });
    expect(names()).toBe(path.join(own, "omega-launch.cjs"));
  });

  it("ends, and does not go round in a circle, when no version starts", () => {
    const { omega, root, own, before, names } = install("syntax error here (");
    // The person had gone back once, so each of the two names the other as the one before it.
    const other = before.slice(0, before.indexOf(`${path.sep}lib${path.sep}`, own.length));
    writeFileSync(
      path.join(other, "before"),
      readlinkSync(path.join(own, "../../../../bin/omega")),
    );
    writeFileSync(path.join(path.dirname(before), "omega.mjs"), "syntax error here (");
    expect(omega().status).toBe(1);
    expect(omega().status).toBe(1); // the second time here, the first time in the version before
    expect(names()).toBe(before);
    expect(omega()).toMatchObject({ out: "1.0.0", said: true, status: 0 }); // npm's own is left
    expect([root, other].map((copy) => existsSync(path.join(copy, "broken")))).toEqual([
      true,
      true,
    ]);
    writeFileSync(path.join(own, "omega.mjs"), "syntax error here (");
    for (let time = 0; time < 3; time += 1)
      expect(omega()).toMatchObject({ out: "", said: false, status: 1 });
  });

  it("counts a chat that ends with an error of its own before its first screen", () => {
    const { omega, before, names, launcher } = install(
      'if (process.argv[2] === "chat") throw new Error("no screen"); else console.log("fine");',
    );
    // The error comes while the program loads or later: both are the same to a person.
    expect(omega("chat").status).toBe(1);
    expect(names()).toBe(launcher);
    expect(omega("chat")).toMatchObject({ out: "1.1.0 chat", said: true });
    expect(names()).toBe(before);
    const later = install('setTimeout(() => { throw new Error("no screen"); }, 20);');
    expect(later.omega("chat").said).toBe(false);
    expect(later.omega("chat").said).toBe(true);
    expect(later.names()).toBe(later.before);
  });

  it("does not count an error after the first screen, an error of another command, a wrong option or a signal", () => {
    const up = 'globalThis[Symbol.for("omega.start-is-good")]?.();';
    for (const [text, args] of [
      [`${up} setTimeout(() => { throw new Error("later"); }, 20);`, ["chat"]],
      ['setTimeout(() => { throw new Error("the agent of the person"); }, 20);', ["run"]],
      ["console.error('unknown option'); process.exit(2);", ["chat", "--no-such"]],
      ['process.kill(process.pid, "SIGINT"); setTimeout(() => {}, 1000);', ["chat"]],
    ]) {
      const { omega, names, launcher } = install(text);
      for (let time = 0; time < 3; time += 1) expect(omega(...args).said, text).toBe(false);
      expect(names(), text).toBe(launcher);
    }
  });

  it("counts a chat whose first screen stands and that cannot be loaded, unless a second try opens it", () => {
    const failed = 'globalThis[Symbol.for("omega.start-failed")]?.(new Error("no such file"));';
    const up = 'globalThis[Symbol.for("omega.start-is-good")]?.();';
    const { omega, names, before } = install(`${failed} process.exit(1);`);
    expect(omega("chat")).toMatchObject({ said: false, status: 1 });
    expect(omega("chat")).toMatchObject({ said: true, status: 1 });
    expect(names()).toBe(before);
    const again = install(`${failed} ${up} process.exit(0);`);
    for (let time = 0; time < 3; time += 1) expect(again.omega("chat").said).toBe(false);
    expect(again.names()).toBe(again.launcher);
  });

  it("counts a chat that a missing or damaged file of its own ended, whichever way it was opened", () => {
    // As src/index.ts does with an error that ends a command.
    const run = (part) =>
      `import(${part}).catch((error) => { console.error(error.message); process.exitCode = 1; globalThis[Symbol.for("omega.start-failed")]?.(error, true); });`;
    for (const damage of [undefined, "export const half = (", "\0".repeat(50)]) {
      const { omega, names, before, launcher } = install(run('"./chunks/part.mjs"'));
      const chunks = path.join(path.dirname(launcher), "chunks");
      mkdirSync(chunks);
      writeFileSync(path.join(chunks, "whole.mjs"), "export const whole = 1;\n");
      if (damage !== undefined) writeFileSync(path.join(chunks, "part.mjs"), damage);
      expect(omega("chat"), String(damage)).toMatchObject({ said: false, status: 1 });
      expect(omega("chat"), String(damage)).toMatchObject({ said: true });
      expect(names()).toBe(before);
    }
    // What a person's own file or the network does to a chat is not the fault of the version.
    for (const part of [
      '"/no/such/plugin.mjs"',
      `"data:text/javascript," + encodeURIComponent("export const half = (")`,
      `"data:text/javascript," + encodeURIComponent('JSON.parse("{")')`,
    ]) {
      const { omega, names, launcher } = install(run(part));
      mkdirSync(path.join(path.dirname(launcher), "chunks"));
      writeFileSync(path.join(path.dirname(launcher), "chunks", "whole.mjs"), "export {};\n");
      for (let time = 0; time < 3; time += 1)
        expect(omega("chat"), part).toMatchObject({ said: false, status: 1 });
      expect(names(), part).toBe(launcher);
    }
  });

  it.each(["ENOSPC", "EPIPE", "EMFILE"])(
    "does not count %s, which no other version would cure",
    (code) => {
      const error = `Object.assign(new Error("outside"), { code: "${code}" })`;
      for (const text of [
        `throw ${error};`,
        `setTimeout(() => { throw ${error}; }, 20);`,
        `globalThis[Symbol.for("omega.start-failed")]?.(${error}); process.exit(1);`,
      ]) {
        const { omega, names, launcher } = install(text);
        for (let time = 0; time < 3; time += 1)
          expect(omega("chat"), text).toMatchObject({ said: false, status: 1 });
        expect(names(), text).toBe(launcher);
      }
    },
  );

  it("starts to count again after a good start", () => {
    const { omega, names, launcher, root } = install("");
    const write = (text) => writeFileSync(path.join(path.dirname(launcher), "omega.mjs"), text);
    const good = 'globalThis[Symbol.for("omega.start-is-good")]?.();';
    for (const text of ["throw new Error('bad')", good, "throw new Error('bad')", good]) {
      write(text);
      omega("chat");
    }
    expect(names()).toBe(launcher);
    expect(existsSync(path.join(root, "failed"))).toBe(false);
  });

  it("starts to count again after a good command, for a person who opens no chat", () => {
    const { omega, names, launcher, root } = install("");
    const write = (text) => writeFileSync(path.join(path.dirname(launcher), "omega.mjs"), text);
    const good = program("1.2.0");
    for (const text of ["cut off (", good, "cut off (", "process.exitCode = 2;", "cut off ("]) {
      write(text);
      expect(omega("providers", "list").said).toBe(false);
    }
    expect(names()).toBe(launcher);
    expect(omega("providers", "list")).toMatchObject({ said: true, status: 0 }); // the second in a row
    expect(existsSync(path.join(root, "broken"))).toBe(true);
  });

  it("goes back from a chat that never comes up, whatever command is typed in between", () => {
    const fails = 'throw new Error("no screen");';
    for (const how of [fails, `setTimeout(() => { ${fails} }, 20);`]) {
      const text = `if (process.argv[2] === "chat") { ${how} } else console.log("fine");`;
      const { omega, names, before } = install(text);
      expect(omega("chat").said, how).toBe(false);
      for (const command of ["--version", "doctor", "update"])
        expect(omega(command).out).toBe("fine");
      expect(omega("chat").said, how).toBe(true);
      expect(names()).toBe(before);
    }
  });

  it("knows a chat that was started without the word, once the program has loaded", () => {
    // As src/index.ts does it: what is typed becomes the arguments of a chat before anything else runs.
    const asChat = `if (process.argv[2] !== "doctor") process.argv.splice(2, 0, "chat");`;
    for (const args of [[], ["--continue"], ["-p", "hi"], ["what is this?"]]) {
      const fails = `setTimeout(() => { throw new Error("no screen"); }, 20);`;
      const { omega, names, before } = install(
        `${asChat} if (process.argv[2] === "chat") ${fails}`,
      );
      expect(omega(...args).said).toBe(false);
      omega("doctor"); // loads, and makes a chat that does not come up no better
      expect(omega(...args)).toMatchObject({ said: true });
      expect(names()).toBe(before);
    }
  });

  it("changes nothing when the command already names another version", () => {
    const { omega, names, before, launcher, own } = install("syntax error here (");
    omega();
    const bin = path.join(own, "..", "..", "..", "..", "bin", "omega");
    rmSync(bin);
    symlinkSync(before, bin);
    const run = spawnSync(process.execPath, [launcher], { encoding: "utf8" }); // an old service file names the copy itself
    expect([run.status, run.stderr.includes(SAYS)]).toEqual([1, false]);
    expect(names()).toBe(before);
  });
});
