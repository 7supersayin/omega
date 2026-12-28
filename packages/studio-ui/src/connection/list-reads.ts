// The reads that only name or mark the rows of a list: one concern. A browser has six connections to one server, of which the
// page's streams hold two or three, and in a large store each read takes its time. So all lists of the page together have few
// of them under way. When the person leaves the list, the ones under way are broken off, which frees their connections, and
// the others never begin: what is opened from the list is read first.

/** So many of these reads are under way at once, for all lists together. */
const AT_ONCE = 2;
/** A read that takes longer is broken off: a few that hang must not hold up the names of every other row for good. */
const LIMIT_MS = 30_000;

interface Lane {
  running: number;
  readonly waiting: (() => void)[];
}
const lanes = new WeakMap<object, Lane>();

/**
 * What `read` gives, once it is its turn; undefined when `left` says that nobody waits for it any more. The signal that `read`
 * gets breaks it off, then or after a long time.
 */
export async function readInTurn<T>(
  connection: object,
  left: AbortSignal,
  read: (signal: AbortSignal) => Promise<T>,
): Promise<T | undefined> {
  if (left.aborted) return undefined;
  let lane = lanes.get(connection);
  if (lane === undefined) {
    lane = { running: 0, waiting: [] };
    lanes.set(connection, lane);
  }
  const { waiting } = lane;
  // Who ends hands its place to the next one, so the number under way stays as it is.
  if (lane.running < AT_ONCE) lane.running += 1;
  else await new Promise<void>((turn) => void waiting.push(turn));
  const mine = new AbortController();
  const breakOff = () => mine.abort();
  left.addEventListener("abort", breakOff, { once: true });
  const late = setTimeout(breakOff, LIMIT_MS);
  try {
    return left.aborted ? undefined : await read(mine.signal);
  } catch (error) {
    if (left.aborted) return undefined;
    throw error;
  } finally {
    clearTimeout(late);
    left.removeEventListener("abort", breakOff);
    const next = waiting.shift();
    if (next === undefined) lane.running -= 1;
    else next();
  }
}
