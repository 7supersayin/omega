// What a server does with the wishes other servers wrote about the runs it executes (runs/run-wishes.ts): one concern.

import { studioRunControlActor } from "@omega/studio-protocol";
import type { StudioServerState } from "../routes/route.js";
import { cancelAffected, keepRunControl, runScopeRecord, storedRunControl } from "./run-control.js";
import { lightRun } from "./run-row.js";
import { runWishesOf, type StudioRunWish } from "./run-wishes.js";

/** How often a server that executes something looks for wishes about its runs. */
const LOOK_MS = 1_000;

/**
 * Carries out the wishes about the runs this server executes: `stop` ends one, naming who wished it. It looks only while a run
 * executes here. Returns what ends the looking; it resolves once a look that is under way has settled.
 */
export function carryOutRunWishes(
  state: StudioServerState,
  stop: (runId: string, by: string) => Promise<unknown>,
): () => Promise<void> {
  const { registry } = state.reads,
    { index } = state.devStore.runStore,
    wishes = runWishesOf(index);
  if (wishes === undefined) return () => Promise.resolve();
  let closed = false,
    timer: ReturnType<typeof setTimeout> | undefined,
    looking: Promise<void> | undefined;
  const carryOut = async (wish: StudioRunWish): Promise<void> => {
    try {
      await stop(wish.runId, wish.by);
      // The run's last control is in this server's own file, which on a run store URL the asking server does not write.
      const prior = storedRunControl(state.devStore.sqlite, wish.runId)?.control.action;
      if (prior !== "cancel" && prior !== "stop") {
        keepRunControl(
          state,
          wish.runId,
          runScopeRecord(
            wish.runId,
            "cancel",
            studioRunControlActor(wish.by),
            wish.reason,
            wish.at,
            { status: "applied", affected: [cancelAffected(wish.runId, "running")] },
          ),
        );
      }
    } finally {
      await wishes.remove(wish.id);
    }
  };
  const look = async (): Promise<void> => {
    for (const wish of await wishes.toStop()) {
      if (closed) return;
      if (!registry.active.has(wish.runId)) continue;
      // The row, not this server's memory, says whose the attempt is: an attempt that was taken over is not this server's to stop.
      const owner = (await lightRun(index, wish.runId))?.owner;
      if (
        owner?.attempt !== wish.attempt ||
        ![...state.executions.values()].some(({ server }) => server === owner.server)
      )
        continue;
      // Not waited for: a step that ignores its abort must not hold back the next wish. Its asker tells how it ended.
      if (await wishes.take(wish.id, new Date().toISOString()))
        void carryOut(wish).catch(() => undefined);
    }
  };
  const arm = (): void => {
    if (closed || timer !== undefined || looking !== undefined || registry.active.size === 0)
      return;
    timer = setTimeout(() => {
      timer = undefined;
      looking = look()
        .catch(() => undefined)
        .finally(() => {
          looking = undefined;
          arm();
        }); // A busy store is asked again a second later.
    }, LOOK_MS);
    timer.unref();
  };
  const unsubscribe = registry.onTouch(arm);
  return () => {
    closed = true;
    unsubscribe();
    if (timer !== undefined) clearTimeout(timer);
    return looking ?? Promise.resolve();
  };
}
