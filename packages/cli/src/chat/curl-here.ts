/**
 * `curl` that only reads from an address on this computer, as a rule from the server of the project. The list is closed: an
 * option or an address that does not stand here is asked about each time, as before.
 */
import { regExpTest } from "../own-fields.js";
import type { CardYes } from "./types.js";

/**
 * The name of the yes: `curl to localhost:3000`. It is for one port, because another one of this computer can lead elsewhere,
 * through a tunnel or a proxy.
 */
const NAME = "curl to ";
export const isYesToThisComputer = (name: string): boolean => name.startsWith(NAME);

/** No name and password, no backslash and no `#`: programs do not agree on which host stands there then. */
const ADDRESS =
  /^(?:(https?):\/\/)?(localhost|127(?:\.\d{1,3}){3}|\[::1\])(?::(\d{1,5}))?(?:[/?][^\s@\\#]*)?$/iu;
/**
 * The shell puts the names of files in the place of an unquoted `?`, `*` or `[`, and makes several words of one. Behind the
 * slash that is harmless: each of them begins with the same host.
 */
const HOST_IS_FIXED = /^(?:https?:\/\/)?(?:localhost|127(?:\.\d{1,3}){3})(?::\d{1,5})?\//iu;

/** `localhost:3000`, the same for `127.0.0.1:3000` and `[::1]:3000`; undefined for every other address. */
function portOf({ text, pattern }: Word): string | undefined {
  const address = pattern === true && !regExpTest(HOST_IS_FIXED, text) ? null : ADDRESS.exec(text);
  if (address === null) return undefined;
  const [, scheme = "http", host = "", port] = address;
  const isUsual = regExpTest(/^(?:localhost|127\.0\.0\.1|\[::1\])$/iu, host);
  return `${isUsual ? "localhost" : host}:${Number(port ?? (scheme.toLowerCase() === "https" ? 443 : 80))}`;
}

interface Word {
  readonly text: string;
  readonly quoted?: boolean;
  /** An unquoted `*`, `?` or `[` stands in it. */
  readonly pattern?: boolean;
}

const PLAIN_LETTERS = "[sSfiIv]";
const PLAIN = new RegExp(`^-${PLAIN_LETTERS}+$`, "u");
const PLAIN_WORDS: ReadonlySet<string> = new Set([
  "--silent",
  "--show-error",
  "--fail",
  "--fail-with-body",
  "--include",
  "--head",
  "--verbose",
  "--compressed",
  "--no-progress-meter",
  "--retry-connrefused",
  "-4",
  "-6",
]);

const SECONDS = /^\d{1,4}(?:\.\d{1,3})?$/u;
/** What curl prints about the answer. Its own words for a file (`%output{…}`, `@file`) are not among them. */
const PRINTS =
  /^(?:%\{(?:http_code|response_code|time_total|time_connect|size_download|content_type|num_redirects)\}|\\n|[\w :.,=-])*$/u;
/** The options with a value, by their long name, and the values that change nothing. */
const VALUES: ReadonlyMap<string, RegExp> = new Map([
  ["--max-time", SECONDS],
  ["--connect-timeout", SECONDS],
  ["--retry", SECONDS],
  ["--retry-delay", SECONDS],
  ["--retry-max-time", SECONDS],
  ["--output", /^\/dev\/null$/u],
  ["--write-out", PRINTS],
  ["--request", /^(?:GET|HEAD)$/u],
  ["--header", /^accept: ?[\w/*+;=., -]{1,100}$/iu],
]);
const LETTERS: ReadonlyMap<string, string> = new Map([
  ["m", "--max-time"],
  ["o", "--output"],
  ["w", "--write-out"],
  ["X", "--request"],
  ["H", "--header"],
]);
/** `-so /dev/null`, `-m5`: the last letter takes the rest of the word, or the next one. */
const CLUSTER = new RegExp(`^-${PLAIN_LETTERS}*([mowXH])(.*)$`, "u");

const allowed = (option: string | undefined, value: string | undefined): boolean => {
  const values = option === undefined ? undefined : VALUES.get(option);
  return values !== undefined && value !== undefined && regExpTest(values, value);
};

/** The name of the yes for a `curl` that reads from one port of this computer and does nothing else; undefined for any other line. */
export function curlHere(words: readonly Word[]): string | undefined {
  const [program, ...rest] = words;
  if (program?.text !== "curl" || program.quoted === true) return undefined;
  // Any other word with such a sign can become several, and curl takes the second one for an address.
  if (rest.some((word) => word.pattern === true && portOf(word) === undefined)) return undefined;
  const ports = new Set<string>();
  for (let at = 0; at < rest.length; at += 1) {
    const port = portOf(rest[at]!);
    if (port !== undefined) {
      ports.add(port);
      continue;
    }
    const word = rest[at]!.text;
    if (PLAIN_WORDS.has(word) || regExpTest(PLAIN, word)) continue;
    const joined = /^(--[a-z-]+)=(.*)$/u.exec(word);
    if (joined !== null) {
      if (!allowed(joined[1], joined[2])) return undefined;
      continue;
    }
    const cluster = CLUSTER.exec(word);
    const option = cluster === null ? word : LETTERS.get(cluster[1]!);
    const value = cluster !== null && cluster[2] !== "" ? cluster[2] : rest[(at += 1)]?.text;
    if (!allowed(option, value)) return undefined;
  }
  const [port] = ports;
  return ports.size === 1 ? `${NAME}${port!}` : undefined;
}

/** The words of the card for a yes to it. */
export const yesToThisComputer = (name: string): Pick<CardYes, "again" | "brief" | "note"> => ({
  again: `don't ask again for ${name} until you close Omega`,
  brief: name,
  note: `Covered: ${name} that only reads, any page there. Sending something, saving it in a file, another port and every other address still ask each time.`,
});
