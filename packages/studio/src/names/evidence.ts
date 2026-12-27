// What a store proves about names: which signed-in caller ran under which userId, in which workspace and session. One concern.
// Read once, before the first server that checks names (names.ts), from three things that a store keeps:
//
//   - stored runs say what a run named, but ended runs are deleted after a while (store/retention.ts);
//   - receipts say who signed in to start a run or make a thread, with the full id, and are kept;
//   - a memory record says whose it is and on which thread, also after the run is gone.
//
// So a run and its receipt prove a name, and so do a record and the receipts of its thread, when these cover the thread's whole life
// and one caller alone was on it.

import { ownField, regExpTest } from "../own-fields.js";

/** Starts that nobody signed in to: the deployment token, a channel, a schedule, or a run without a start of its own. */
export const NOBODY = "";

/**
 * `user`: a userId other than the caller's own id. `own`: the id of a caller that started anything. `workspace` and `session`:
 * those a run named. `start`: every start of the caller of which it is known whom it named, under the name "". `settled`: the
 * project has said whether this caller may run for others.
 */
export type NameUseKind = "user" | "own" | "workspace" | "session" | "start" | "settled";

/** How often a caller used a name. `caller` is the receipt's actor, `user:<id>`. */
export interface NameUse {
  readonly kind: NameUseKind;
  readonly name: string;
  readonly caller: string;
  readonly starts: number;
  readonly firstAt: string;
  readonly lastAt: string;
}

export interface StoredRunNames {
  readonly id: string;
  readonly threadId: string | null;
  readonly at: string;
  readonly userId?: string | undefined;
  readonly workspaceId?: string | undefined;
  readonly sessionId?: string | undefined;
  /** Who started it, where no receipt says anything of it. */
  readonly caller?: string | undefined;
}

/** The receipt of a start, a rerun or a fork; without a run, that of a new thread. */
export interface StoredStart {
  readonly runId: string | null;
  readonly threadId: string | null;
  readonly caller: string;
  readonly at: string;
}

/** The memory that runs left in a session under one owner and workspace. */
export interface MemoryNames {
  readonly sessionId: string;
  readonly ownerId?: string | undefined;
  readonly workspaceId?: string | undefined;
  readonly runs: number;
  readonly firstAt: string;
  readonly lastAt: string;
}

/**
 * Whether an actor names one person. A receipt cannot carry every id (over 200 characters, or not plain ASCII): it then says
 * `user`, which is anybody, so it proves nothing for anybody.
 */
export const isSignedIn = (actor: string): boolean => /^user:./su.test(actor);
/** A caller that signed in with `id`, as receipts name it. */
export const actorOf = (id: string): string => `user:${id}`;
/** The id a caller signed in with. */
export const idOf = (caller: string): string => caller.slice("user:".length);

/** An e-mail address is one person's in any capitals. */
export const comparable = (name: string): string =>
  name.includes("@") ? name.toLowerCase() : name;

interface Tally {
  starts: number;
  firstAt: string;
  lastAt: string;
}

/** Tallies by kind, name, caller and thread, so that a run and the memory it left on its thread count once. */
class Tallies {
  readonly rows = new Map<string, Tally>();

  add(
    [kind, name, caller, thread]: readonly [NameUseKind, string, string, string | null],
    starts: number,
    firstAt: string,
    lastAt: string,
  ): void {
    const key = JSON.stringify([kind, comparable(name), caller, thread]);
    const row = this.rows.get(key);
    if (row === undefined) {
      this.rows.set(key, { starts, firstAt, lastAt });
      return;
    }
    row.starts += starts;
    if (firstAt < row.firstAt) row.firstAt = firstAt;
    if (lastAt > row.lastAt) row.lastAt = lastAt;
  }

  /** The names of `starts` starts of one caller on one thread. */
  name(
    whom: Pick<StoredRunNames, "userId" | "workspaceId">,
    [caller, thread, starts, firstAt, lastAt]: readonly [
      string,
      string | null,
      number,
      string,
      string,
    ],
  ): void {
    const [userId, workspaceId] = [ownField(whom, "userId"), ownField(whom, "workspaceId")];
    if (caller !== NOBODY) this.add(["start", "", caller, thread], starts, firstAt, lastAt);
    if (userId !== undefined && (caller === NOBODY || userId !== idOf(caller)))
      this.add(["user", userId, caller, thread], starts, firstAt, lastAt);
    if (workspaceId !== undefined)
      this.add(["workspace", workspaceId, caller, thread], starts, firstAt, lastAt);
  }
}

