// Three tabs sharing /studio/v1/dev/stream open one server stream, replay history quietly to late tabs, and deliver live reloads to all.
import { BroadcastChannel as NodeChannel } from "node:worker_threads";
import { afterEach, describe, expect, it } from "vitest";
import type {
  StudioEventStream,
  StudioSseFrame,
  StudioStreamHandlers,
} from "@omega/studio-protocol/client";
import {
  HANDOVER_MS,
  openSharedStream,
  type ChannelLike,
  type LockManagerLike,
} from "../connection/shared-stream.js";
import { devCatchUp } from "./DevEvents.js";
import { devFrameReader, replayIsWhole } from "./dev-state.js";

class OrderedLocks implements LockManagerLike {
  private readonly held = new Set<string>();
  private readonly lines = new Map<string, Array<() => void>>();
  request(
    name: string,
    options: { readonly signal?: AbortSignal },
    callback: () => Promise<void>,
  ): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const aborted = () => reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
      if (options.signal?.aborted === true) {
        aborted();
        return;
      }
      const run = () => {
        void callback()
          .then(resolve, reject)
          .finally(() => this.release(name));
      };
      if (!this.held.has(name)) {
        this.held.add(name);
        run();
        return;
      }
      const line = this.lines.get(name) ?? [];
      line.push(run);
      this.lines.set(name, line);
      options.signal?.addEventListener(
        "abort",
        () => {
          const at = line.indexOf(run);
          if (at >= 0) {
            line.splice(at, 1);
            aborted();
          }
        },
        { once: true },
      );
    });
  }
  private release(name: string): void {
    const next = this.lines.get(name)?.shift();
    if (next === undefined) this.held.delete(name);
    else next();
  }
}

const channels: ChannelLike[] = [];
const channel = (name: string): ChannelLike => {
  const made = new NodeChannel(name) as unknown as ChannelLike;
  channels.push(made);
  return made;
};
afterEach(() => {
  for (const made of channels.splice(0)) made.close();
});
const settle = () => new Promise((resolve) => setTimeout(resolve, HANDOVER_MS + 50));

const reloadedFrame = (id: number, gen: number): StudioSseFrame => ({
  id: String(id),
  event: "studio.worker.reloaded",
  data: JSON.stringify({
    kind: "studio.worker.reloaded",
    generation: gen,
    at: "2026-12-27T20:00:00.000Z",
    files: ["agent.ts"],
    changedEntries: ["agent"],
    fingerprints: { agent: `fp_${String(gen)}` },
  }),
});
const replayed: StudioSseFrame = { id: undefined, event: "studio.replayed", data: "{}" };

describe("shared /studio/v1/dev/stream across tabs", () => {
  it("opens one server stream for three tabs, replays history as non-live to late tabs, and hands over cleanly", async () => {
    const locks = new OrderedLocks();
    const opened: Array<{
      handlers: StudioStreamHandlers;
      closed: boolean;
      send(f: StudioSseFrame): void;
    }> = [];
    const open = (handlers: StudioStreamHandlers): StudioEventStream => {
      let resolve!: () => void;
      const done = new Promise<void>((r) => {
        resolve = r;
      });
      const s = {
        handlers,
        closed: false,
        send: (f: StudioSseFrame) => {
          if (!s.closed) handlers.onFrame(f);
        },
      };
      handlers.signal?.addEventListener(
        "abort",
        () => {
          s.closed = true;
          resolve();
        },
        { once: true },
      );
      opened.push(s);
      return { done, lastEventId: () => undefined, close: () => resolve() };
    };
    const join = () => {
      const seen: Array<{ gen: number; live: boolean }> = [];
      let whole: boolean | undefined;
      const read = devFrameReader();
      const ctrl = new AbortController();
      openSharedStream({
        name: "omega-studio /studio/v1/dev/stream http://127.0.0.1:4310 k",
        open,
        locks,
        channel,
        catchUp: devCatchUp,
        handlers: {
          signal: ctrl.signal,
          onFrame: (frame) => {
            if (whole === undefined) whole = replayIsWhole(frame);
            const next = read(frame);
            if (next?.event.kind === "studio.worker.reloaded")
              seen.push({ gen: next.event.generation, live: next.live });
          },
        },
      });
      return { seen, whole: () => whole, leave: () => ctrl.abort() };
    };

    const t1 = join();
    await settle();
    expect(opened).toHaveLength(1);
    opened[0]!.send(reloadedFrame(1, 2));
    opened[0]!.send(replayed);
    opened[0]!.send(reloadedFrame(2, 3));
    await settle();

    // Two more tabs join (e.g. a second running tab and a Home tab): still only 1 server dev stream!
    const t2 = join();
    const t3 = join();
    await settle();
    expect(opened).toHaveLength(1);
    expect([t1.whole(), t2.whole(), t3.whole()]).toEqual([true, true, true]);
    expect(t1.seen).toEqual([
      { gen: 2, live: false },
      { gen: 3, live: true },
    ]);
    // Late tabs see earlier events as replayed (live: false), avoiding stale reload notices.
    expect(t2.seen).toEqual([
      { gen: 2, live: false },
      { gen: 3, live: false },
    ]);
    expect(t3.seen).toEqual([
      { gen: 2, live: false },
      { gen: 3, live: false },
    ]);

    // A new live reload reaches all three tabs as live: true.
    opened[0]!.send(reloadedFrame(3, 4));
    await settle();
    expect([t1.seen.at(-1), t2.seen.at(-1), t3.seen.at(-1)]).toEqual([
      { gen: 4, live: true },
      { gen: 4, live: true },
      { gen: 4, live: true },
    ]);

    // Leader leaves: t2 takes leadership from lastEventId "3", and server sends only studio.replayed (no older history).
    t1.leave();
    await settle();
    expect(opened).toHaveLength(2);
    expect(opened[1]!.handlers.lastEventId).toBe("3");
    opened[1]!.send(replayed);
    await settle();

    // A fourth tab (t4) joining AFTER handover still gets full catch-up history (1, 2, 3) from t2, not just studio.replayed!
    const t4 = join();
    await settle();
    expect(opened).toHaveLength(2);
    expect(t4.whole()).toBe(true);
    expect(t4.seen).toEqual([
      { gen: 2, live: false },
      { gen: 3, live: false },
      { gen: 4, live: false },
    ]);

    // Subsequent live reload from new leader reaches t2, t3, and t4 as live: true.
    opened[1]!.send(reloadedFrame(4, 5));
    await settle();
    expect([t2.seen.at(-1), t3.seen.at(-1), t4.seen.at(-1)]).toEqual([
      { gen: 5, live: true },
      { gen: 5, live: true },
      { gen: 5, live: true },
    ]);
    t2.leave();
    t3.leave();
    t4.leave();
  });
});
