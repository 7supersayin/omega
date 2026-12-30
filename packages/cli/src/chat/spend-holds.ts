/**
 * What the model calls under way may still cost, for a chat with a cost limit (hard-budget.ts).
 *
 * The price of a call is known when it is over. Until then the most that it can cost is held: every swarm of the chat takes from
 * the same room, so several work at the same time and none spends what another one is about to.
 *
 * - A call of an agent goes out only when the most that it can cost still fits beside what is used and held. Where the route obeys
 *   an output limit the call is given one, so that "the most" is a number. What does not fit waits for a call under way to end;
 *   what would not fit alone either is refused, before it is sent.
 * - A route without an output limit can write more than anybody knows before. What does not fit there goes out alone.
 * - A call of the chat itself is as it was: the last one may go over the limit. The agents leave room for its next one, so that
 *   the person gets an answer while they work and hears what they found after they have used up the rest. Should it need more
 *   than that, it stands in front of them in the line.
 *
 * Nobody waits while nothing is held, and whatever is held is a call that is out: so the line always moves on. The look at the
 * room and the taking of it are one step without a pause in between.
 */
import {
  carryProviderRequestMask,
  estimateHardRequestInputTokens,
  modelErrorHttpStatus,
  modelRequestDispatchState,
  type ModelProvider,
  type ModelRequest,
} from "@omega/core";
import { standingStill } from "../society/person-wait.js";
import type { TurnUsageTokens } from "./turn-cost.js";

/** An agent's call is not sent with less room for its answer: it would be cut after a few lines, and paid. */
const LEAST_OUTPUT = 1_024;
/** So long an answer an agent may always ask for while others work. A longer one takes at most a quarter of the room. */
const FULL_SHARE = 8_192;
/** Where neither the request nor the model says how long an answer can be. */
const OUTPUT_UNKNOWN = 8_192;
/** The same on a route that takes no output limit: about the longest answer of any model. */
const OUTPUT_WITHOUT_LIMIT = 128_000;
/** The bound counts a token for each byte. Text has three to four bytes for one. */
const BYTES_FOR_A_TOKEN = 3;
/** The agents leave the chat itself what the dearest of so many calls before has probably cost, */
const OWN_CALLS = 8;
/** and never more than this part of what is left: a small limit is there for the agents too. */
const OWN_SHARE = 1 / 4;
/** No call is out for so long (the transport ends it before): then something was never given back, and nobody is sent for it. */
const LONGEST_WAIT_MS = 20 * 60_000;
/** Sums of dollars are not exact in the last digits. */
const ROUNDING = 1e-9;

/** What one call can cost. */
export interface CallCost {
  /** At most, for what is sent. */
  readonly inputUsd: number;
  readonly outputTokenUsd: number;
  /** The longest answer. */
  readonly outputTokens: number;
  /** The route obeys an output limit. */
  readonly obeysLimit: boolean;
}

export interface CallEnd {
  readonly completed: boolean;
  readonly usage?: TurnUsageTokens | undefined;
  /** Something of the answer had come. */
  readonly hasBegun: boolean;
  readonly error?: unknown;
}

export interface CallHold {
  /** What to send: the request with the output limit that was held for it. */
  readonly request: ModelRequest;
  /** Gives the room back, once. What the call used must have been counted before. */
  readonly over: (end: CallEnd) => void;
}

export interface SpendHoldsOptions {
  /** What is left of the limit; undefined without one. */
  readonly left: () => number | undefined;
  /** Why no call goes out any more, whatever it costs. */
  readonly stopped: () => Error | undefined;
  /** The error for a call of an agent that can cost `needUsd`, when that no longer fits. `unsureUsd`: held for calls that broke off. */
  readonly refusal: (needUsd: number, unsureUsd: number) => Error;
}

interface Call {
  readonly request: ModelRequest;
  readonly cost: CallCost;
  readonly isAgent: boolean;
}
interface Room {
  readonly usd: number;
  /** The output limit to send. */
  readonly outputTokens?: number;
}
interface Waiting {
  readonly call: Call;
  /** Holds the room in the same moment, before the call hears of it. */
  readonly go: (room: Room) => void;
  readonly refuse: (error: unknown) => void;
}

/**
 * What a call can cost at most. `price` gives the dollars of a usage on its route; undefined where nobody knows them.
 */
