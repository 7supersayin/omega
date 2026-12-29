import { typedJsonLine } from "../../connect/masked-lines-in-place.js";
import { withoutServerPasswords } from "../address-password.js";
import { holdsKey, restOfMessage } from "../typed-keys.js";

/**
 * A typed text as it may be kept: a key in its short form, a server's address without its password, and a password that Omega knows from
 * its environment masked, as in the input history. Undefined when nothing else is left of it: somebody who typed only a key wants to type
 * it anew.
 */
export function asItIsKept(typed: string): string | undefined {
  const text = withoutServerPasswords(typed);
  const rest = holdsKey(text) ? restOfMessage(text) : text;
  const line = rest.trim() === "" ? undefined : typedJsonLine({ text: rest });
  return line === undefined ? undefined : (JSON.parse(line) as { readonly text: string }).text;
}
