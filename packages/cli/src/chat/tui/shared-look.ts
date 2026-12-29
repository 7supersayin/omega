/**
 * One look for all who ask at about the same time.
 *
 * Every command of an agent asks several times what runs on this computer, and with many agents these looks take a good part of the
 * program's time. A look that is shared always BEGINS after everybody who gets it has asked, so nobody hears of a time before
 * their question. Between two looks there is a pause.
 *
 * Not for a question whose answer ends a process: that one looks itself, right before it acts.
 */
export function createSharedLook<T>(
  look: () => Promise<T>,
  apartMs: number,
  now: () => number = () => performance.now(),
): () => Promise<T> {
  let next: Promise<T> | undefined;
  let running: Promise<unknown> = Promise.resolve();
  let endedAt = Number.NEGATIVE_INFINITY;
  const begin = async (): Promise<T> => {
    await running;
    const pause = endedAt + apartMs - now();
    if (pause > 0) await new Promise<void>((resolve) => void setTimeout(resolve, pause).unref?.());
    next = undefined; // who asks from here on gets the look after this one
    const mine = look();
    running = mine.then(
      () => void (endedAt = now()),
      () => void (endedAt = now()),
    );
    return mine;
  };
  return () => (next ??= begin());
}
