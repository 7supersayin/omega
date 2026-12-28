/**
 * A model call that did not reach a server of the person's own: a provider they added, a proxy in the place of a
 * vendor, or any address on this computer. "Check the network connection" is the wrong repair there, so the failure names
 * the address, what happened to the connection, and the server to look at.
 */
import type { ModelProvider } from "@omega/core";
import { VENDOR_PROFILES } from "../connect/backend.js";
import { connectionFailure, isAddressHere } from "../model-network-error.js";
import { ownField } from "../own-fields.js";
import { isTlsCertificateVerificationError, moreTimeSetting } from "./auth-error-hint.js";
import { connectedAddresses } from "./custom-providers/connected-address.js";
import { isHeldOpen } from "./held-open-words.js";
import {
  buildOneShotTurnFailure,
  classifyOneShotTurnFailure,
  type OneShotTurnFailure,
  type OneShotTurnFailureInput,
} from "./one-shot-turn-failure.js";
import { ownServerName } from "./own-server.js";
import { chatProviderCatalogEntryForBackend } from "./provider-catalog.js";

export interface OwnEndpoint {
  /** What the person calls it: the provider they added, or the vendor whose place it takes. */
  readonly name: string;
  /** Host and port only: the path and the user part of an address can hold a secret. */
  readonly address?: string;
}

/** The server of the person's own that `vendor` stands for in this chat; undefined when the vendor itself is asked. */
export function ownEndpointInUse(
  vendor: string,
  provider: ModelProvider | undefined,
  env: NodeJS.ProcessEnv,
): OwnEndpoint | undefined {
  const server = ownServerName(vendor, provider, env);
  if (server === undefined) return undefined;
  if (server !== vendor) return { name: vendor, address: server };
  const connected = connectedAddresses(vendor).at(-1);
  const address = connected !== undefined && URL.canParse(connected) ? new URL(connected).host : "";
  return { name: vendor, ...(address === "" ? {} : { address }) };
}

const CLOSED: ReadonlySet<string> = new Set(["ECONNRESET", "EPIPE", "UND_ERR_SOCKET"]);
const UNNAMED: ReadonlySet<string> = new Set(["ENOTFOUND", "EAI_AGAIN"]);
const TIMED_OUT: ReadonlySet<string> = new Set(["ETIMEDOUT", "UND_ERR_CONNECT_TIMEOUT"]);

/** What happened to the connection to `address`, with the code of the system. Undefined without a code. */
function whatHappened(code: string | undefined, address: string | undefined): string | undefined {
  if (code === undefined) return undefined;
  const at = address ?? "the server";
  if (code === "ECONNREFUSED")
    return address !== undefined && isAddressHere(address)
      ? `nothing is listening at ${address} (connection refused)`
      : `${at} refused the connection (${code})`;
  if (CLOSED.has(code)) return `${at} closed the connection before it answered (${code})`;
  if (UNNAMED.has(code)) return `the name of ${at} did not resolve (${code})`;
  if (TIMED_OUT.has(code)) return `the connection to ${at} timed out (${code})`;
  return `there is no route to ${at} (${code})`;
}

export interface EndpointTrouble {
  /** Address and cause; undefined when the error says neither. */
  readonly what?: string;
  /** What to look at, without a full stop, so that the caller can say what comes after it. */
  readonly look: string;
}

/** Undefined for a failure that is none of the connection, and for a vendor on the internet. */
export function endpointTrouble(
  message: string,
  error: unknown,
  endpoint: OwnEndpoint | undefined,
): EndpointTrouble | undefined {
  if (classifyOneShotTurnFailure(message) !== "unreachable") return undefined;
  // Both have a fix of their own: more time, or the certificate.
  if (isHeldOpen(message) || moreTimeSetting(message) !== undefined) return undefined;
  if (isTlsCertificateVerificationError(error)) return undefined;
  const failure = connectionFailure(error);
  // Where the connection really failed comes first: with a proxy in use that is the proxy.
  const failedAt = failure?.address;
  const isHere = failedAt !== undefined && isAddressHere(failedAt);
  if (endpoint === undefined && !isHere) return undefined;
  const code = failure?.code;
  const address =
    code === "ECONNREFUSED" ? (failedAt ?? endpoint?.address) : (endpoint?.address ?? failedAt);
  const name = endpoint?.name ?? "The server";
  const who = address === undefined ? name : `${name} at ${address}`;
  const what = whatHappened(code, address);
  const look =
    code === "ECONNREFUSED"
      ? `${who} refused the connection. Start the server there, or correct its address`
      : code !== undefined && CLOSED.has(code)
        ? `${who} closed the connection. Check that the server is still running`
        : `Omega could not reach ${endpoint === undefined ? who.replace("The", "the") : who}. Check that the server is running and that its address is right`;
  return { ...(what === undefined ? {} : { what }), look };
}

/** `detail` with address and cause behind the words of the error, which scripts look for. */
export function withWhat(detail: string, trouble: EndpointTrouble | undefined): string {
  const what = trouble?.what;
  return what === undefined || detail.includes(what) ? detail : `${detail}: ${what}`;
}

/** {@link buildOneShotTurnFailure}, with the words for a server of the person's own where one did not answer. */
export function buildEndpointTurnFailure(input: OneShotTurnFailureInput): OneShotTurnFailure {
  const failure = buildOneShotTurnFailure(input);
  const { kind, detail } = failure.cause;
  if (kind !== "unreachable" && kind !== "connection-dropped") return failure;
  const trouble = endpointTrouble(input.message, input.error, ownField(input, "endpoint"));
  if (trouble === undefined) return failure;
  const vendor = chatProviderCatalogEntryForBackend(input.backend)?.vendor;
  // Ollama and LM Studio have a better one: the command that starts them.
  const keepsFix = vendor !== undefined && VENDOR_PROFILES[vendor].keyless === true;
  const fix =
    kind === "connection-dropped"
      ? `${trouble.look}. ${failure.fix}`
      : keepsFix
        ? failure.fix
        : `${trouble.look}, then run this command again.`;
  return { ...failure, cause: { kind, detail: withWhat(detail, trouble) }, fix };
}
