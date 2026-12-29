import type { TraceEvent } from "@omega/core";
import { expect, it } from "vitest";
import { createRefusedPictures } from "./refused-pictures.js";

it("says it once for each model, and only when the request without the picture was answered", async () => {
  const said: string[] = [];
  const kept: TraceEvent[] = [];
  const sink = {
    record: async (event: TraceEvent) => {
      kept.push(event);
    },
  };
  createRefusedPictures((line) => said.push(line)).listen(sink);
  const refused = (traceId: string, providerId: string, status: number, replaced = 1) =>
    sink.record({
      kind: "model.tool_result_media.degraded",
      traceId,
      data: { turn: 1, providerId, status, replaced },
    } as unknown as TraceEvent);
  const answered = (traceId: string) =>
    sink.record({ kind: "model.responded", traceId, data: {} } as unknown as TraceEvent);
  await answered("a");
  // It was refused without the picture, too, so that was not the reason: nothing is said, and a later refusal still is.
  await refused("b", "one", 400);
  await answered("another run");
  expect(said).toEqual([]);
  await refused("c", "one", 404);
  await answered("c");
  await refused("d", "one", 404);
  await answered("d");
  await answered("d");
  await refused("e", "two", 413, 2);
  await answered("e");
  expect(kept).toHaveLength(10);
  expect(said).toEqual([
    "This model or its address does not take the picture a tool had read. Omega goes on without it.",
    "This model or its address refused the pictures a tool had read as too large. Omega goes on without them.",
  ]);
});
