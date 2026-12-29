/**
 * While the model writes the names of the parts of a team, nobody works yet and the call can take a minute: the parts that are
 * whole are counted, so that the wait has a number that grows. Only a number that is known stands there.
 */
import { cells, count, fit } from "./step-words.js";

export interface PartsNamed {
  /** Parts whose job is written. */
  readonly parts: number;
  /** So many agents the person asked for, when they named a number. */
  readonly wished?: number | undefined;
}

/** `Naming the parts, 84 of 200 so far`; without a number of the person `84 so far`. */
export function namingWords({ parts, wished }: PartsNamed, room: number): string {
  const isKnown = wished !== undefined && wished >= parts && wished > 1;
  const many = `${count(parts)}${isKnown ? ` of ${count(wished)}` : ""} so far`;
  const forms = [`Naming the parts, ${many}`, many];
  return forms.find((form) => cells(form) <= room) ?? fit(many, room);
}

/** The row below: what a part is. */
export const ONE_FOR_EACH = "One part for each agent";
