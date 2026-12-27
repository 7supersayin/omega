import { typedJsonLine } from "../../connect/masked-lines-in-place.js";
import { holdsKey, restOfMessage } from "../typed-keys.js";

/**
 * A typed text as it may be kept: a key in its short form, and a password that Omega knows from its environment masked, as in the input
 * history. Undefined when nothing else is left of it: somebody who typed only a key wants to type it anew.
 */
export function asItIsKept(text: string): string | undefined {
  const rest = holdsKey(text) ? restOfMessage(text) : text;
  const line = rest.trim() === "" ? undefined : typedJsonLine({ text: rest });
  return line === undefined ? undefined : (JSON.parse(line) as { readonly text: string }).text;
}
