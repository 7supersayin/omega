/** The bounded wait and the bookkeeping of the turns; host-file-turns.test.ts plays them through the provider. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WORKSPACE_TURN_TIMEOUT_MS, WorkspaceTurns } from "./workspace-turns.js";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

const outcome = (turn: Promise<() => void>): Promise<unknown> =>
  turn.catch((error: unknown) => error);

describe("WorkspaceTurns", () => {
  it("refuses a file operation once the wait is over, and lets the command behind it run", async () => {
    const turns = new WorkspaceTurns();
    const endFirst = await turns.take({ kind: "command" });
    const file = outcome(turns.take({ kind: "files" }));
    await vi.advanceTimersByTimeAsync(WORKSPACE_TURN_TIMEOUT_MS - 1000);
    let ran = false;
    const second = turns.take({ kind: "command" }).then((end) => {
      ran = true;
      return end;
    });
    await vi.advanceTimersByTimeAsync(500);
    expect(ran).toBe(false);
    await vi.advanceTimersByTimeAsync(1000);
    expect(await file).toMatchObject({
      name: "ContainerSandboxError",
      code: "invalid_workspace",
      message: expect.stringContaining("still running"),
    });
    expect(ran).toBe(true);
    (await second)();
    endFirst();
    // Nothing is left behind: the next file operation runs at once.
    (await turns.take({ kind: "files" }))();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("refuses a command once the wait is over", async () => {
    const turns = new WorkspaceTurns();
    const end = await turns.take({ kind: "files" });
    const command = outcome(turns.take({ kind: "command" }));
    await vi.advanceTimersByTimeAsync(WORKSPACE_TURN_TIMEOUT_MS + 1);
    expect(await command).toMatchObject({ code: "invalid_workspace" });
    end();
  });

  it("ending a turn twice counts once", async () => {
    const turns = new WorkspaceTurns();
    const endFirst = await turns.take({ kind: "command" });
    const endSecond = await turns.take({ kind: "command" });
    endFirst();
    endFirst();
    let entered = false;
    const file = turns.take({ kind: "files" }).then((end) => {
      entered = true;
      return end;
    });
    await vi.advanceTimersByTimeAsync(10);
    expect(entered).toBe(false);
    endSecond();
    (await file)();
  });

  it("takes no turn without a request", async () => {
    const turns = new WorkspaceTurns();
    const end = await turns.take({ kind: "command" });
    (await turns.take(undefined))();
    end();
  });
});
