/** Where the saved chats lie, in a file of its own: a command that only looks at them does not load the store. */
import path from "node:path";

/** The v2 root directory (`<store minus .json>.v2`) derived from the configured legacy store path. */
export function chatSessionStoreV2Root(storePath: string): string {
  const resolved = path.resolve(storePath);
  return resolved.endsWith(".json") ? `${resolved.slice(0, -".json".length)}.v2` : `${resolved}.v2`;
}
