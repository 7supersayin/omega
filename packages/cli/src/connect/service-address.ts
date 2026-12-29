/**
 * Whether a word is an address, where the name of a company, a message or a key is expected. Light: the first screen of the chat asks it.
 */
import { regExpReplace } from "../own-fields.js";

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
    /\/v\d[^/]*(?:\/(?:chat\/completions|messages|models|responses))?\/*$|\/(?:openai|anthropic)\/*$/iu.test(
      pathname,
    )
  );
}

/**
 * An address as it is shown: without a name, a password, and what follows a `?` or `#`, which can hold a key. One with none of these stays
 * as it was typed. Of a word that cannot be read as an address nothing is shown.
 */
export function shownAddress(address: string): string {
  const word = address.trim();
  const hasScheme = /^[a-z][a-z\d+.-]*:\/\//iu.test(word);
  const whole = hasScheme ? word : `http://${word}`;
  if (!URL.canParse(whole)) return "";
  const { protocol, host, pathname, username, password } = new URL(whole);
  if (`${username}${password}` === "" && !/[?#]/u.test(word)) return word;
  return `${hasScheme ? `${protocol}//` : ""}${host}${pathname.replace(/\/+$/u, "")}`;
}

/** The same while it is typed into its field: the parts that are not shown stand there as dots. */
export const maskedAddress = (typed: string): string =>
  regExpReplace(
    regExpReplace(typed, /^([a-z][a-z\d+.-]*:\/\/)?\S*@/iu, "$1•••@"),
    /([?#])\S+/u,
    "$1•••",
  );

const ADDRESS_IN_LINE =
  /(^|[\s"'`]|\s--[a-z-]+=)((?:https?:\/\/|(?:localhost|127(?:\.\d{1,3}){3}|\[::1\]):\d)[^\s"'`]*)/giu;

/** A line with each address in it as {@link shownAddress} shows it. */
export const withShownAddresses = (line: string): string =>
  line.replace(
    ADDRESS_IN_LINE,
    (_, before: string, address: string) => `${before}${shownAddress(address)}`,
  );

/** A command that connects a server, with the address alone: so it is shown, kept for the next time and run. Any other line stays as it is. */
export function shownCommand(line: string): string {
  if (!/^\/(?:login|auth|providers?)\s/iu.test(line)) return line;
  // The first word is meant as the address, also without `https://`.
  const named = line.replace(
    /^(\/(?:login|providers?\s+add)\s+)([^\s-]\S*)/iu,
    (whole, command: string, word: string) =>
      /[?#@]/u.test(word) ? `${command}${shownAddress(word)}` : whole,
  );
  return withShownAddresses(named).trimEnd();
}

/** Said when {@link shownCommand} left something out. */
export const ONLY_THE_ADDRESS =
  "Only the address itself is used: a name, a password and what follows a ? are left out. The key is asked for on its own.";
