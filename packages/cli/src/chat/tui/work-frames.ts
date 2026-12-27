/**
 * What agents do reaches the screen together.
 *
 * One agent takes a step every few seconds, and that is shown at once. Thirty take ten and more in a second, and each step would draw
 * the whole chat anew: a letter that the person types would wait for it. So once more than a handful came within a second, the rest is
 * put together and shown a few times a second.
 */
import { agentStep } from "./keys-at-once.js";

export const WORK_FRAME_MS = 250;
/** So many within a second are shown one by one. */
const FEW = 5;

export interface WorkFrames {
  /** `show` draws it. Of two with the same `key` that wait, the later one counts, in the place of the earlier one. */
  readonly add: (key: string, show: () => void) => void;
  /** Show what waits now; called before anything that must not come ahead of it. */
  readonly flush: () => void;
  readonly dispose: () => void;
}

export function createWorkFrames(now: () => number = () => performance.now()): WorkFrames {
  const held = new Map<string, () => void>();
  let recent: number[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  const flush = (): void => {
    clearTimeout(timer);
    timer = undefined;
    const shows = [...held.values()];
    held.clear();
    for (const show of shows) show();
  };
  return {
    add(key, show) {
      agentStep();
      const at = now();
      recent = [...recent.filter((before) => at - before < 1_000), at].slice(-FEW - 1);
      if (held.size === 0 && recent.length <= FEW) {
        show();
        return;
      }
      held.set(key, show);
      timer ??= setTimeout(flush, WORK_FRAME_MS);
    },
    flush,
    dispose() {
      clearTimeout(timer);
      timer = undefined;
      held.clear();
    },
  };
}
