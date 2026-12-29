// The service tier that served a model call (OpenAI's `service_tier`): one concern, pure. Only the worker sees the
// provider's answer, and the server prices the call (priced-event.ts), so the worker marks the call with the tier its
// answer names. As with a model that runs on this machine (local-model.ts), the server takes the mark off before
// anything is stored, streamed or shown.

import type { StudioModelCall } from "@omega/studio-protocol";

const SERVED_TIER = "studioServedTier";

const own = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null && Object.hasOwn(value, key)
    ? (value as Record<string, unknown>)[key]
    : undefined;

/** The call, marked with the tier the provider's answer says served it; as it is when the answer names none. */
export function markedServedTier(call: StudioModelCall, response: object): StudioModelCall {
  const tier = own(own(response, "raw"), "service_tier");
  return typeof tier === "string" && tier !== ""
    ? ({ ...call, [SERVED_TIER]: tier } as StudioModelCall)
    : call;
}

/** The call without its mark, and the tier it named. */
export function takeServedTier(call: StudioModelCall): {
  readonly call: StudioModelCall;
  readonly serviceTier: string | undefined;
} {
  if (!Object.hasOwn(call, SERVED_TIER)) return { call, serviceTier: undefined };
  const { [SERVED_TIER]: tier, ...rest } = call as StudioModelCall & {
    readonly [SERVED_TIER]?: unknown;
  };
  return {
    call: rest as StudioModelCall,
    serviceTier: typeof tier === "string" ? tier : undefined,
  };
}
