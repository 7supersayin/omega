/**
 * One plain line for the person when a model, or the address it is reached at, does not take the picture a tool has read.
 *
 * The runtime sends such a request once more without the picture and says so in the trace alone. The person would only wonder
 * why the answer knows nothing of the picture, and would not learn that another model or address can see it. The line waits
 * until that second request is answered: when it fails too, the picture was not the reason.
 */
import type { TraceEvent, TraceSink } from "@omega/core";
import { ownField } from "../own-fields.js";

const TOO_LARGE = 413;

export function refusedPictureLine(status: unknown, count: unknown): string {
  const [one, it] = count === 1 ? ["the picture", "it"] : ["the pictures", "them"];
  return status === TOO_LARGE
    ? `This model or its address refused ${one} a tool had read as too large. Omega goes on without ${it}.`
    : `This model or its address does not take ${one} a tool had read. Omega goes on without ${it}.`;
}

/** Listens to the events of a chat and says the line once for each model that has answered without the picture. */
export function createRefusedPictures(say: (line: string) => void): {
  listen(sink: Pick<TraceSink, "record">): void;
} {
  const told = new Set<unknown>();
  /** Of each run that goes on without a picture: how it was refused. */
  const waiting = new Map<string, unknown>();
  const observe = ({ kind, traceId, data }: TraceEvent): void => {
    if (kind === "model.tool_result_media.degraded") waiting.set(traceId, data);
    if (kind !== "model.responded" || !waiting.has(traceId)) return;
    const refusal = waiting.get(traceId);
    waiting.delete(traceId);
    const model = ownField(refusal, "providerId");
    if (told.has(model)) return;
    told.add(model);
    say(refusedPictureLine(ownField(refusal, "status"), ownField(refusal, "replaced")));
  };
  return {
    listen(sink) {
      const record = sink.record.bind(sink);
      sink.record = async (event) => {
        await record(event);
        observe(event);
      };
    },
  };
}