export function costOfCall(
  leaf: ModelProvider,
  request: ModelRequest,
  price: (usage: TurnUsageTokens) => number | undefined,
): CallCost | undefined {
  const inputTokens = mostInputTokens(leaf, request);
  const plain = price({ inputTokens, outputTokens: 0 });
  const written = price({ inputTokens, outputTokens: 0, cacheWriteInputTokens: inputTokens });
  const kept =
    leaf.cacheWriteTtl === "1h"
      ? price({
          inputTokens,
          outputTokens: 0,
          cacheWriteInputTokens: inputTokens,
          cacheWrite1hInputTokens: inputTokens,
        })
      : 0;
  const withOutput = price({ inputTokens, outputTokens: 1_000_000 });
  if (
    plain === undefined ||
    written === undefined ||
    kept === undefined ||
    withOutput === undefined
  )
    return undefined;
  const obeysLimit = leaf.honorsMaxOutputTokens === true;
  return {
    inputUsd: Math.max(plain, written, kept),
    outputTokenUsd: Math.max(0, withOutput - plain) / 1_000_000,
    outputTokens:
      request.maxOutputTokens ??
      leaf.limits?.outputTokens?.value ??
      (obeysLimit ? OUTPUT_UNKNOWN : OUTPUT_WITHOUT_LIMIT),
    obeysLimit,
  };
}

function mostInputTokens(leaf: ModelProvider, request: ModelRequest): number {
  try {
    const own = leaf.hardBudget?.estimateInputTokens(request, { requiresUsdPricing: true });
    if (own !== undefined && Number.isSafeInteger(own) && own > 0) return own;
  } catch {
    // The provider cannot say it for this request: every byte counts as a token then.
  }
  return estimateHardRequestInputTokens(request.messages, request.tools);
}

export class SpendHolds {
  private readonly held = new Map<object, { readonly usd: number; readonly isAgent: boolean }>();
  /** What the last calls of the chat itself have probably cost. */
  private own: readonly number[] = [];
  /** The most that calls can have cost which broke off before anybody said what they used. */
  private unsure = 0;
  private waiting: Waiting[] = [];

  constructor(private readonly of: SpendHoldsOptions) {}

  /** What the calls under way hold together. */
  get heldUsd(): number {
    let sum = 0;
    for (const { usd } of this.held.values()) sum += usd;
    return sum;
  }

  /** What agents leave free for the next call of the chat itself. One that is out has its room already. */
  private keptForChat(left: number): number {
    const next = Math.min(Math.max(0, ...this.own), Math.max(0, left) * OWN_SHARE);
    let out = 0;
    for (const { usd, isAgent } of this.held.values()) if (!isAgent) out += usd;
    return Math.max(0, next - out);
  }

  /** How many calls are out. */
  get count(): number {
    return this.held.size;
  }

  /** Room for a call: at once where there is some, else when a call under way has ended. Throws where there will be none. */
  take(call: Call): CallHold | Promise<CallHold> | undefined {
    if (this.of.left() === undefined) return undefined;
    if (call.cost.inputUsd === 0 && call.cost.outputTokenUsd === 0) return undefined;
    // Whoever came before goes first, but an agent never keeps the chat itself waiting.
    const isNext = call.isAgent
      ? this.waiting.length === 0
      : !this.waiting.some((one) => !one.call.isAgent);
    const room = isNext ? this.roomFor(call) : "wait";
    if (room instanceof Error) throw room;
    if (room !== "wait") return this.hold(call, room);
    return standingStill(async () => this.wait(call));
  }

  /** Lets those go that have room now: a call has ended, or the limit has changed. */
  look(): void {
    for (;;) {
      const [next] = this.waiting;
      if (next === undefined) return;
      const room = this.roomFor(next.call);
      if (room === "wait") return;
      this.waiting.shift();
      if (room instanceof Error) next.refuse(room);
      else next.go(room);
    }
  }

