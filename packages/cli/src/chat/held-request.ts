/**
 * A model can take a minute for its first word, and a provider can keep a request in its queue and send only signs of life
 * until its turn comes. The busy line says so, because a person cannot tell that from a model that thinks. Core writes down
 * what comes of an answer (model-answer-line.ts) in every line that is open around the call; this one is read for the screen.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import type { ModelProvider, ModelRequest, ModelStreamEvent } from "@omega/core";
import { readWithin } from "./model-call-account.js";
import type { AnswerWait } from "./own-wait.js";
import { chatProviderCatalogEntryForBackend } from "./provider-catalog.js";

interface AnswerLine {
  readonly outer?: AnswerLine | undefined;
  aliveAt?: number;
  wordAt?: number;
}
/** Core opens its lines under the same symbol. */
const lines = ((globalThis as Record<symbol, unknown>)[
  Symbol.for("omega.model-call.answer-line")
] ??= new AsyncLocalStorage<AnswerLine>()) as AsyncLocalStorage<AnswerLine>;

interface Asked {
  readonly since: number;
  readonly from: string;
  /** The service has said that the model thinks, and not what. */
  thinks?: boolean;
  /** The last try that failed, how it is told, and until when a long pause goes. */
  failed?: { readonly at: number; readonly how: string | undefined; readonly pauseEnds: number };
}
/** The requests that a person waits for, when each began, and whose they are. */
const asked = new Map<AnswerLine, Asked>();

/** A provider that queues a request sends its signs again and again. One at the beginning says nothing. */
const STILL_ALIVE_AFTER_MS = 10_000;
/** The signs of life have an end too; the silence after them is told by other words. */
const LONGEST_PAUSE_MS = 60_000;

/**
 * `provider` with the note about its waiting requests. It must be the chat's own wrapper: its stream is replaced. `vendor` is
 * asked at each request: the chat can go over to another one.
 */
export function noteHeldRequests<T extends ModelProvider>(
  provider: T,
  isShown: (request: ModelRequest) => boolean,
  vendor: () => string = () => provider.id,
): T {
  const { stream } = provider;
  if (stream === undefined) return provider;
  provider.stream = async function* (request) {
    const line: AnswerLine = { outer: lines.getStore() };
    const mine: Asked = { since: performance.now(), from: nameOf(vendor()) };
    if (isShown(request)) asked.set(line, mine);
    try {
      const events = readWithin(
        (step) => lines.run(line, step),
        () => stream.call(provider, request),
      );
      for await (const event of events) {
        mine.thinks = thinksAfter(event, mine.thinks === true);
        yield event;
      }
    } finally {
      asked.delete(line);
    }
  };
  return provider;
}

/**
 * What the request that a person waits for has to say, from its first moment until its first word. Of several the newest one
 * counts: an older one can be a helper's.
 */
export function unansweredRequest(now = performance.now()): AnswerWait | undefined {
  const newest = [...asked].at(-1);
  if (newest === undefined) return undefined;
  const [line, { since, from, thinks, failed }] = newest;
  const told = (text: string, kind: AnswerWait["kind"], at = since): AnswerWait => ({
    text,
    since: Date.now() - (now - at),
    kind,
  });
  // What came before a try failed says nothing about the next one.
  const [aliveAt, wordAt] = [line.aliveAt, line.wordAt].map((at) =>
    at !== undefined && at > (failed?.at ?? -1) ? at : undefined,
  );
  const isAlive = aliveAt !== undefined && now - aliveAt <= LONGEST_PAUSE_MS;
  if (thinks === true)
    return isAlive
      ? told("thinking", "held")
      : told(`nothing more comes from ${from}`, "silent", aliveAt);
  if (wordAt !== undefined) return undefined;
  if (failed?.how !== undefined && aliveAt === undefined) {
    const left = Math.ceil((failed.pauseEnds - now) / 1_000);
    const next = left > 0 ? `trying again in ${left}s` : "trying again";
    return told(`${from} ${failed.how}, ${next}`, "failed");
  }
  const isHeld = isAlive && aliveAt - since >= STILL_ALIVE_AFTER_MS;
  return told(`${from} has not answered yet`, isHeld ? "held" : "silent");
}

const HOW_IT_FAILED: Readonly<Record<string, string>> = {
  "network error": "cannot be reached",
  "timed out": "did not answer in time",
  "server error": "has an error of its own",
};

/** From this length on it is told how long a pause still goes. */
const LONG_PAUSE_MS = 10_000;

/** A try of the request that a person waits for has failed for this reason (retry-reason.ts); after `pauseMs` it is sent again. */
export function noteFailedTry(reason: string, pauseMs: number): void {
  const at = performance.now();
  const how = Object.hasOwn(HOW_IT_FAILED, reason) ? HOW_IT_FAILED[reason] : undefined;
  for (const one of asked.values()) {
    one.failed = { at, how, pauseEnds: pauseMs >= LONG_PAUSE_MS ? at + pauseMs : at };
    one.thinks = false;
  }
}

/** Whether the model thinks after this event: a service that keeps the thoughts to itself still says that one begins. */
function thinksAfter(event: ModelStreamEvent, before: boolean): boolean {
  if (event.kind === "model.stream.reasoning") return before;
  if (event.kind !== "model.stream.raw")
    return before && !/^model\.stream\.(?:delta|tool_call|tool_call_delta|handoff)$/u.test(event.kind);
  const raw = event.raw as { type?: unknown; item?: unknown; content_block?: unknown } | null | undefined;
  if (raw?.type !== "response.output_item.added" && raw?.type !== "content_block_start") return before;
  const part = (raw.item ?? raw.content_block) as { type?: unknown } | null | undefined;
  return /^(?:reasoning|thinking|redacted_thinking)$/u.test(String(part?.type));
}

/** The name a person knows, without what stands in brackets behind it. */
const nameOf = (id: string): string =>
  chatProviderCatalogEntryForBackend(id)?.label.replace(/ \(.*\)$/u, "") ?? "the model";
