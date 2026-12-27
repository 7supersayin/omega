import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LocalSandbox, type LocalSandboxPolicy } from "./index.js";
import {
  planLinuxMountConfinement,
  setLinuxMountProbeForTests,
} from "./sandbox-linux-mount-confinement.js";

vi.mock("./sandbox-linux-mount-confinement.js", async (original) => {
  const own = await original<typeof import("./sandbox-linux-mount-confinement.js")>();
  return { ...own, planLinuxMountConfinement: vi.fn(own.planLinuxMountConfinement) };
});

const plans = vi.mocked(planLinuxMountConfinement);
let root: string;
beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-held-shell-")));
  mkdirSync(path.join(root, "secrets"));
  writeFileSync(path.join(root, "secrets", "key.txt"), "made up\n");
  plans.mockClear();
});
afterEach(() => {
  setLinuxMountProbeForTests(undefined);
  rmSync(root, { recursive: true, force: true });
});

interface Held {
  readonly writeConfinement: string;
  readonly writableRoots: readonly string[];
  readonly mountNamespace?: { readonly enforced: boolean };
}
const ONLY_WHAT_HOLDS = Symbol.for("omega.sandbox.only-what-holds");
type Asked = (only: symbol) => { readonly shell: Held };
const heldBy = (sandbox: LocalSandbox): Held =>
  (sandbox.describeConfinement as unknown as Asked).call(sandbox, ONLY_WHAT_HOLDS).shell;
/** The same facts, read from the whole report. */
const reported = (sandbox: LocalSandbox): Held => {
  const { writeConfinement, writableRoots, mountNamespace } = sandbox.describeConfinement().shell;
  return {
    writeConfinement,
    writableRoots,
    ...(mountNamespace === undefined
      ? {}
      : { mountNamespace: { enforced: mountNamespace.enforced } }),
  };
};

const modes = [undefined, "off", "auto", "required", "of"] as const;
const protections = [{}, { forbiddenPaths: ["secrets"] }, { readOnlyPaths: ["secrets"] }];
const cases = modes.flatMap((confineShell) =>
  protections.flatMap((antiLeak) =>
    [true, false].map((canMount) => ({ confineShell, antiLeak, canMount })),
  ),
);

it.each(cases)("says the same as the whole report: %j", ({ confineShell, antiLeak, canMount }) => {
  if (!canMount) setLinuxMountProbeForTests({ ok: false, reason: "not here" });
  const policy = {
    mode: "local",
    root,
    antiLeak,
    ...(confineShell === undefined ? {} : { confineShell }),
  } as LocalSandboxPolicy;
  let sandbox: LocalSandbox;
  try {
    sandbox = new LocalSandbox(policy);
  } catch {
    return; // "required" where nothing can hold a command
  }
  const said = heldBy(sandbox);
  expect(plans).not.toHaveBeenCalled();
  expect(said).toEqual(reported(sandbox));
});

it("says the same after a command has got a folder of its own for temporary files", async () => {
  const sandbox = new LocalSandbox({ mode: "local", root, confineShell: "auto" });
  await sandbox.run({ command: process.execPath, args: ["-e", "0"] });
  expect(heldBy(sandbox)).toEqual(reported(sandbox));
  await sandbox.dispose();
  expect(heldBy(sandbox)).toEqual(reported(sandbox));
});

it.runIf(process.platform === "linux")(
  "looks the paths up for a command when it starts, and not for the questions before it",
  async () => {
    const sandbox = new LocalSandbox({
      mode: "local",
      root,
      confineShell: "auto",
      antiLeak: { forbiddenPaths: ["secrets"] },
    });
    for (let asked = 0; asked < 5; asked += 1) heldBy(sandbox);
    expect(plans).toHaveBeenCalledTimes(0);
    await sandbox.run({ command: process.execPath, args: ["-e", "0"] });
    expect(plans).toHaveBeenCalledTimes(1);
    await sandbox.run({ command: process.execPath, args: ["-e", "0"] });
    expect(plans).toHaveBeenCalledTimes(2);
    await sandbox.dispose();
  },
);

