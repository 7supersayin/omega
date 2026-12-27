import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { LocalSandbox } from "@omega/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ReadRootSandbox } from "./read-root-sandbox.js";
import { commandsAreApart, filesToOpen, outsideWriteRefusal } from "./refused-anyway.js";
import { chatShellConfined, chatShellUnconfined, heldShell } from "./shell-confinement-posture.js";

vi.unmock("./shell-confinement-posture.js"); // vitest.setup.ts pins a host that holds the shell
let root: string;
beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-held-shell-")));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const sandboxThat = (describeConfinement?: () => unknown): LocalSandbox =>
  ({ ...(describeConfinement === undefined ? {} : { describeConfinement }) }) as LocalSandbox;

it("says what the report of the chat's sandbox says", () => {
  const sandbox = new ReadRootSandbox({ primaryRoot: root, getExtraReadDirs: () => [tmpdir()] });
  const { writeConfinement, writableRoots, mountNamespace } = sandbox.describeConfinement().shell;
  expect(heldShell(sandbox)).toEqual({
    writeConfinement,
    writableRoots,
    ...(mountNamespace === undefined
      ? {}
      : { mountNamespace: { enforced: mountNamespace.enforced } }),
  });
});

it("opens the same files for a line through the watch that the chat puts around its sandbox", async () => {
  const folder = path.join(root, "shop");
  mkdirSync(folder);
  const inner = new ReadRootSandbox({ primaryRoot: folder });
  /** As `wrapGovernedSandbox` in tui/live-controller.ts; `whole` is asked for everything, as before the short answer. */
  const watched = (whole: boolean): ReadRootSandbox =>
    new Proxy(inner, {
      get: (target, name) => {
        if (whole && name === "describeConfinement") return () => target.describeConfinement();
        const value: unknown = Reflect.get(target, name, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  const compare = (): void => {
    expect(heldShell(watched(false))).toEqual(heldShell(inner));
    expect(chatShellConfined(watched(false))).toBe(chatShellConfined(watched(true)));
    expect(chatShellUnconfined(watched(false))).toBe(chatShellUnconfined(watched(true)));
    expect(commandsAreApart(watched(false))).toBe(commandsAreApart(watched(true)));
    for (const line of [
      "echo x > ../out.txt",
      "echo x > in.txt",
      "ls",
      "touch ../a ../b",
      "rm ../a",
    ]) {
      expect(filesToOpen(line, undefined, watched(false)), line).toEqual(
        filesToOpen(line, undefined, watched(true)),
      );
      expect(outsideWriteRefusal(line, undefined, watched(false)), line).toEqual(
        outsideWriteRefusal(line, undefined, watched(true)),
      );
    }
  };
  compare();
  if (inner.describeConfinement().shell.writeConfinement === "enforced")
    expect(filesToOpen("echo x > ../out.txt", undefined, watched(false))).toEqual([
      { file: path.join(root, "out.txt") },
    ]);
  await inner.run({ command: process.execPath, args: ["-e", "0"] });
  compare();
  await inner.dispose();
});

it("asks any other sandbox for its report, each time anew", () => {
  let enforced = true;
  const sandbox = sandboxThat(() => ({
    shell: { writeConfinement: "enforced", writableRoots: [root], mountNamespace: { enforced } },
  }));
  expect([chatShellConfined(sandbox), chatShellUnconfined(sandbox)]).toEqual([true, false]);
  enforced = false;
  expect([chatShellConfined(sandbox), chatShellUnconfined(sandbox)]).toEqual([false, true]);
  const changed = new LocalSandbox({ mode: "local", root, confineShell: "auto" });
  changed.describeConfinement = sandbox.describeConfinement;
  expect([chatShellConfined(changed), chatShellUnconfined(changed)]).toEqual([false, true]);
});

it("takes a sandbox whose report cannot be read as one that holds nothing", () => {
  const reports = [
    () => {
      throw new Error("cannot be read");
    },
    () => undefined,
    () => ({ root }),
    () => ({ shell: null }),
  ];
  for (const report of reports) {
    const broken = sandboxThat(report);
    expect(() => heldShell(broken)).toThrow();
    expect([chatShellConfined(broken), chatShellUnconfined(broken)]).toEqual([false, true]);
  }
  const silent = sandboxThat();
  expect(heldShell(silent)).toBeUndefined();
  expect([chatShellConfined(silent), chatShellUnconfined(silent)]).toEqual([false, false]);
});