  private roomFor({ cost, isAgent }: Call): Room | "wait" | Error {
    const stopped = this.of.stopped();
    if (stopped !== undefined) return stopped;
    const left = this.of.left();
    if (left === undefined) return { usd: 0 };
    const isAlone = this.held.size === 0;
    if (!isAgent) {
      const usd = probably(cost);
      return isAlone || usd <= left - this.unsure + ROUNDING - this.heldUsd ? { usd } : "wait";
    }
    const all = left - this.unsure + ROUNDING - this.keptForChat(left);
    const free = all - this.heldUsd;
    if (cost.obeysLimit) {
      const outputTokens = answerIn(free, cost);
      if (outputTokens !== undefined)
        return { usd: cost.inputUsd + outputTokens * cost.outputTokenUsd, outputTokens };
      // What is used only grows: a call that does not fit into all that is left never will.
      return answerIn(all, cost) === undefined ? this.refused(cost) : "wait";
    }
    const usd = cost.inputUsd + cost.outputTokens * cost.outputTokenUsd;
    if (usd <= free) return { usd };
    if (all <= ROUNDING) return this.refused(cost);
    return isAlone ? { usd } : "wait";
  }

  private refused({ inputUsd, outputTokens, outputTokenUsd }: CallCost): Error {
    return this.of.refusal(
      inputUsd + Math.min(LEAST_OUTPUT, outputTokens) * outputTokenUsd,
      this.unsure,
    );
  }

  private hold(call: Call, { usd, outputTokens }: Room): CallHold {
    const { request, cost, isAgent } = call;
    const own = {};
    this.held.set(own, { usd, isAgent });
    if (!isAgent) this.own = [usd, ...this.own].slice(0, OWN_CALLS);
    return {
      request:
        outputTokens === undefined || outputTokens === request.maxOutputTokens
          ? request
          : carryProviderRequestMask(request, { ...request, maxOutputTokens: outputTokens }),
      over: (end) => {
        if (!this.held.delete(own)) return;
        if (isAgent && mayHaveBeenPaid(end, request)) {
          const used = (end.usage?.outputTokens ?? 0) + (end.usage?.reasoningTokens ?? 0);
          // A stream that broke off has often said what was sent, and never how much more it wrote.
          this.unsure +=
            end.usage?.inputTokens === undefined
              ? usd
              : Math.max(0, (outputTokens ?? cost.outputTokens) - used) * cost.outputTokenUsd;
        }
        this.look();
      },
    };
  }

  private async wait(call: Call): Promise<CallHold> {
    const { signal } = call.request;
    signal?.throwIfAborted();
    return new Promise<CallHold>((resolve, reject) => {
      const end = (): void => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", stop);
        this.waiting = this.waiting.filter((one) => one !== entry);
      };
      const stop = (): void => {
        end();
        reject(signal?.reason);
        this.look();
      };
      const entry: Waiting = {
        call,
        go: (room) => {
          end();
          resolve(this.hold(call, room));
        },
        refuse: (error) => {
          end();
          reject(error);
        },
      };
      const timer = setTimeout(() => {
        end();
        reject(this.refused(call.cost));
        this.look();
      }, LONGEST_WAIT_MS);
      timer.unref?.();
      signal?.addEventListener("abort", stop, { once: true });
      if (call.isAgent) this.waiting.push(entry);
      else {
        const agents = this.waiting.findIndex((one) => one.call.isAgent);
        this.waiting.splice(agents === -1 ? this.waiting.length : agents, 0, entry);
      }
    });
  }
}

/** The longest answer that `usd` pays for beside what is sent; undefined when that is too little for one. */
function answerIn(
  usd: number,
  { inputUsd, outputTokenUsd, outputTokens }: CallCost,
): number | undefined {
  const rest = usd - inputUsd;
  if (rest < 0) return undefined;
  const most = outputTokenUsd === 0 ? outputTokens : Math.floor(rest / outputTokenUsd);
  if (most < Math.min(LEAST_OUTPUT, outputTokens)) return undefined;
  return Math.min(outputTokens, most, Math.max(FULL_SHARE, Math.floor(most / 4)));
}

const probably = ({ inputUsd, outputTokenUsd, outputTokens }: CallCost): number =>
  inputUsd / BYTES_FOR_A_TOKEN + Math.min(outputTokens, FULL_SHARE) * outputTokenUsd;

/** Whether a call that did not come to its end can be on the bill all the same, with nobody saying what it used. */
function mayHaveBeenPaid(
  { completed, hasBegun, error }: CallEnd,
  { signal }: ModelRequest,
): boolean {
  if (completed) return false;
  if (hasBegun) return true;
  if (modelErrorHttpStatus(error) !== undefined || modelRequestDispatchState(error) === false)
    return false;
  return (
    signal?.aborted === true ||
    modelRequestDispatchState(error) !== undefined ||
    (error instanceof Error && error.name === "TimeoutError")
  );
}
