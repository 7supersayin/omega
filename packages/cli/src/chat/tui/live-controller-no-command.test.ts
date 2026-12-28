/** A chat in which no command was started has nothing to look for in the process table. */
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { InMemoryMemoryStore } from "@omega/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  collector,
  createLiveTuiController,
  FixtureProvider,
  removeTestWorkspace,
  useLiveControllerHooks,
} from "./live-controller.test-helper.js";

const looks = vi.hoisted(() => ({ count: 0 }));
vi.mock("../../own-programs.js", async (original) => {
  const real = await original<typeof import("../../own-programs.js")>();
  const counted = <T extends (...args: never[]) => unknown>(run: T): T =>
    ((...args: Parameters<T>) => {
      if (String(args[0]) === "ps") looks.count += 1;
      return run(...args);
    }) as T;
  return { ...real, execFile: counted(real.execFile), execFileSync: counted(real.execFileSync) };
});

useLiveControllerHooks();

describe("live TUI controller, the process table", () => {
  let workspace: string;
  beforeEach(async () => {
    looks.count = 0;
    workspace = await mkdtemp(path.join(tmpdir(), "omega-no-command-"));
  });
  afterEach(async () => {
    await removeTestWorkspace(workspace);
  });
  const started = async () => {
    const c = collector();
    const controller = createLiveTuiController({
      io: { provider: new FixtureProvider("ok"), memory: new InMemoryMemoryStore(), workspace },
      args: ["--model", "fixture"],
      workspaceRoot: workspace,
    });
    c.handlers.onApproval = (request) => {
      controller.resolveApproval(request.id, "once");
    };
    await controller.start(c.handlers);
    return controller;
  };

  it("is not read by a chat that has started no command, also when it ends", async () => {
    const controller = await started();
    expect(controller.listProcesses!().filter((row) => row.kind === "shell")).toEqual([]);
    expect((await controller.listProcessesAsync!()).filter((row) => row.kind === "shell")).toEqual(
      [],
    );
    expect(await controller.shutdown!()).toMatchObject({ ok: true });
    expect(looks.count).toBe(0);
  }, 30_000);

  it("is read once there is one, and the command ends with the chat", async () => {
    const isRead = process.platform !== "win32"; // there is no such table there
    const controller = await started();
    controller.runShell!("sleep 20");
    await vi.waitFor(
      () => {
        expect(controller.listProcesses!().some((row) => row.label.includes("sleep 20"))).toBe(
          true,
        );
        expect(looks.count > 0).toBe(isRead);
      },
      { timeout: 5_000 },
    );
    const before = looks.count;
    expect(await controller.shutdown!()).toMatchObject({ ok: true });
    expect(looks.count > before).toBe(isRead);
  }, 30_000);
});
