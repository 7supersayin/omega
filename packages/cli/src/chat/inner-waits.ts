/**
 * Tells of the waits of a model call that nobody would see: those of a provider that keeps a retry of its own inside, such
 * as a gateway, and those of a command without a chat. Without it a call would look busy for as long as a rate limit is
 * waited out. Every command loads this file at its start, so what only a waiting call needs is loaded then.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import {
  carryModelProviderDefaults,
  linkWrappedProviderForDetection,
  type ModelProvider,
  type ModelRetryInfo,
  type ModelRetryOptions,
} from "@omega/core";
import { readWithin } from "./model-call-account.js";

type WaitCallbacks = Required<Pick<ModelRetryOptions, "onRetry" | "onRetryResume">>;
const innerWaits = new AsyncLocalStorage<WaitCallbacks>();

/** The refusal whose wait begins now: the retry layer tells it and waits in the same breath. */
let told: ModelRetryInfo | undefined;
type HoldsBack = (error: unknown) => Promise<void> | undefined;
const holdsBack = new AsyncLocalStorage<HoldsBack>();

/** Runs a step of a call whose next try, after a refusal inside the provider, goes out when `again` says so. */
export const holdingBack = <T>(again: HoldsBack, step: () => T): T => holdsBack.run(again, step);

/** The wait between two tries of a retry inside a provider: so long, or until {@link holdingBack} lets it go. */
export function waitBetweenTries(ms: number, requestSignal?: AbortSignal): Promise<void> {
  const refusal = told;
  told = undefined;
  const again = refusal === undefined ? undefined : holdsBack.getStore()?.(refusal.error);
  if (again !== undefined) return again;
  // Core passes the caller's request signal as the second sleep argument.
  // Keep the refusal signal when present, and use that direct signal for the
  // ordinary retry path so shutdown aborts a pending Retry-After wait.
  const signal = refusal?.request.signal ?? requestSignal;
  return new Promise((resolve) => {
    const timer = setTimeout(over, ms);
    function over(): void {
      clearTimeout(timer);
      signal?.removeEventListener("abort", over);
      resolve();
    }
    signal?.addEventListener("abort", over, { once: true });
  });
}

/** For the retry inside: tells its waits to the chat or command whose call it is. */
export const tellChatOfWaits: WaitCallbacks = {
  onRetry: (info) => {
    told = info;
    innerWaits.getStore()?.onRetry(info);
  },
  onRetryResume: (info) => innerWaits.getStore()?.onRetryResume(info),
};

/**
 * `provider`, with the waits inside it told to `callbacks`. Which of them are worth a line is the listener's to say: the
 * others are short. It must be a wrapper the caller owns, because its methods are replaced; {@link ownCopyOf} makes one.
 */
export function hearInnerWaits(
  provider: ModelProvider,
  callbacks: Pick<ModelRetryOptions, "onRetry" | "onRetryResume">,
): ModelProvider {
  const { generate, stream } = provider;
  const heard: WaitCallbacks = {
    onRetry: (info) => callbacks.onRetry?.(info),
    onRetryResume: (info) => callbacks.onRetryResume?.(info),
  };
  const within = <T>(step: () => T): T => innerWaits.run(heard, step);
  provider.generate = (request) => within(() => generate.call(provider, request));
  if (stream !== undefined)
    provider.stream = (request) => readWithin(within, () => stream.call(provider, request));
  return provider;
}

/** A provider with all that `provider` has, whose methods the caller may replace: the given one can be frozen, and others use it. */
export function ownCopyOf(provider: ModelProvider): ModelProvider {
  const method = (value: unknown): PropertyDescriptor => ({
    value,
    writable: true,
    enumerable: true,
    configurable: true,
  });
  const { stream } = provider;
  const copy = Object.create(Object.getPrototypeOf(provider) as object | null, {
    ...Object.getOwnPropertyDescriptors(provider),
    generate: method((request: Parameters<ModelProvider["generate"]>[0]) =>
      provider.generate(request),
    ),
    ...(stream === undefined
      ? {}
      : {
          stream: method((request: Parameters<typeof stream>[0]) => stream.call(provider, request)),
        }),
  }) as ModelProvider;
  carryModelProviderDefaults(provider, copy);
  return linkWrappedProviderForDetection(copy, provider);
}

const toStderr = (text: string): unknown => process.stderr.write(text);
/** Until when the last line of each writer holds: a call can wait in the retry layer and in the line of the pace, and that is one wait. */
const quietUntil = new WeakMap<(text: string) => unknown, number>();

/**
 * For commands that have no chat to show it in: tells on stderr how long a call waits for a limit or an overload of the
 * provider to pass. However many calls wait at once, one line stands until its own wait is over.
 */
export function sayProviderPause(
  write: (text: string) => unknown = toStderr,
): NonNullable<ModelRetryOptions["onRetry"]> {
  return ({ error, delayMs }) => {
    const now = Date.now();
    void Promise.all([import("./turn-retry-reason.js"), import("./asked-wait.js")]).then(
      ([{ providerPause }, { waitInWords }]) => {
        const pause = providerPause(error);
        if (pause === undefined || now < (quietUntil.get(write) ?? 0)) return;
        quietUntil.set(write, now + delayMs);
        write(`omega: ${pause}; trying again in ${waitInWords(delayMs)}.\n`);
      },
      () => undefined, // the call waits without the line
    );
  };
}

/** The same for the line in which the helpers of a chat stand (provider-pace.ts): there a call goes out every moment. */
export function sayLongPause(say = sayProviderPause()): NonNullable<ModelRetryOptions["onRetry"]> {
  return (info) => {
    if (info.delayMs >= 2_000) say(info);
  };
}
