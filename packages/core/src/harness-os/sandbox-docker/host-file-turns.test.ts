/**
 * Host-side file operations and command containers take turns on one container workspace: a file operation
 * waits for the running command, and a command waits for the file operation. The runtime is a fake CLI whose
 * `run` holds until the test releases it; it never starts a container.
 */
import { existsSync } from "node:fs";
import { chmod, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createArtifactFs } from "../../harness-os-artifact-fs.js";
import type { ManagedTaskExecutionContext } from "../managed/types.js";
import { createManagedRuntimeSandbox } from "../managed/agent-loop/sandbox-adapter.js";
import type { SandboxWorkspace } from "../sandbox/types.js";
import { type ContainerSandboxProvider, createContainerSandboxProvider } from "./provider.js";

let dir = "";
let provider: ContainerSandboxProvider;
let workspace: SandboxWorkspace;

const started = (name: string): boolean => existsSync(path.join(dir, `started-${name}`));
const release = (name: string): Promise<void> => writeFile(path.join(dir, `release-${name}`), "");

async function until(condition: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/** Long enough for an operation that is not held back to finish: each one here takes a few milliseconds. */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 300));

/** Run the fake command `name`; it ends once `release(name)` was called. */
const command = (name: string, signal?: AbortSignal) =>
  provider.exec(workspace, { command: "hold", args: [name], ...(signal ? { signal } : {}) });

beforeEach(async () => {
  dir = await realpath(await mkdtemp(path.join(os.tmpdir(), "omega-file-turns-")));
  const runtime = path.join(dir, "docker");
  await writeFile(
    runtime,
    [
      "#!/bin/sh",
      'if [ "$1" = info ]; then echo "[]"; exit 0; fi',
      'if [ "$1" = ps ]; then exit 0; fi',
      'if [ "$1" != run ]; then exit 1; fi',
      "for name; do :; done",
      `: > '${dir}/started-'"$name"`,
      "tries=0",
      `while [ ! -e '${dir}/release-'"$name" ] && [ "$tries" -lt 1000 ]; do sleep 0.02; tries=$((tries + 1)); done`,
      "exit 0",
      "",
    ].join("\n"),
  );
  await chmod(runtime, 0o755);
  provider = createContainerSandboxProvider({
    baseDir: path.join(dir, "base"),
    binaryPath: runtime,
    workspaceDeletion: { mode: "portable" },
  });
  workspace = await provider.createWorkspace({ files: { "a.txt": "a" } });
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe.skipIf(process.platform === "win32")("container workspace turns", () => {
  it("a host file operation waits for the running command", async () => {
    const running = command("one");
    await until(() => started("one"), "the command starts");
    let entered = false;
    const operation = provider.withHostWorkspaceOperation(workspace, async () => {
      entered = true;
      return "done";
    });
    await settle();
    expect(entered).toBe(false);
    await release("one");
    expect((await running).exitCode).toBe(0);
    await expect(operation).resolves.toBe("done");
  });

  it("artifact collection waits for the running command", async () => {
    const running = command("one");
    await until(() => started("one"), "the command starts");
    let collected = false;
    const collection = provider
      .collectArtifacts(workspace, ["a.txt"], createArtifactFs({ root: path.join(dir, "store") }))
      .then((refs) => {
        collected = true;
        return refs;
      });
    await settle();
    expect(collected).toBe(false);
    await release("one");
    await running;
    expect(await collection).toHaveLength(1);
  });

  it("the file tools of a managed run wait, and a cancelled run stops waiting", async () => {
    const abort = new AbortController();
    const context = {
      workspace,
      sandbox: provider,
      signal: abort.signal,
    } as unknown as ManagedTaskExecutionContext;
    const tools = createManagedRuntimeSandbox(context);
    const running = command("one");
    await until(() => started("one"), "the command starts");
    let settled = false;
    const write = tools.writeFile("b.txt", "b").then(
      () => "written",
      (error: Error) => error.name,
    );
    void write.then(() => {
      settled = true;
    });
    await settle();
    expect(settled).toBe(false);
    abort.abort();
    expect(await write).toBe("AbortError");
    await release("one");
    await running;
    // The abandoned write never lands, and the workspace still takes the next operation.
    await provider.withHostWorkspaceOperation(workspace, async () => undefined);
    expect(existsSync(path.join(workspace.rootDir, "b.txt"))).toBe(false);
  });

  it("a command waits for a running and for a waiting file operation, then both have run", async () => {
    let finish!: () => void;
    const held = new Promise<void>((resolve) => {
      finish = resolve;
    });
    let inside = false;
    const operation = provider.withHostWorkspaceOperation(workspace, async () => {
      inside = true;
      await held;
    });
    await until(() => inside, "the file operation starts");
    await release("one");
    const first = command("one");
    await settle();
    expect(started("one")).toBe(false);
    finish();
    await operation;
    expect((await first).exitCode).toBe(0);

    const second = command("two");
    await until(() => started("two"), "the second command starts");
    let read = "";
    const reading = provider.withHostWorkspaceOperation(workspace, async () => {
      expect(started("three")).toBe(false);
      read = await readFile(path.join(workspace.rootDir, "a.txt"), "utf8");
    });
    await release("three");
    const third = command("three");
    await settle();
    expect(started("three")).toBe(false);
    await release("two");
    await Promise.all([second, reading, third]);
    expect(read).toBe("a");
  });

  it("commands still run side by side, and so do file operations", async () => {
    const commands = [command("one"), command("two")];
    await until(() => started("one") && started("two"), "both commands run at once");
    await Promise.all([release("one"), release("two")]);
    await Promise.all(commands);
    let inside = 0;
    const both = () =>
      provider.withHostWorkspaceOperation(workspace, async () => {
        inside += 1;
        await until(() => inside === 2, "both file operations run at once");
      });
    await Promise.all([both(), both()]);
  });

  it("a command cancelled while it waits returns as cancelled and starts no container", async () => {
    let finish!: () => void;
    const held = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const operation = provider.withHostWorkspaceOperation(workspace, () => held);
    const abort = new AbortController();
    const waiting = command("one", abort.signal);
    await settle();
    expect(started("one")).toBe(false);
    abort.abort();
    expect((await waiting).cancelled).toBe(true);
    expect(started("one")).toBe(false);
    finish();
    await operation;
  });

  it("destroying the workspace refuses a waiting file operation instead of leaving it behind", async () => {
    const running = command("one");
    await until(() => started("one"), "the command starts");
    let entered = false;
    const operation = provider
      .withHostWorkspaceOperation(workspace, async () => {
        entered = true;
      })
      .catch((error: unknown) => error);
    await settle();
    const destroyed = provider.destroyWorkspace(workspace);
    expect(await operation).toMatchObject({ code: "invalid_workspace" });
    expect(entered).toBe(false);
    await release("one");
    await running;
    await destroyed;
    expect(existsSync(workspace.rootDir)).toBe(false);
  });
});
