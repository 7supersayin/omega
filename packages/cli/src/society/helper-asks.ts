/**
 * Tells the screen where the request of a helper is: out, and the model has said nothing yet, or its words come in. A slow
 * account, a long thought and a helper that does nothing look the same from outside. Observation only: it changes no
 * request and no answer, and whoever hears it cannot break either.
 */
import type { ModelProvider, ModelRequest, ModelStreamEvent } from "@omega/core";
import { helperOfRequest, type TeamWatch, type WatchedHelper } from "./member-watch.js";
import { asksModel } from "./person-wait.js";

/** The row of a helper counts its silence from half a minute on, so it need not know every piece. */
const TELL_WORDS_EVERY_MS = 5_000;
/** Words, thoughts and calls. That a provider has taken the request, or keeps the line open, is no answer. */
const WORDS: ReadonlySet<ModelStreamEvent["kind"]> = new Set([
  "model.stream.delta",
  "model.stream.reasoning",
  "model.stream.tool_call_delta",
  "model.stream.tool_call",
]);

type Tell = (is: "in line" | "sent" | "answers" | "over") => void;

/** For the pace of the provider: a helper whose request it holds back does not work, and works again when it goes out. */
export const tellsInLine =
  (watch: TeamWatch) =>
  (request: ModelRequest, waits: boolean): void =>
    tellOf(helperOfRequest(request.agent.id), watch)?.(waits ? "in line" : "sent");

/** `provider`, whose calls for a helper are told to `watch`. It must be a wrapper of the chat's own: its calls are replaced. */
export function tellWhereItIs(
  provider: ModelProvider,
  watch: TeamWatch,
  whose: (request: ModelRequest) => WatchedHelper | undefined = (request) =>
    helperOfRequest(request.agent.id),
): void {
  const { generate, stream } = provider;
  provider.generate = async (request) => {
    const tell = tellOf(whose(request), watch);
    if (tell === undefined) return await generate.call(provider, request);
    tell("sent");
    const doneModelWait = asksModel();
    try {
      return await generate.call(provider, request);
    } finally {
      doneModelWait();
      tell("over");
    }
  };
  if (stream === undefined) return;
  provider.stream = (request) => {
    const tell = tellOf(whose(request), watch);
    const events = (): AsyncIterable<ModelStreamEvent> => stream.call(provider, request);
    return tell === undefined ? events() : listened(events, tell);
  };
}

/** Undefined for a request of the chat itself, which has a line of its own on the screen. */
function tellOf(of: WatchedHelper | undefined, watch: TeamWatch): Tell | undefined {
  if (of === undefined) return undefined;
  return (is) => {
    try {
      watch({ kind: "asks", at: Date.now(), of, is });
    } catch {
      /* the screen misses it */
    }
  };
}

async function* listened(
  events: () => AsyncIterable<ModelStreamEvent>,
  tell: Tell,
): AsyncGenerator<ModelStreamEvent> {
  let toldAt = 0;
  tell("sent");
  const doneModelWait = asksModel();
  try {
    for await (const event of events()) {
      if (event.kind === "model.stream.retracted") {
        // What came of a broken answer is taken back, and the request goes out again.
        toldAt = 0;
        tell("sent");
      } else if (WORDS.has(event.kind) && Date.now() - toldAt >= TELL_WORDS_EVERY_MS) {
        toldAt = Date.now();
        tell("answers");
      }
      yield event;
    }
  } finally {
    doneModelWait();
    tell("over");
  }
}
