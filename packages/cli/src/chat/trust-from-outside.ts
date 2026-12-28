/** Another window or `omega permissions trust-directory` changed the answer about this folder: this window follows at once and says so. */
import { unwatchFile, watchFile } from "node:fs";
import { directoryTrustStorePath } from "./directory-trust.js";

export const trustChangedOutside = (isTrusted: boolean): string =>
  isTrusted
    ? "This folder is trusted now, that was changed outside this window. /trust takes it back."
    : "This folder is not trusted any more, that was changed outside this window. Omega asks before it does more than read. /trust changes it.";

/** Calls `look` when the saved answers change. The function that comes back ends it. */
export function watchSavedTrust(env: NodeJS.ProcessEnv, look: () => void): () => void {
  const file = directoryTrustStorePath(env);
  const changed = (): void => look();
  watchFile(file, { interval: 2_000, persistent: false }, changed);
  return () => unwatchFile(file, changed);
}
