// One title for a run row, on the project page, the Runs sheet and the review queue's skipped list. The rule: the first line of the
// run's own input (a fork reads as the input it ran with), so two turns of one conversation read apart; else the thread's own name
// (home/conversation-title.ts ownName); else "Run <last 8 characters of the id>". The reply is
// never the title. Reads belong to the connection that answered them: threads and run inputs are kept per connection.
import { useEffect, useRef, useState } from "react";
import type { StudioRunListItem } from "@omega/studio-protocol/client";
import { useConnection } from "../connection/ConnectionProvider.js";
import { readInTurn } from "../connection/list-reads.js";
import { ownName } from "../home/conversation-title.js";
import { firstLine, inputOf, noteOrigin } from "../annotation-queues/run-words.js";
import { ranInput } from "../story/shown-input.js";

const READS_AT_ONCE = 4;

export interface RunTitleParts {
  readonly thread: { readonly id: string; readonly name: string } | null;
  readonly firstInput: string | null | undefined;
  readonly runId: string;
}

/** "Run " and the last 8 characters of a run id. */
export const runFallbackTitle = (runId: string): string => `Run ${runId.slice(-8)}`;

/** A fork, replay or copy's title with the run it came from after it, "alpha (fork of Run 1)", so it reads apart from that run. */
export const originTitle = (title: string, relation: "fork" | "replay" | "copy", parent: string): string => `${title} (${relation} of ${parent})`;

export function runTitleOf(parts: RunTitleParts): string {
  if (parts.firstInput !== undefined && parts.firstInput !== null && parts.firstInput.trim() !== "") return parts.firstInput;
  if (parts.thread !== null) {
    const own = ownName(parts.thread).name;
    if (own !== undefined && own !== "") return own;
  }
  return runFallbackTitle(parts.runId);
}

interface Scope {
  /** Thread id to its name; a thread read that failed is not kept. */
  readonly threads: Map<string, { id: string; name: string }>;
  /** Run id to the first line of its input, "" when it has none. */
  readonly inputs: Map<string, string>;
  /** Each read under way; it ends with whether it was broken off, since the list that began it was left. */
  readonly inFlight: Map<string, Promise<boolean>>;
  /** The connection epoch the thread names were read in; a new epoch drops them. */
  epoch: number;
}
const scopes = new WeakMap<object, Scope>();
function scopeOf(connection: object): Scope {
  let scope = scopes.get(connection);
  if (scope === undefined) { scope = { threads: new Map(), inputs: new Map(), inFlight: new Map(), epoch: 0 }; scopes.set(connection, scope); }
  return scope;
}

function once(scope: Scope, key: string, left: AbortSignal, work: () => Promise<void>): Promise<boolean> {
  let read = scope.inFlight.get(key);
  if (read === undefined) {
    read = work().then(() => false, () => left.aborted).finally(() => { scope.inFlight.delete(key); });
    scope.inFlight.set(key, read);
  }
  return read;
}

/**
 * Run id to its title, for the runs whose reads have finished (a run whose read failed gets the fallback); the rest are read a few at a time (list-reads.ts).
 * Each run's record is read for its input, which also tells each row whether it is a fork or an original (run-words runOrigin); `readOrigins` is kept for callers.
 */
export function useRunRowTitles(runs: readonly StudioRunListItem[], readOrigins = false): ReadonlyMap<string, string> {
  const { connection, epoch } = useConnection();
  const scope = scopeOf(connection);
  if (scope.epoch !== epoch) { scope.epoch = epoch; scope.threads.clear(); }
  const [, setVersion] = useState(0);
  const live = useRef(true);
  const settled = useRef(new Map<object, { epoch: number; ids: Set<string> }>());
  // The reads under way are broken off when the list is left, not when it changes: one that gets new rows all the time would never get their names.
  const leaving = useRef(new AbortController());
  useEffect(() => {
    live.current = true;
    if (leaving.current.signal.aborted) leaving.current = new AbortController();
    return () => { live.current = false; leaving.current.abort(); };
  }, []);
  let done = settled.current.get(connection);
  if (done === undefined || done.epoch !== epoch) { done = { epoch, ids: new Set() }; settled.current.clear(); settled.current.set(connection, done); }
  const finished = done.ids;

  const key = runs.map((run) => `${run.id}\t${run.threadId ?? ""}`).join("\n");
  useEffect(() => {
    let current = true;
    const left = leaving.current.signal;
    // A read that another list began is broken off with that list: then it is this one's turn to read it.
    const fill = async (what: string, work: (signal: AbortSignal) => Promise<void>) => {
      while (await readInTurn(connection, left, (signal) => once(scope, what, left, () => work(signal))) === true && current);
    };
    const queue = runs.filter((run) => !finished.has(run.id));
    const worker = async () => {
      for (let run = queue.shift(); run !== undefined && current; run = queue.shift()) {
        if (!scope.inputs.has(run.id)) {
          await fill(`run:${run.id}`, async (signal) => {
            const view = await connection.call((api) => api.getRun(run.id), signal);
            noteOrigin(run.id, view);
            scope.inputs.set(run.id, firstLine(ranInput(view)?.value ?? inputOf(view)) ?? "");
          });
        }
        if (!current) return;
        // The conversation's own name is the title only where the run's input has no words (runTitleOf): else it is not read.
        const threadId = run.threadId ?? null;
        if (threadId !== null && (scope.inputs.get(run.id) ?? "").trim() === "" && !scope.threads.has(threadId)) {
          await fill(`thread:${threadId}`, async (signal) => {
            const thread = await connection.call((api) => api.getThread(threadId), signal);
            scope.threads.set(threadId, { id: thread.id, name: thread.name });
          });
        }
        if (!current) return;
        const thread = threadId === null ? undefined : scope.threads.get(threadId);
        const named = thread !== undefined && ownName(thread).name !== undefined;
        // Both reads failed: leave the row unfinished so the next mount or change tries again (the effect does not loop on it).
        const answered = scope.inputs.has(run.id) || named;
        if (!answered) continue;
        finished.add(run.id);
        if (live.current && current) setVersion((n) => n + 1);
      }
    };
    for (let i = 0; i < READS_AT_ONCE; i++) void worker();
    return () => { current = false; };
  }, [key, connection, epoch, readOrigins]); // eslint-disable-line react-hooks/exhaustive-deps

  const titles = new Map<string, string>();
  for (const run of runs) {
    if (!finished.has(run.id)) continue;
    const threadId = run.threadId ?? null;
    titles.set(run.id, runTitleOf({ thread: threadId === null ? null : scope.threads.get(threadId) ?? null, firstInput: scope.inputs.get(run.id), runId: run.id }));
  }
  return titles;
}
