// One stream of a run for all that follow it on the page (run-stream.ts), with the real reader of streams over a made-up server: how
// many streams the server sees, that a followed run is never without one, and that every follower gets each event after its own start
// once and in order, whoever joins, leaves or breaks.
import { afterEach, describe, expect, it, vi } from "vitest";
import { openStudioEventStream, type StudioClient } from "@omega/studio-protocol/client";
import { followRun, KEPT_MAX } from "./run-stream.js";

afterEach(() => {
  vi.restoreAllMocks();
});
const pause = (ms = 15) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/** A run with `stored` events; `send` adds one, `drop` breaks the connections, `end` ends the run. */
function server(stored: number, data = (n: number) => `{"n":${String(n)}}`) {
  const log = Array.from({ length: stored }, (_, index) => index + 1);
  const outs = new Set<{ send(text: string): void; close(): void }>();
  let opened = 0,
    refusal = 0,
    alone = 0;
  const event = (n: number) => `id: ${String(n)}\nevent: step\ndata: ${data(n)}\n\n`;
  const mark = (kind: string) => `event: ${kind}\ndata: {"kind":"${kind}"}\n\n`;
  const fetch = async (_url: string, init?: RequestInit) => {
    opened += 1;
    if (refusal > 0) return new Response("no", { status: refusal });
    const from = Number(new Headers(init?.headers).get("last-event-id") ?? 0);
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        const out = {
          send: (text: string) => controller.enqueue(new TextEncoder().encode(text)),
          close: () => {
            if (outs.delete(out)) {
              if (outs.size === 0) alone += 1;
              try {
                controller.close();
              } catch {
                /* the reader is gone */
              }
            }
          },
        };
        outs.add(out);
        out.send(
          log
            .filter((n) => n > from)
            .map(event)
            .join("") + mark("studio.replayed"),
        );
        init?.signal?.addEventListener("abort", out.close);
      },
    });
    return new Response(body, { status: 200 });
  };
  const api = {
    streamRun: (_runId, handlers) =>
      openStudioEventStream({
        url: "http://127.0.0.1/studio/v1/runs/r/stream",
        token: "",
        reconnectDelayMs: 5,
        fetch,
        ...handlers,
      }),
  } satisfies Pick<StudioClient, "streamRun">;
  return {
    api,
    open: () => outs.size,
    opened: () => opened,
    sent: () => log.length,
    /** How often the last stream was closed, and so a run that ends with its last reader would have ended. */
    alone: () => alone,
    send: () => {
      log.push(log.length + 1);
      for (const out of outs) out.send(event(log.length));
    },
    drop: () => {
      for (const out of [...outs]) out.close();
    },
    end: () => {
      for (const out of outs) out.send(mark("studio.end"));
    },
    refuse: (status: number) => {
      refusal = status;
    },
  };
}

function follower(
  api: Pick<StudioClient, "streamRun">,
  from: number | undefined,
  runId = "r",
  on?: (what: string) => void,
) {
  const got: string[] = [],
    leave = new AbortController();
  let settled: unknown = "open";
  followRun(api, runId, {
    ...(from === undefined ? {} : { lastEventId: String(from) }),
    signal: leave.signal,
    onFrame: (frame) => {
      const what = frame.id ?? frame.event;
      got.push(what);
      on?.(what);
    },
  }).done.then(
    () => {
      settled = "ended";
    },
    (error: unknown) => {
      settled = error;
    },
  );
  return { got, leave: () => leave.abort(), settled: () => settled };
}
const events = (got: readonly string[]) => got.filter((one) => /^\d+$/.test(one));
const upTo = (n: number, from = 1) =>
  Array.from({ length: n - from + 1 }, (_, index) => String(from + index));

