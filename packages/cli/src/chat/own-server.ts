import type { ModelProvider } from "@omega/core";
import { providerCredential } from "../connect/provider-credential.js";
import { ownServerHost } from "../connect/own-server-host.js";
import { vendorForBackend } from "../connect/vendor-metadata.js";
import { isNetworkError } from "./auth-error-hint.js";
import { isVendorBrownout } from "./durable-turn.js";
import { type EndedAccess, makerName } from "./ended-access.js";
import { chatProviderCatalogEntryForBackend } from "./provider-catalog.js";

/**
 * A server of the person's own: a proxy in ANTHROPIC_BASE_URL, or a provider that they added themselves. They chose who
 * reads their messages and who is paid, so when it does not answer, no other provider takes its place by itself.
 */

/** What `vendor` is called when its requests go to such a server: its host, or the name the person gave it. */
export function ownServerName(
  vendor: string,
  provider: ModelProvider | undefined,
  env: NodeJS.ProcessEnv,
): string | undefined {
  const sent = providerCredential(provider);
  const known = vendorForBackend(vendor);
  if (known === undefined)
    return vendor === "" || BUILT_IN.has(vendor) || chatProviderCatalogEntryForBackend(vendor)
      ? undefined
      : vendor;
  return ownServerHost(known, sent?.authMode === "oauth", env, sent?.meta);
}

/** The names of a chat that no person added. */
const BUILT_IN: ReadonlySet<string> = new Set(["echo", "gateway"]);

/**
 * What a failed request says about `vendor`, or about the server `name` that is asked in its place: undefined when it did
 * answer and refused the request itself.
 */
export function noAnswerFrom(
  error: unknown,
  vendor: string,
  name: string | undefined,
): EndedAccess | undefined {
  const text = error instanceof Error ? error.message : String(error);
  const who = name === undefined ? makerName(vendor) : `Your server ${name}`;
  const says = (what: string): EndedAccess => ({
    vendor,
    why: "no answer",
    sentence: `${who} ${what}.`,
    short: `${name ?? makerName(vendor)} ${what}`,
  });
  // What core says of an answer with status 200 that is none (model-stream-integrity.ts).
  if (text.includes("sent a web page instead of an answer"))
    return {
      vendor,
      why: "no answer",
      sentence: `A web page answered in the place of ${name === undefined ? makerName(vendor) : `your server ${name}`}. Often that is the sign-in page of a WiFi or a company: open any web page in your browser to see it.`,
      short: "a web page answered",
    };
  if (text.includes("sent an answer with nothing in it")) return says("sent an empty answer");
  if (text.includes("model provider's answer is not valid JSON"))
    return says("sent an answer that Omega cannot read");
  if (!isVendorBrownout(error) && !isNetworkError(text)) return undefined;
  const status = /\bfailed: ([45]\d\d)\b/u.exec(text)?.[1];
  // A 503 alone says only that it does not work: at Ollama, that the model has stopped.
  if (/^(?:429|529)$/u.test(status ?? "") || /\boverloaded\b|rate.?limit|too many requests/iu.test(text))
    return says("has too many requests right now");
  return status === undefined ? says("does not answer") : says(`has trouble right now (error ${status})`);
}
