/**
 * Whether the pictures of a tool go to a model behind an address of the person's own: a gateway of a company, a proxy, a
 * local server. Such a server says nothing about it, so the model's name decides, as in `gatewayModel` of the SDK. On Chat
 * Completions they need a message of their own. A server that refuses one is asked once more without it.
 */
import { gatewayRouteReadsImages } from "@omega/core";

export function toolPictures(
  model: string,
  env: Readonly<Record<string, string | undefined>>,
): { readonly toolResultImageBridge?: "user-message" } {
  return env["OMEGA_TOOL_RESULT_IMAGES"] !== "off" && gatewayRouteReadsImages(model)
    ? { toolResultImageBridge: "user-message" }
    : {};
}
