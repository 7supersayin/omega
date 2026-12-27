/** What keeps a long chat small in the memory. */
import { setFlagsFromString } from "node:v8";
import { regExpTest } from "../../own-fields.js";

const SETTINGS: readonly (readonly [name: string, value: string])[] = [
  /*
   * The heap may grow by this much of what is really in use before it is cleaned as a whole again. Node lets it grow to four times
   * that: a chat that needs 250 MB then holds a gigabyte. The cleaning runs beside the chat, and most of it on other threads.
   */
  ["--heap-growing-percent", "25"],
  /*
   * After some 250 turns Node made faster code of the one function that is the whole screen, thousands of lines long. That took
   * 480 MB at once, and most of it stayed. Until then a chat runs without that code, so it goes on without. All other functions
   * still get theirs.
   */
  ["--maglev-filter", "-ChatApp"],
];
/** The versions of Node that are known to have them. Another one would print a warning into the chat. */
const FIRST_NODE = 22;
const LAST_NODE = 26;

/** Keeps the memory of this process near to what it needs. Whoever gave Node such a setting of their own keeps that. */
export function keepMemorySmall(
  set: (flag: string) => void = setFlagsFromString,
  {
    version = process.versions.node,
    flags = [...process.execArgv, process.env["NODE_OPTIONS"] ?? ""],
  }: { readonly version?: string; readonly flags?: readonly string[] } = {},
): void {
  const major = Number.parseInt(version, 10);
  if (!(major >= FIRST_NODE && major <= LAST_NODE)) return;
  const given = flags.join(" ").replaceAll("_", "-");
  for (const [name, value] of SETTINGS) if (!given.includes(name)) set(`${name}=${value}`);
}

/**
 * `text` as a text of its own. A piece that was cut out of a long text keeps all of that text in the memory: three lines of an
 * output of a megabyte would hold the megabyte as long as the chat is open.
 */
export function apart(text: string): string {
  // Half of a pair of signs would not come back the same.
  return regExpTest(/\p{Surrogate}/u, text) ? text : Buffer.from(text).toString();
}
