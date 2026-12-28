/**
 * A model can take a minute for its first word, and a provider can keep a request in its queue and send only signs of life
 * until its turn comes. The busy line says so, because a person cannot tell that from a model that thinks. Core writes down
 * what comes of an answer (model-answer-line.ts) in every line that is open around the call; this one is read for the screen.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { modelStreamStallStatusOf, type ModelProvider, type ModelRequest, type ModelStreamEvent } from "@omega/core";
import { ownField } from "../own-fields.js";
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
  /** The service has opened its answer: more than a sign of life from its queue. */
  begun?: boolean;
  /** Tries that failed. */
  failures?: number;
  /** The last try that failed, how it is told, until when a long pause goes, and when the next try goes out. */
  failed?: { readonly at: number; readonly how: string | undefined; readonly pauseEnds: number; readonly nextAt: number };
}
/** The requests that a person waits for, when each began, and whose they are. */
const asked = new Map<AnswerLine, Asked>();

/** A provider that queues a request sends its signs again and again. One at the beginning says nothing. */
const STILL_ALIVE_AFTER_MS = 10_000;
/** The signs of life have an end too; the silence after them is told by other words. */
export const LONGEST_PAUSE_MS = 60_000;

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
        mine.begun ||= opensAnswer(event);
        // Nothing came for a minute, and the request goes out once more.
        if (modelStreamStallStatusOf(event) !== undefined) noteFailure(mine, undefined, 0);
        yield event;
      }
    } finally {
      asked.delete(line);
    }
  };
  return provider;
}

/** What has come of a request so far, as `Date.now()` counts. */
export interface ModelSigns {
  readonly askedAt: number;
  /** The last byte that came: a word, or only a sign of life. */
  readonly lastAt?: number;
  /** The service has said that the model thinks. */
  readonly thinks: boolean;
  /** The service has opened its answer. Without this only signs of life have come. */
  readonly begun?: boolean;
  /** Who was asked: the service, by the name a person knows. */
  readonly from?: string;
  /** Omega has sent the request so often; undefined for the first time. */
  readonly tries?: number;
}

/** The signs of the newest request that a person waits for, until its answer is over. */
export function modelSigns(now = performance.now()): ModelSigns | undefined {
  const newest = [...asked].at(-1);
  if (newest === undefined) return undefined;
  const [line, { since, thinks, begun, from: service, failed, failures = 0 }] = newest;
  // In a pause between two tries nobody is asked.
  const from = failed === undefined ? since : Math.min(now, failed.nextAt);
  const last = Math.max(line.aliveAt ?? 0, line.wordAt ?? 0);
  const wall = (at: number): number => Date.now() - (now - at);
  return {
    askedAt: wall(from),
    ...(last > from ? { lastAt: wall(last) } : {}),
    thinks: thinks === true,
    begun: begun === true,
    from: service,
    ...(failures > 0 ? { tries: failures + 1 } : {}),
  };
}

/**
 * What the request that a person waits for has to say, from its first moment until its first word. Of several the newest one
 * counts: an older one can be a helper's.
 */
export function unansweredRequest(now = performance.now()): AnswerWait | undefined {
  const newest = [...asked].at(-1);
  if (newest === undefined) return undefined;
  const [line, { since, from, thinks, begun, failed }] = newest;
  const told = (text: string, kind: AnswerWait["kind"]): AnswerWait => ({
    text,
    since: Date.now() - (now - since),
    kind,
  });
  // What came before a try failed says nothing about the next one.
  const [aliveAt, wordAt] = [line.aliveAt, line.wordAt].map((at) =>
    at !== undefined && at > (failed?.at ?? -1) ? at : undefined,
  );
  const isAlive = aliveAt !== undefined && now - aliveAt <= LONGEST_PAUSE_MS;
  // Many services send nothing while their model thinks, for minutes: that is no silence to stop for.
  if (thinks === true) return told("thinking", "held");
  if (wordAt !== undefined) return undefined;
  if (failed?.how !== undefined && aliveAt === undefined) {
    const left = Math.ceil((failed.pauseEnds - now) / 1_000);
    const next = left > 0 ? `trying again in ${left}s` : "trying again";
    return told(`${from} ${failed.how}, ${next}`, "failed");
  }
  const isHeld = begun === true || (isAlive && aliveAt - since >= STILL_ALIVE_AFTER_MS);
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
  const how = Object.hasOwn(HOW_IT_FAILED, reason) ? HOW_IT_FAILED[reason] : undefined;
  for (const one of asked.values()) noteFailure(one, how, pauseMs);
}
function noteFailure(one: Asked, how: string | undefined, pauseMs: number): void {
  const at = performance.now();
  one.failed = { at, how, pauseEnds: pauseMs >= LONG_PAUSE_MS ? at + pauseMs : at, nextAt: at + pauseMs };
  one.thinks = false;
  one.begun = false;
  one.failures = (one.failures ?? 0) + 1;
}

/** Whether the model thinks after this event: a service that keeps the thoughts to itself still says that one begins. */
function thinksAfter(event: ModelStreamEvent, before: boolean): boolean {
  if (event.kind === "model.stream.reasoning") return before;
  if (event.kind !== "model.stream.raw")
    return before && !/^model\.stream\.(?:delta|tool_call|tool_call_delta|handoff)$/u.test(event.kind);
  const raw = event.raw as
    | { type?: unknown; item?: unknown; content_block?: unknown; choices?: unknown }
    | null
    | undefined;
  // Chat Completions has no event for it: the thoughts themselves come, under one of two names.
  if (Array.isArray(raw?.choices)) return before || raw.choices.some(hasThoughts);
  if (raw?.type !== "response.output_item.added" && raw?.type !== "content_block_start") return before;
  const part = (raw.item ?? raw.content_block) as { type?: unknown } | null | undefined;
  return /^(?:reasoning|thinking|redacted_thinking)$/u.test(String(part?.type));
}

/** What stands in a field of a value that came from outside: it can be anything, also nothing. */
const fieldOf = (value: unknown, name: string): unknown =>
  value !== null && typeof value === "object" ? ownField(value as Record<string, unknown>, name) : undefined;

const hasThoughts = (choice: unknown): boolean =>
  ["reasoning_content", "reasoning"].some((name) => {
    const text = fieldOf(fieldOf(choice, "delta"), name);
    return typeof text === "string" && text !== "";
  });

/** What a service sends first when it takes up a request. A sign of life from its queue is not among them, nor the empty first piece of Chat Completions, which gateways send at once. */
const OPENS =
  /^(?:message_start|content_block_start|response\.(?:created|in_progress|output_item\.added))$/u;
function opensAnswer(event: ModelStreamEvent): boolean {
  if (event.kind !== "model.stream.raw") return false;
  const status = fieldOf(fieldOf(event.raw, "response"), "status");
  return status !== "queued" && OPENS.test(String(fieldOf(event.raw, "type")));
}

/** The name a person knows, without what stands in brackets behind it. */
const nameOf = (id: string): string =>
  chatProviderCatalogEntryForBackend(id)?.label.replace(/ \(.*\)$/u, "") ?? "the model";
