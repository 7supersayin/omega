/**
 * What Omega does while somebody looks at a file: its own rows about that (run-block.ts) have no place there, so their words stand at the end
 * of the page's last row.
 */
import type { BlockRow } from "../run-block.js";

export interface WorkNow {
  /** The longest first. */
  readonly forms: readonly string[];
  readonly tone: "muted" | "warn" | "success";
}

/** Esc leads back to the list here, and stops nothing. */
const STOPS = / · Esc (?:stops|asks, then stops)$/u;

/** What runs now, as those rows say it: `Running npm test · 12s`. Undefined while nothing does. */
export function workNow(rows: readonly BlockRow[]): WorkNow | undefined {
  const head = rows.find(({ first }) => first);
  if (head === undefined) return undefined;
  const time = (head.end ?? "").replace(STOPS, "");
  const words = head.text.replace(STOPS, "");
  return {
    forms: head.rests === true ? [words] : [words, `Omega works${time}`, `works${time}`, "works"],
    tone: head.warn ? "warn" : "muted",
  };
}

/** Its work has ended while the file stood there. */
export const workOver = (hasFailed: boolean): WorkNow =>
  hasFailed
    ? { forms: ["Omega stopped, see the chat", "Omega stopped", "stopped"], tone: "warn" }
    : { forms: ["Omega is done", "done"], tone: "success" };
