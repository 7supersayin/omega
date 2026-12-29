/** The address of a server that `omega runs` and the chat talk to. In a file of its own, so that no chat start waits for the code of `omega runs`. */
import { isIP } from "node:net";
import { credentialOriginUrl } from "./store-environment.js";

export class UsageError extends Error {}

export function serverUrl(raw: string): URL {
  const refuse = () =>
    new UsageError(
      "Server must be an unambiguous HTTPS URL (HTTP only on loopback), without credentials, query or fragment.",
    );
  let url: URL;
  try {
    url = credentialOriginUrl(raw, true);
  } catch {
    throw refuse();
  }
  const authority = raw.slice(raw.indexOf("://") + 3).split("/")[0]!;
  if (authority.toLowerCase() !== url.host.toLowerCase()) throw refuse();
  const loopback =
    url.hostname === "localhost" ||
    url.hostname === "[::1]" ||
    (isIP(url.hostname) === 4 && url.hostname.startsWith("127."));
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) throw refuse();
  return url;
}