it.runIf(process.platform === "linux")(
  "starts no command whose paths cannot be looked up",
  async () => {
    const sandbox = new LocalSandbox({ mode: "local", root, confineShell: "auto" });
    plans.mockImplementationOnce(() => {
      throw new Error("the disk does not answer");
    });
    const file = path.join(root, "written.txt");
    const args = ["-e", `require("node:fs").writeFileSync(${JSON.stringify(file)}, "x")`];
    await expect(sandbox.run({ command: process.execPath, args })).rejects.toThrow(
      "the disk does not answer",
    );
    expect(existsSync(file)).toBe(false);
    await sandbox.run({ command: process.execPath, args });
    expect(existsSync(file)).toBe(true);
    await sandbox.dispose();
  },
);

it("follows the latest command where the rules are made again for each one", async () => {
  let made = 0;
  /** As where a credential store holds the workspace: what an earlier command made counts for the next one. */
  class Anew extends LocalSandbox {
    protected override planShellConfinement(
      input: Parameters<LocalSandbox["planShellConfinement"]>[0],
    ): ReturnType<LocalSandbox["planShellConfinement"]> {
      const plan = super.planShellConfinement(input);
      const more = path.join(root, `made-${(made += 1)}`);
      mkdirSync(more, { recursive: true });
      return { ...plan, replanEachCommand: true, writableRoots: [...plan.writableRoots, more] };
    }
  }
  const sandbox = new Anew({
    mode: "local",
    root,
    confineShell: "auto",
    tempDirectory: "shared",
  });
  if (heldBy(sandbox).writeConfinement !== "enforced") return;
  expect(heldBy(sandbox).writableRoots.at(-1)).toBe(path.join(root, "made-1"));
  await sandbox.run({ command: process.execPath, args: ["-e", "0"] });
  expect(made).toBeGreaterThan(1);
  expect(heldBy(sandbox).writableRoots.at(-1)).toBe(path.join(root, `made-${made}`));
  expect(heldBy(sandbox)).toEqual(reported(sandbox));
});

it("says all without the word, and only this with it", () => {
  const sandbox = new LocalSandbox({ mode: "local", root, confineShell: "auto" });
  expect(sandbox.describeConfinement()).toMatchObject({ root, summary: expect.any(String) });
  expect((sandbox.describeConfinement as unknown as Asked).call(sandbox, ONLY_WHAT_HOLDS)).toEqual({
    shell: heldBy(sandbox),
  });
  expect((sandbox.describeConfinement as unknown as Asked).call(sandbox, Symbol("other"))).toEqual(
    sandbox.describeConfinement(),
  );
});

it("leaves the word to the sandbox that is asked, whatever stands around it", () => {
  const inner = new LocalSandbox({ mode: "local", root, confineShell: "auto" });
  const report = inner.describeConfinement();
  plans.mockClear();
  // As the chat puts its watch around a sandbox: each function is bound to the one inside.
  const bound = new Proxy(inner, {
    get: (target, name) => {
      const value: unknown = Reflect.get(target, name, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  expect(heldBy(bound)).toEqual(heldBy(inner));
  class Plain extends LocalSandbox {}
  const plain = new Plain({ mode: "local", root, confineShell: "auto" });
  expect(heldBy(plain)).toEqual(heldBy(inner));
  expect(plans).not.toHaveBeenCalled();

  // One with a description of its own says that.
  const own = { ...report, shell: { ...report.shell, writableRoots: ["/its/own"] } };
  const changed = new LocalSandbox({ mode: "local", root, confineShell: "auto" });
  changed.describeConfinement = () => own;
  const around = Object.create(inner, { describeConfinement: { value: () => own } });
  const before = new Proxy(inner, {
    get: (target, name) =>
      name === "describeConfinement" ? () => own : Reflect.get(target, name, target),
  });
  class Another extends LocalSandbox {
    override describeConfinement(): typeof report {
      return { ...super.describeConfinement(), shell: own.shell };
    }
  }
  const another = new Another({ mode: "local", root, confineShell: "auto" });
  for (const one of [changed, around as LocalSandbox, before, another])
    expect(heldBy(one).writableRoots).toEqual(["/its/own"]);
});
