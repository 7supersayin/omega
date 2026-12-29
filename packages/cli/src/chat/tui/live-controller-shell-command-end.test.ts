/** A `!` line that ran and failed must not look done in the status line, however quick it was. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { formatTurnSettle } from "./live-activity.js";
import { createLiveActivityTracker } from "./live-activity-tracker.js";
import {
  collector,
  createPressureController,
  runSettleCleanups,
  startPressureController,
} from "./settle-fixture.test-helper.js";

afterEach(runSettleCleanups);

type Session = Awaited<ReturnType<typeof startPressureController>>;

/** Runs one line; gives the frame that ends it, and what the status line makes of its frames. */
async function endOf({ controller, c }: Session, command: string, meanwhile?: () => void) {
  const from = c.status.length;
  controller.runShell!(command);
  meanwhile?.();
  await vi.waitFor(
    () => expect(c.status.slice(from).some((frame) => frame.busy === false)).toBe(true),
    { timeout: 15_000 },
  );
  const tracker = createLiveActivityTracker(0);
  let shown: string | undefined;
  for (const frame of c.status.slice(from)) {
    const settle = tracker.status(frame, 0);
    if (settle !== undefined) shown = formatTurnSettle(settle);
  }
  const { commandEnd, statusLabel } = c.status.slice(from).find((frame) => frame.busy === false)!;
  return { commandEnd, statusLabel, shown };
}

describe.skipIf(process.platform === "win32")("how a `!` line ended", () => {
  it("is on the frame that ends it", async () => {
    const session = await startPressureController(false);
    expect(await endOf(session, "true")).toEqual({ statusLabel: "ready" });
    expect(await endOf(session, "true; exit 7")).toEqual({
      commandEnd: "exit 7",
      statusLabel: "ready",
      shown: "✗ failed after 0s — exit 7",
    });
    // One that did not run is said as before.
    expect(await endOf(session, "touch .git/config")).toEqual({
      statusLabel: "refused",
      shown: "✗ refused: the command did not run",
    });
  }, 60_000);

  it("one that you stopped is stopped, not failed", async () => {
    const session = await startPressureController(false);
    const end = await endOf(session, "sleep 20", () => session.controller.interrupt());
    expect(end).toEqual({ statusLabel: "interrupted", shown: "■ interrupted after 0s" });
  }, 60_000);

  it.each(["/test", "/lint", "/run"])(
    "is on the frame that ends %s",
    async (name) => {
      // Full access, so that no computer asks first.
      const { controller } = await createPressureController({
        autoFold: false,
        args: ["--dangerously-allow-all-tools"],
      });
      const c = collector();
      await controller.start(c.handlers);
      const settled = async (line: string) => {
        const from = c.status.length;
        await controller.dispatchSlash!(line);
        return c.status.slice(from).find((frame) => frame.busy === false);
      };
      expect(await settled(`${name} true`)).not.toHaveProperty("commandEnd");
      expect(await settled(`${name} true; exit 3`)).toMatchObject({ commandEnd: "exit 3" });
      expect(await settled(`${name} touch .git/config`)).toMatchObject({ statusLabel: "refused" });
      expect(await settled("/help")).not.toHaveProperty("commandEnd");
    },
    60_000,
  );
});
