// `GET /studio/v1/dev/stream`: the worker's events as Server-Sent Events. Recent events after `Last-Event-ID`
// (all of them when it is absent or not a number) are replayed, then `studio.replayed`, then every new event
// as it happens; the stream stays open. A server whose code runs in-process (no worker) replays nothing and
// sends nothing more, but answers the same way.
//
// `POST /studio/v1/dev/reload/wait`: after a save, the runs that are going may finish. It moves the restart of omega dev's worker, and
// nothing of the project or its records, so it leaves no receipt.

import type { JsonValue } from "@omega/core";
import { StudioProtocolError, type StudioDevEvent, type StudioStreamReplayed } from "@omega/studio-protocol";
import type { StudioRoute } from "../routes/route.js";
import { StudioSseWriter } from "../stream/sse-writer.js";

export const devRoutes: readonly StudioRoute[] = [
  {
    method: "POST", path: "/studio/v1/dev/reload/wait", group: "api", operationId: "letRunsFinish",
    handle: ({ reply, state }) => {
      const runs = state.identity.mode === "dev" ? state.dev?.letRunsFinish?.() : undefined;
      if (runs === undefined) throw new StudioProtocolError("invalid_request", "No run is about to be stopped for changed code.", 409);
      reply.json(200, { runs });
    }
  },
  {
    method: "GET", path: "/studio/v1/dev/stream", group: "api", operationId: "streamDev",
    handle: ({ req, reply, state }) => {
      const header = req.headers["last-event-id"];
      const text = typeof header === "string" ? header.trim() : "";
      const after = /^\d{1,15}$/.test(text) ? Number(text) : 0;
      const writer = new StudioSseWriter(reply.stream(), state.heartbeatMs, state.streams);
      if (!writer.start()) return;
      let lastEventId: string | null = null;
      // Replay and subscribe in one synchronous step: no event can fall between them.
      for (const record of state.dev?.recentEvents() ?? []) {
        if (record.id <= after) continue;
        lastEventId = String(record.id);
        writer.event(lastEventId, record.event.kind, asJson(record.event));
      }
      const stop = state.dev?.subscribe((record) => writer.event(String(record.id), record.event.kind, asJson(record.event)));
      writer.onEnd(() => stop?.());
      const replayed: StudioStreamReplayed = { kind: "studio.replayed", runId: null, threadId: null, lastEventId };
      writer.event(undefined, replayed.kind, { ...replayed });
    }
  }
];

const asJson = (event: StudioDevEvent) => event as unknown as JsonValue;