/** A thread id that Studio made: nobody can have used it as the name of a session before the thread was there. */
const MADE_THREAD = /^thread_[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export interface StoredNames {
  readonly runs: Iterable<StoredRunNames>;
  readonly starts: Iterable<StoredStart>;
  readonly memory?: Iterable<MemoryNames>;
  /** The runs and receipts have been counted before: only what memory proves is new. */
  readonly isMemoryOnly?: boolean;
}

export function nameUses(stored: StoredNames): NameUse[] {
  const callerOfRun = new Map<string, string>();
  const callersOfThread = new Map<string, Set<string>>();
  const byRuns = new Tallies();
  const byMemory = new Tallies();
  let since: string | undefined;
  const wasOn = (threadId: string | null | undefined, caller: string): void => {
    if (typeof threadId === "string")
      callersOfThread.set(threadId, (callersOfThread.get(threadId) ?? new Set()).add(caller));
  };
  // Whoever started anything has that id, also when no run of theirs is left or named a user.
  const startedBy = (caller: string, at: string): void => {
    if (isSignedIn(caller)) byRuns.add(["own", idOf(caller), caller, null], 1, at, at);
  };
  for (const { runId, threadId, caller, at } of stored.starts) {
    if (runId !== null) callerOfRun.set(runId, caller);
    wasOn(threadId, caller);
    startedBy(caller, at);
    if (since === undefined || at < since) since = at;
  }
  const threadRuns: { readonly threadId: string; readonly caller: string; readonly at: string }[] =
    [];
  const sessions = new Set<string>();
  for (const run of stored.runs) {
    const starter = callerOfRun.get(run.id) ?? run.caller ?? NOBODY;
    const caller = isSignedIn(starter) ? starter : NOBODY;
    if (!callerOfRun.has(run.id)) startedBy(caller, run.at);
    byRuns.name(run, [caller, run.threadId, 1, run.at, run.at]);
    const sessionId = ownField(run, "sessionId");
    wasOn(run.threadId, starter);
    wasOn(sessionId, starter);
    if (sessionId !== undefined && sessionId !== run.threadId) {
      sessions.add(sessionId);
      byRuns.add(["session", sessionId, caller, run.threadId], 1, run.at, run.at);
    } else if (run.threadId !== null)
      threadRuns.push({ threadId: run.threadId, caller, at: run.at });
  }
  // A session that has a thread's name is that thread's: its own runs count for it as well.
  for (const { threadId, caller, at } of threadRuns)
    if (sessions.has(threadId)) byRuns.add(["session", threadId, caller, threadId], 1, at, at);
  for (const use of stored.memory ?? []) {
    const [caller, ...others] = callersOfThread.get(use.sessionId) ?? [];
    // Somebody else, or somebody nobody knows, may have named the owner: on the same thread, before the receipts begin, or in a
    // session of that name.
    if (caller === undefined || others.length > 0 || !isSignedIn(caller)) continue;
    if (!regExpTest(MADE_THREAD, use.sessionId) || since === undefined || use.firstAt < since)
      continue;
    const whom = { userId: ownField(use, "ownerId"), workspaceId: ownField(use, "workspaceId") };
    byMemory.name(whom, [caller, use.sessionId, use.runs, use.firstAt, use.lastAt]);
  }
  const total = new Tallies();
  const counted = stored.isMemoryOnly === true ? [byMemory] : [byRuns, byMemory];
  for (const key of new Set(counted.flatMap(({ rows }) => [...rows.keys()]))) {
    const rows = counted.map((tallies) => tallies.rows.get(key)).filter((row) => row !== undefined);
    const [kind, name, caller] = JSON.parse(key) as [NameUseKind, string, string];
    const firstAt = rows.map((row) => row.firstAt).sort()[0]!;
    const lastAt = rows
      .map((row) => row.lastAt)
      .sort()
      .at(-1)!;
    total.add(
      [kind, name, caller, null],
      Math.max(...rows.map((row) => row.starts)),
      firstAt,
      lastAt,
    );
  }
  return [...total.rows].map(([key, tally]) => {
    const [kind, name, caller] = JSON.parse(key) as [NameUseKind, string, string];
    return { kind, name, caller, ...tally };
  });
}

/** What a caller did before names were checked. */
export interface CallerPast {
  /** Different names of others that it ran for. */
  readonly others: number;
  /** Its starts that named one of them, those of the name it used most, and all its starts of which it is known whom they named. */
  readonly named: number;
  readonly most: number;
  readonly starts: number;
}

/**
 * Whether a caller is a program that runs for others. It named three or more, none of them in more than four of five such runs,
 * and hardly ever itself or nobody; or it named ten or more, whatever the shares (a shop's bot has nameless visitors, or one
 * very large customer). A person has a second name at times, and one that nearly all their runs name.
 */
export function runsForOthers({ others, named, most, starts }: CallerPast): boolean {
  return others >= 10 || (others >= 3 && most * 5 <= named * 4 && named * 10 >= starts * 9);
}

/** Whether a caller that counts as a person may be a program: it named more than one other. */
export const isNearProgram = (past: CallerPast): boolean =>
  past.others >= 2 && !runsForOthers(past);

/** The line in a project's auth handlers that lets one caller run for others, ready to copy. */
export function rightFor(id: string): string {
  const named = id.length > 200 ? '"<its id>"' : JSON.stringify(id);
  return `({ principal }) => principal.id === ${named} ? { allow: true, actsForUsers: true } : { allow: true }`;
}
