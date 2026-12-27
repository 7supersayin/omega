/** What the two outputs of a command say of how it went (exit-code-of-line.ts). */
import type { Said } from "../exit-code-of-line.js";
import { reasonIn } from "./tui/failure-reason.js";

/** Of a longer output only so much at its beginning and at its end is looked at. */
const LOOKED_AT = 256 * 1024;

export function saidBy(stdout: string, stderr: string): Said {
  return {
    printed: [stdout, stderr].filter((text) => text.trim() !== "").join("\n"),
    ...(stderr.trim() === "" ? {} : { errors: reasonLine(stderr) ?? "" }),
    blames: reasonLine(stdout) !== undefined,
  };
}

/** The line that names something wrong. */
export function reasonLine(text: string): string | undefined {
  const near =
    text.length <= 2 * LOOKED_AT ? text : `${text.slice(0, LOOKED_AT)}\n${text.slice(-LOOKED_AT)}`;
  const at = reasonIn(near);
  if (at === undefined) return undefined;
  const end = near.indexOf("\n", at);
  return near.slice(at, end === -1 ? undefined : end).trim();
}
