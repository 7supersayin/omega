// One stream of a run for everything on the page that follows it: one concern. A browser keeps at most six HTTP/1.1 connections to
// one server and an open stream holds one. The run, its open step, the map's inner graphs and the agents it started each followed
// the same events on a stream of their own: with the page's own streams that was six, and Stop waited for a connection for ever.
//
// Each follower sees the stream as its own: every event after its `lastEventId`, once and in order (an event's id is its number in
// the run's log), and the mark that the stored part is over. The stream is read from the run's start, and what has come is kept for
// a follower that joins late. It is never closed while somebody follows: a run started with `onDisconnect: "cancel"` ends with its
// last reader, so there must be no moment without one.

import type {
  StudioClient,
  StudioEventStream,
  StudioSseFrame,
  StudioStreamHandlers,
} from "@omega/studio-protocol/client";

/** How many characters of events are kept. Past it nothing is, and a follower that needs earlier events opens a stream of its own. */
export const KEPT_MAX = 32_000_000;

interface Follower {
  give(frame: StudioSseFrame): void;
  end(error?: unknown): void;
  readonly reconnect: StudioStreamHandlers["onReconnect"];
}
interface Shared {
  readonly followers: Set<Follower>;
  readonly stream: AbortController;
  /** The events that have come, with the first mark among them; once they were too many (`whole` is false), the mark alone. */
  kept: StudioSseFrame[];
  whole: boolean;
  size: number;
  /** The number of the newest event that has come. */
  at: number;
}

const open = new WeakMap<object, Map<string, Shared>>();

/** `api.streamRun`, shared by all that follow `runId` with the same client. */
export function followRun(
  api: Pick<StudioClient, "streamRun">,
  runId: string,
  handlers: StudioStreamHandlers,
): Pick<StudioEventStream, "done"> {
  const runs = open.get(api) ?? new Map<string, Shared>();
  open.set(api, runs);
  let last = Number(handlers.lastEventId ?? 0);
  const running = runs.get(runId);
  if (running !== undefined && !running.whole && last < running.at)
    return api.streamRun(runId, handlers);
  const shared: Shared = running ?? {
    followers: new Set(),
    stream: new AbortController(),
    kept: [],
    whole: true,
    size: 0,
    at: 0,
  };
  runs.set(runId, shared);
  const { followers } = shared;
  return {
    done: new Promise<void>((resolve, reject) => {
      const follower: Follower = {
        give: (frame) => {
          if (!followers.has(follower)) return;
          if (frame.id !== undefined) {
            if (Number(frame.id) <= last) return;
            last = Number(frame.id);
          }
          // One that breaks on an event goes on with the next, and takes nothing from the others.
          try {
            handlers.onFrame(frame);
          } catch (error) {
            console.error(error);
          }
        },
        end: (error) => {
          handlers.signal?.removeEventListener("abort", leave);
          if (error === undefined) resolve();
          else reject(error);
        },
        reconnect: handlers.onReconnect,
      };
      const leave = () => {
        followers.delete(follower);
        follower.end();
        if (followers.size > 0) return;
        shared.stream.abort();
        if (runs.get(runId) === shared) runs.delete(runId);
      };
      if (handlers.signal?.aborted === true) {
        leave();
        return;
      }
      handlers.signal?.addEventListener("abort", leave);
      followers.add(follower);
      if (running === undefined) read();
      else for (const frame of [...shared.kept]) follower.give(frame);
    }),
  };

  function read(): void {
    const settle = (error?: unknown) => {
      if (runs.get(runId) === shared) runs.delete(runId);
      for (const follower of followers) follower.end(error);
    };
    api
      .streamRun(runId, {
        lastEventId: "0",
        signal: shared.stream.signal,
        onFrame: (frame) => {
          keep(shared, frame);
          for (const follower of [...followers]) follower.give(frame);
        },
        onReconnect: (attempt, error) => {
          for (const { reconnect } of [...followers]) reconnect?.(attempt, error);
        },
      })
      .done.then(() => settle(), settle);
  }
}

function keep(shared: Shared, frame: StudioSseFrame): void {
  if (frame.id === undefined) {
    // Lifecycle marks (studio.replayed, studio.end) are kept once each for late followers across reconnects or close races.
    if (
      (frame.event === "studio.replayed" || frame.event === "studio.end") &&
      !shared.kept.some(({ id, event }) => id === undefined && event === frame.event)
    )
      shared.kept.push(frame);
    return;
  }
  const seq = Number(frame.id);
  if (seq <= shared.at) return;
  shared.at = seq;
  if (!shared.whole) return;
  shared.size += frame.data.length;
  shared.whole = shared.size <= KEPT_MAX;
  if (shared.whole) shared.kept.push(frame);
  else shared.kept = shared.kept.filter(({ id }) => id === undefined);
}
