/**
 * Where a local Ollama answers. `--backend ollama` (connect/backend.ts) and `--model ollama/<model>`
 * (providers/resolve-selection.ts) both read it here, so the two spellings reach the same server: the second
 * used to ignore OLLAMA_HOST and call localhost:11434. A leaf module, so neither import closes a cycle.
 */

/** The address Ollama listens on when OLLAMA_HOST is unset. */
export const OLLAMA_LOCAL_BASE_URL = "http://localhost:11434/v1";

/** Where a server listens on every address. No client can go there, and it means this computer. */
const EVERY_ADDRESS: Readonly<Record<string, string>> = { "": "127.0.0.1", "0.0.0.0": "127.0.0.1", "::": "[::1]" };

/**
 * The chat-completions root that `OLLAMA_HOST` names, or undefined when the variable is unset or blank. Ollama reads the same variable
 * for its server and for its own client, so it is read here as there (`Host` and `ConnectableHost` in its envconfig/config.go): without
 * a scheme the port is 11434 unless one stands there, with `http://` or `https://` it is that of the scheme. People set `0.0.0.0` to let
 * other computers in. A path is kept, with or without `/v1`.
 *
 * An address with more in it than a place and a path stays as it is written: in `https://ann:word@gpu-box` the part before the colon is no
 * computer, and a chat with a saved key would go there. No request can be made from such an address, and the chat says so.
 */
export function ollamaHostBaseUrl(env: NodeJS.ProcessEnv): string | undefined {
  const configured = env.OLLAMA_HOST?.trim().replace(/^["']+|["']+$/g, "").trim();
  if (configured === undefined || configured === "") return undefined;
  if (configured === "ollama.com") return "https://ollama.com/v1";
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(configured)?.[1];
  const rest = scheme === undefined ? configured : configured.slice(scheme.length + 3);
  if (/[@?#\\\s]/.test(rest) || rest.startsWith("/")) return withVersion(`${scheme === undefined ? "http://" : ""}${withoutTrailingSlashes(configured)}`);
  const place = rest.split("/", 1)[0]!;
  const path = withoutTrailingSlashes(rest.slice(place.length));
  // One colon is that of the port; an address of IPv6 has more, and stands in brackets when a port follows.
  const [, inBrackets, name, port] = /^(?:\[([^\]]*)\]|([^:]*)):([^:]*)$/.exec(place) ?? [];
  const host = inBrackets ?? name ?? place.replace(/^\[|\]$/g, "");
  const isPort = port !== undefined && /^\d{1,5}$/.test(port) && Number(port) <= 65_535;
  const shown = EVERY_ADDRESS[host] ?? (host.includes(":") ? `[${host}]` : host);
  return withVersion(`${scheme ?? "http"}://${shown}${isPort ? `:${port}` : scheme === undefined ? ":11434" : ""}${path}`);
}

// Imported last (hoisted) so the lines above keep their numbers. edge-runs.ts imports nothing, so this stays a leaf.
import { withoutTrailingSlashes } from "../edge-runs.js";

const withVersion = (root: string): string => (root.endsWith("/v1") ? root : `${root}/v1`);
