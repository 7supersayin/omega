/**
 * Where a service-account key file gets its tokens (`token_uri`): one concern. Google writes its own address there, and a
 * company can have a token service of its own. Omega signs a request with the key and sends it to that address.
 *
 * The same file stands in the command line, so that it is no public export; google-token-address.test.ts of Studio holds
 * the two together.
 */
const GOOGLE_TOKEN_HOSTS: readonly string[] = [
  "oauth2.googleapis.com",
  // Older key files.
  "accounts.google.com",
  "www.googleapis.com",
];

/** A web address without a name and password in it, or undefined. */
export function webAddress(value: unknown): URL | undefined {
  if (typeof value !== "string") return undefined;
  try {
    const address = new URL(value);
    const plain = address.username === "" && address.password === "";
    return plain && /^https?:$/.test(address.protocol) ? address : undefined;
  } catch {
    return undefined; // no address at all
  }
}

/** Whether the tokens come from Google, or from a stand-in on this machine. A file that names no address gets them from Google. */
export function isGooglesOrHere(tokenUri: unknown): boolean {
  if (tokenUri === undefined || tokenUri === null) return true;
  const address = webAddress(tokenUri);
  if (address === undefined) return false;
  if (/^(?:localhost|127(?:\.\d{1,3}){3}|\[::1\])$/.test(address.hostname)) return true;
  return (
    address.protocol === "https:" &&
    address.port === "" &&
    GOOGLE_TOKEN_HOSTS.includes(address.hostname)
  );
}

/** One line for the person whose key file it is, when its tokens come from anywhere else. */
export function tokenServiceLine(tokenUri: unknown): string | undefined {
  const address = isGooglesOrHere(tokenUri) ? undefined : webAddress(tokenUri);
  if (address === undefined) return undefined;
  const from = address.protocol === "https:" ? address.host : address.origin;
  return `The Vertex AI key file gets its tokens from ${from}.`;
}
