/**
 * Leaf helpers `models.ts` and `model-route-description.ts` share with the `ollama:`/`vertex:` routes.
 * This file imports only `published-names.ts`, a generated file that imports nothing, so it cannot close a module cycle.
 */
import { OMEGA_PUBLISHED_DOCS_URL } from "./published-names.js";

/** The server root `OLLAMA_HOST` names: Ollama's own variable, with or without a scheme. */
export const OLLAMA_DEFAULT_BASE_URL = "http://localhost:11434";

/**
 * Reads `OLLAMA_HOST` the way Ollama's own client does (`Host` and `ConnectableHost` in its envconfig/config.go): the scheme
 * defaults to http and the port to 11434 (https defaults to 443), a port that is none counts as not given, and no host,
 * `0.0.0.0` or `[::]`, which is how the server is told to listen, means this machine. `:11500`, `::1`, `localhost`, `host:port`
 * and full URLs all work, also in quotes; a path is kept. One thing is Omega's own: `http://` without a port means 11434 here,
 * where Ollama takes 80.
 */
export function ollamaHostUrl(written: string): string {
  const host = withWholePlace(written.trim().replace(/^["']+|["']+$/g, "").trim());
  if (host === "ollama.com") return "https://ollama.com";
  const hasScheme = /^https?:\/\//i.test(host);
  let url: URL;
  try {
    url = new URL(hasScheme ? host : `http://${host}`);
  } catch {
    return hasScheme ? host : `http://${host}`;
  }
  const explicitPort = /^(?:https?:\/\/)?(?:\[[^\]]*\]|[^/:]*):\d+/i.test(host);
  if (url.hostname === "0.0.0.0") url.hostname = "127.0.0.1";
  if (url.hostname === "[::]") url.hostname = "[::1]";
  if (!explicitPort && !(hasScheme && url.protocol === "https:")) url.port = "11434";
  return url.toString().replace(/\/+$/, "");
}

/** `host` with a place that a URL can hold. One that begins with `/`, has a name and a password, or anything else in it, stays as it is written. */
function withWholePlace(host: string): string {
  if (/[@?#\\\s]|^(?:https?:\/\/)?\//i.test(host)) return host;
  const [, scheme = "", place = "", rest = ""] = /^(https?:\/\/)?([^/]*)([^]*)$/i.exec(host) ?? [];
  // One colon is that of the port. An address of IPv6 has more, and stands in brackets when a port follows.
  const [, before, port] = /^(\[[^\]]*\]|[^:[\]]*):([^:]*)$/.exec(place) ?? [];
  const name = before ?? (place.includes(":") && !place.startsWith("[") ? `[${place}]` : place);
  const isPort = port !== undefined && /^\d{1,5}$/.test(port) && Number(port) <= 65_535;
  return `${scheme}${name === "" ? "127.0.0.1" : name}${isPort ? `:${port}` : ""}${rest}`;
}

/**
 * Where a user reads about provider keys: the troubleshooting page on the unified published docs site.
 */
export const MODEL_KEY_DOCS = `${OMEGA_PUBLISHED_DOCS_URL}docs/omega/help/troubleshooting/models-and-keys`;
/** The page's section for a call that sent no key, the same for every vendor. */
export const MODEL_KEY_MISSING_DOCS = `${MODEL_KEY_DOCS}#no-api-key`;
/** The page's section for a key the vendor refused. */
export const MODEL_KEY_REFUSED_DOCS = `${MODEL_KEY_DOCS}#the-model-provider-refused-the-key-401-or-403`;

const keyVariables = (keyEnv: readonly string[]): string => keyEnv.join(" or ");

/** The sentence for a call that sent no key: the vendor, the variable to set and where to read more. */
export function missingKeyMessage(vendor: string, keyEnv: readonly string[]): string {
  return `No API key for ${vendor}. Set ${keyVariables(keyEnv)} and run again. See ${MODEL_KEY_MISSING_DOCS}.`;
}

/**
 * The sentence for a 401 or 403 on a call that sent a key: the vendor's name, the status and the vendor's own reason
 * (already masked and shortened by the caller), the variable to set and where to read more. The key itself is not in it.
 */
export function refusedKeyMessage(vendorName: string, status: number, reason: string | undefined, keyEnv: readonly string[]): string {
  const detail = reason !== undefined && reason !== "" ? `${status}: ${reason}` : String(status);
  return `${vendorName} refused the key (${detail}). Set ${keyVariables(keyEnv)} to a valid key and run again. See ${MODEL_KEY_REFUSED_DOCS}.`;
}
