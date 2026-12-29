/**
 * A version that npm gave out and that was taken back since: it is gone there, or marked deprecated. Omega never installs one
 * by itself. One that is ready and that nobody has started yet is left again (ready-copy.ts), and a person who runs one is
 * told so at the start. Nothing goes back to an older version by itself: that is what `omega update` does then.
 */
import { ownField } from "../own-fields.js";
import { pathSegment } from "../path-segment.js";
import { isNewerVersion } from "./release-source.js";

/** Undefined when npm does not say it plainly: no answer, a proxy that refuses the question, or a page in its place. */
export async function isTakenBackByNpm(
  packageName: string,
  version: string,
): Promise<boolean | undefined> {
  try {
    const res = await fetch(
      `https://registry.npmjs.org/${pathSegment(packageName)}/${pathSegment(version)}`,
      { headers: { accept: "application/json" }, signal: AbortSignal.timeout(5_000) },
    );
    const answer = (await res.json()) as unknown;
    if (res.status === 404) return answer === `version not found: ${version}` ? true : undefined;
    if (!res.ok || ownField(answer, "version") !== version) return undefined;
    return ![undefined, false, ""].includes(ownField(answer, "deprecated") as undefined);
  } catch {
    return undefined;
  }
}

/** The line at each start of a version that was taken back, as long as `omega update` would bring another one. */
export const takenBackNotice = (version: string, newest: string): string =>
  `! omega ${version} was taken back — \`omega update\` brings ${newest}`;

/** Does npm name an older version than `current` as the newest, because `current` was taken back? */
export async function isLatestOlder(
  packageName: string,
  current: string | undefined,
  latest: string | undefined,
  ask: typeof isTakenBackByNpm,
): Promise<boolean> {
  if (current === undefined || latest === undefined || !isNewerVersion(latest, current))
    return false;
  return (await ask(packageName, current)) === true;
}
