/**
 * Whether a word is an address, where the name of a company, a message or a key is expected. Light: the first screen of the chat asks it.
 */
const LOOPBACK = /^(?:localhost|127(?:\.\d{1,3}){3}|\[::1\])$/iu;

/** An address with `http://` or `https://`, or one on this computer without it. */
export const isServiceAddress = (word: string): boolean =>
  /^https?:\/\/[^\s/]+\S*$/iu.test(word) ||
  /^(?:localhost|127(?:\.\d{1,3}){3}|\[::1\])(?::\d+)(?:\/\S*)?$/iu.test(word);

/**
 * Whether text that came in one go is the address of a model server, and not one of a page: it is on this computer, names a port, or ends
 * as such addresses do. An address with a name, a password or a `?` may hold a key and is none.
 */
export function isServerAddress(text: string): boolean {
  const word = text.trim();
  if (!isServiceAddress(word)) return false;
  const whole = /^https?:/iu.test(word) ? word : `http://${word}`;
  if (!URL.canParse(whole)) return false;
  const { hostname, port, pathname, username, password, search, hash } = new URL(whole);
  if (`${username}${password}${search}${hash}` !== "") return false;
  return (
    LOOPBACK.test(hostname) ||
    port !== "" ||
    /\/v\d[^/]*(?:\/(?:chat\/completions|messages|models|responses))?\/*$|\/(?:openai|anthropic)\/*$/iu.test(pathname)
  );
}