describe("followRun", () => {
  it("opens one stream for all that follow, and each gets every event after its start once", async () => {
    const run = server(3);
    const four = [0, 0, undefined, 2].map((from) => follower(run.api, from));
    await pause();
    run.send();
    await pause();
    expect(run.opened()).toBe(1);
    expect(four.map(({ got }) => events(got))).toEqual([upTo(4), upTo(4), upTo(4), upTo(4, 3)]);
    for (const { got } of four)
      expect(got.filter((one) => one === "studio.replayed")).toHaveLength(1);
  });

  it("gives one that joins late what came before, without another stream or a moment without one", async () => {
    const run = server(3);
    const first = follower(run.api, 0);
    await pause();
    run.send();
    await pause();
    const late = follower(run.api, 0),
      later = follower(run.api, 4),
      ahead = follower(run.api, 5);
    run.send();
    run.send();
    await pause();
    expect([run.opened(), run.alone()]).toEqual([1, 0]);
    expect([first, late, later, ahead].map(({ got }) => events(got))).toEqual([
      upTo(6),
      upTo(6),
      upTo(6, 5),
      upTo(6, 6),
    ]);
    for (const { got } of [first, late, later, ahead])
      expect(got.filter((one) => one === "studio.replayed")).toHaveLength(1);
  });

  it("tells one that joins a run without events yet that the stored part is over", async () => {
    const run = server(0);
    const first = follower(run.api, 0);
    await pause();
    const second = follower(run.api, 0);
    run.send();
    await pause();
    expect([first.got, second.got]).toEqual([
      ["studio.replayed", "1"],
      ["studio.replayed", "1"],
    ]);
  });

  it("keeps a run's stream while somebody follows it, and lets it go with the last", async () => {
    const run = server(1);
    const one = follower(run.api, 0),
      two = follower(run.api, 0),
      other = follower(run.api, 0, "another");
    await pause();
    expect(run.open()).toBe(2);
    one.leave();
    run.send();
    await pause();
    expect([one.settled(), two.settled()]).toEqual(["ended", "open"]);
    expect([events(one.got), events(two.got)]).toEqual([upTo(1), upTo(2)]);
    two.leave();
    await pause();
    expect(run.open()).toBe(1);
    other.leave();
    await pause();
    expect(run.open()).toBe(0);
    const again = follower(run.api, 0);
    await pause();
    expect([run.open(), events(again.got)]).toEqual([1, upTo(2)]);
  });

  it("tells every follower how the stream ended, and the next one opens a new one", async () => {
    const run = server(1);
    const both = [follower(run.api, 0), follower(run.api, 0)];
    await pause();
    run.end();
    await pause();
    expect(both.map(({ settled }) => settled())).toEqual(["ended", "ended"]);
    for (const { got } of both) expect(got.at(-1)).toBe("studio.end");

    const refused = server(1);
    refused.refuse(403);
    const two = [follower(refused.api, 0), follower(refused.api, 0)];
    await pause();
    for (const { settled } of two) expect(settled()).toMatchObject({ status: 403 });
    follower(refused.api, 0);
    expect(refused.opened()).toBe(2);
  });

  it("one that breaks on an event goes on with the next, and takes nothing from the others", async () => {
    const said = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const run = server(2);
    const bad = follower(run.api, 0, "r", (what) => {
        if (what === "3") throw new Error("this one breaks");
      }),
      good = follower(run.api, 0);
    await pause();
    for (let n = 0; n < 3; n += 1) run.send();
    await pause();
    expect([events(bad.got), events(good.got), run.opened()]).toEqual([upTo(5), upTo(5), 1]);
    expect(said).toHaveBeenCalledTimes(1);
  });

  it("gives nothing more to one that leaves while a frame is being handed round", async () => {
    const run = server(0);
    let second: ReturnType<typeof follower> | undefined;
    follower(run.api, 0, "r", (what) => {
      if (what === "1") second?.leave();
    });
    second = follower(run.api, 0);
    await pause();
    run.send();
    await pause();
    expect(events(second.got)).toEqual([]);
  });

  it("shares nothing between two clients: another person's stream is another stream", async () => {
    const run = server(1);
    follower(run.api, 0);
    follower({ streamRun: run.api.streamRun }, 0);
    await pause();
    expect(run.open()).toBe(2);
  });

  it("keeps no more than KEPT_MAX: past it one that needs earlier events has a stream of its own", async () => {
    const text = `"${"x".repeat(KEPT_MAX / 4)}"`;
    const run = server(5, () => text);
    const first = follower(run.api, 0);
    await expect.poll(() => events(first.got), { timeout: 10_000 }).toEqual(upTo(5));
    const newest = follower(run.api, 5);
    expect([run.opened(), newest.got]).toEqual([1, ["studio.replayed"]]);
    const late = follower(run.api, 0);
    await expect.poll(() => events(late.got), { timeout: 10_000 }).toEqual(upTo(5));
    expect([run.opened(), run.open()]).toEqual([2, 2]);
  }, 30_000);

  it("whoever joins, leaves and whenever the connection drops: every event once and in order, and never without a stream", async () => {
    for (let seed = 1; seed <= 40; seed += 1) {
      let at = seed;
      const next = () => (at = (at * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
      const run = server(Math.floor(next() * 5));
      const stays = follower(run.api, 0);
      const all = [{ from: 0, left: false, ...stays }];
      for (let step = 0; step < 25; step += 1) {
        const what = next();
        if (what < 0.3) {
          const from = Math.floor(next() * 4);
          all.push({ from, left: false, ...follower(run.api, from) });
        } else if (what < 0.45 && all.length > 1) {
          const one = all[1 + Math.floor(next() * (all.length - 1))]!;
          one.leave();
          one.left = true;
        } else if (what < 0.5 && seed % 2 === 0) run.drop();
        else run.send();
        if (next() < 0.6) await pause(Math.floor(next() * 4));
      }
      await expect.poll(() => events(stays.got).length, { timeout: 2_000 }).toBe(run.sent());
      for (const { from, got, left } of all) {
        const seen = events(got);
        expect(seen, `seed ${String(seed)}`).toEqual(upTo(from + seen.length, from + 1));
        if (!left)
          expect(from + seen.length, `seed ${String(seed)}`).toBe(Math.max(from, run.sent()));
      }
      if (seed % 2 === 1) expect([run.opened(), run.alone()]).toEqual([1, 0]);
      for (const one of all) one.leave();
    }
  }, 60_000);
  it("streams 12 concurrent multi-agent events smoothly across staggered followers, reconnect dedup, and end handoff", async () => {
    const payloads = Array.from({ length: 24 }, (_, idx) => {
      const agent = `agent-${String((idx % 12) + 1)}`;
      const phase = idx < 12 ? "started" : "completed";
      return JSON.stringify({
        kind: "studio.agent_run",
        metadata: {
          id: `ar_${String((idx % 12) + 1)}`,
          agentId: agent,
          name: agent,
          status: phase,
        },
      });
    });
    const run = server(0, (n) => payloads[n - 1] ?? `{"n":${String(n)}}`);
    const runView = follower(run.api, 0);
    const subgraphs = follower(run.api, 0);
    await pause();
    // First 6 agents start live.
    for (let i = 0; i < 6; i += 1) run.send();
    await pause();
    // Team panel and step inspector join mid-swarm from seq 0 and seq 3.
    const teamPanel = follower(run.api, 0);
    const stepView = follower(run.api, 3);
    for (let i = 6; i < 12; i += 1) run.send();
    // Drop connection mid-swarm and emit remaining 12 completion events after reconnect.
    run.drop();
    await pause(25);
    for (let i = 12; i < 24; i += 1) run.send();
    await expect.poll(() => events(runView.got).length, { timeout: 3_000 }).toBe(24);
    expect([
      events(runView.got),
      events(subgraphs.got),
      events(teamPanel.got),
      events(stepView.got),
    ]).toEqual([upTo(24), upTo(24), upTo(24), upTo(24, 4)]);
    // End the run and verify a follower joining right as studio.end arrives also observes studio.end.
    run.end();
    const atEnd = follower(run.api, 20);
    await pause();
    expect(events(atEnd.got)).toEqual(upTo(24, 21));
    expect(atEnd.got.at(-1)).toBe("studio.end");
    for (const f of [runView, subgraphs, teamPanel, stepView, atEnd]) f.leave();
  });
});
