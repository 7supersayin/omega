/**
 * What Omega does itself between a message and the request to the model, for the busy line: it starts an MCP server, signs in
 * again, reads a large folder. Without it a person sees a model that thinks for a long time, and waits for the wrong thing.
 */

/** What stands between a message and its answer. */
export interface AnswerWait {
  /** A sentence without its full stop and its time: `starting the MCP server github`, `OpenAI has not answered yet`. */
  readonly text: string;
  /** Since when, as `Date.now()` counts. */
  readonly since: number;
  /**
   * `own`: Omega works. `silent`: nothing comes from the model. `held`: it sends signs of life, or says that it thinks.
   * `failed`: a try has failed, and the request is sent again.
   */
  readonly kind: "own" | "silent" | "held" | "failed";
}

const waits = new Set<AnswerWait>();

/** Notes that Omega begins with `text`, before it asks the model; the returned function ends the note. */
export function noteOwnWait(text: string): () => void {
  const wait: AnswerWait = { text, since: Date.now(), kind: "own" };
  waits.add(wait);
  return () => void waits.delete(wait);
}

/** What Omega does now, of several the one that began first. */
export const ownWait = (): AnswerWait | undefined => waits.values().next().value;
