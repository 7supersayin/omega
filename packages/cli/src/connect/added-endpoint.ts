/** Which server of the person's own a provider sends to. Such a provider has no route, and two servers can have a model of one name. */
import type { ModelProvider } from "@omega/core";

const endpoints = new WeakMap<ModelProvider, string>();

/** Notes the name that the person gave the server, and returns `provider`. */
export function noteAddedEndpoint(name: string, provider: ModelProvider): ModelProvider {
  endpoints.set(provider, name);
  return provider;
}

export const addedEndpointOf = (provider: ModelProvider): string | undefined =>
  endpoints.get(provider);
