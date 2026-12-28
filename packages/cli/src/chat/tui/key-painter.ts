/**
 * What a key does is drawn right behind the key.
 *
 * Frames have a pace of their own, about thirty a second, and rest longer after a dear one. A key that comes right after a
 * frame would wait for the next: up to 33 ms, and longer while an answer is being written. Nobody types faster than that,
 * so a frame for each key costs little.
 *
 * All keys of one read share one frame. Frames for keys never take more than half of the time: after one that took 20 ms
 * the next one waits 20 ms, or comes with the ordinary frames before that.
 */
export interface KeyPainter {
  /** A key was handed to the screen. */
  readonly keyCame: () => void;
  readonly stop: () => void;
}

/** `paint` draws what has changed since the last frame; it does nothing when the terminal shows it already. */
export function createKeyPainter(
  paint: () => void,
  now: () => number = () => performance.now(),
): KeyPainter {
  let isDue = false;
  let isStopped = false;
  let readyAt = Number.NEGATIVE_INFINITY;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const draw = (): void => {
    timer = undefined;
    if (isStopped) return;
    const began = now();
    paint();
    const ended = now();
    readyAt = ended + (ended - began);
  };
  const drawSoon = (): void => {
    if (timer !== undefined || isStopped) return;
    const wait = readyAt - now();
    if (wait <= 0) draw();
    else timer = setTimeout(draw, Math.ceil(wait));
  };
  return {
    keyCame() {
      if (isDue || isStopped) return;
      isDue = true;
      // Behind the last key of this read. The message box has drawn itself by then; React takes the rest of the screen in the next turn.
      queueMicrotask(() => {
        drawSoon();
        setImmediate(() => {
          isDue = false;
          drawSoon();
        });
      });
    },
    stop() {
      isStopped = true;
      clearTimeout(timer);
    },
  };
}
