// What the owner of a project with a sign-in should know about the names its callers send: at every start of `omega serve` until it
// is settled, and from `omega doctor` before an update. One concern. Lines say what will happen and what to write.

import {
  idOf,
  isNearProgram,
  nameUses,
  rightFor,
  runsForOthers,
  type CallerPast,
  type StoredRunNames,
  type StoredStart,
} from "./evidence.js";

export interface NameFacts {
  readonly state: "checked" | "open" | "lost";
  readonly callers: readonly (CallerPast & {
    readonly caller: string;
    readonly since: string;
    readonly isSettled?: boolean;
  })[];
  readonly oldestAt: string | null;
  readonly isVouched: boolean;
  readonly sharedSessions: number;
}

const NAMED_CALLERS = 5;
const PAGE = 'See "Whom a run is for" in the run API page.';
const FALSE = '"actsForUsers": false beside "path" under "auth" in omega.studio.json';
const day = (at: string): string => at.slice(0, 10);
const people = (count: number): string => (count === 1 ? "1 person" : `${count} people`);

/**
 * `isComplete`: names every caller that ran for others and every one that may be a program (`omega doctor`). Without it a few, and
 * nobody whose runs nearly all name one other: that is a person with a second name.
 */
export function nameNotices(
  { state, callers, oldestAt, isVouched, sharedSessions }: NameFacts,
  { isComplete = false }: { readonly isComplete?: boolean } = {},
): string[] {
  const most = isComplete ? callers.length : NAMED_CALLERS;
  const lines: string[] = [];
  const backEnds = callers.filter((caller) => runsForOthers(caller) && caller.isSettled !== true);
  const persons = callers.filter((caller) => !runsForOthers(caller));
  const otherwise = persons.filter((person) => person.others > 0).length;
  if (state === "open")
    lines.push(
      `this server does not check whom a signed-in caller names in userId, workspaceId or sessionId, because its store does not outlast it. To check names, write ${FALSE}; to let a program of yours run for others, let the project's auth handlers name it, for example ${rightFor("my-back-end")}. From 2.0 names are checked unless the project says otherwise. ${PAGE}`,
    );
  if (state === "lost")
    lines.push(
      `the table that proves which names callers used before is gone from this store, so only names that the sign-in returns count. Restore the store from a backup, or let authenticate return the names your app sends. ${PAGE}`,
    );
  if (otherwise > 0 && !isVouched)
    lines.push(
      `${otherwise} of ${persons.length} signed-in ${persons.length === 1 ? "person was" : "people were"} named in another way than by the id your sign-in returns, for example by e-mail. They go on. New people like them${oldestAt === null ? "" : `, and people last here before ${day(oldestAt)},`} are refused with 403 until your sign-in returns that name too: let authenticate return it, for example attributes: { email }. ${PAGE}`,
    );
  for (const { caller, others, since } of [...backEnds]
    .sort((a, b) => b.others - a.others)
    .slice(0, most))
    lines.push(
      `${JSON.stringify(idOf(caller))} has run for ${people(others)} other than itself since ${day(since)}, and may go on for everybody. If it is a program that you run yourself, let the project's auth handlers for runs and threads say so: ${rightFor(idOf(caller))}. Never for a key that a browser holds. If not, write ${FALSE}. From 2.0 it is refused without the handler's word. ${PAGE}`,
    );
  if (backEnds.length > most)
    lines.push(
      `${backEnds.length - most} more callers have run for others; omega doctor names them all.`,
    );
  const near = callers.filter(
    (caller) =>
      isNearProgram(caller) &&
      caller.isSettled !== true &&
      (isComplete || caller.most * 5 <= caller.named * 4),
  );
  for (const { caller, others } of [...near].sort((a, b) => b.others - a.others).slice(0, most))
    lines.push(
      `${JSON.stringify(idOf(caller))} has run under ${others} names other than its own id and counts as one person: it keeps those that are mostly its own, and every other name is refused with 403. If it is a program that runs for other people, let the project's auth handlers for runs and threads say so before they are refused: ${rightFor(idOf(caller))}. ${PAGE}`,
    );
  if (near.length > most)
    lines.push(
      `${near.length - most} more callers have run under several names; omega doctor names them all.`,
    );
  if (sharedSessions > 0)
    lines.push(
      `${sharedSessions === 1 ? "1 session was" : `${sharedSessions} sessions were`} used by more than one signed-in caller under the same sessionId. Each goes on for the one who used it most; the others start anew. To share a conversation, use a thread. ${PAGE}`,
    );
  if (state === "checked" && callers.length === 0)
    lines.push(
      `names in userId and workspaceId count only when the project's sign-in returns them; this store has no earlier runs of signed-in callers. To say so for the project, write ${FALSE}. ${PAGE}`,
    );
  return lines;
}

/** The facts of a store that no version has checked yet, from its runs and receipts alone: what `omega doctor` reads. */
export function factsOf(
  runs: readonly StoredRunNames[],
  starts: readonly StoredStart[],
): NameFacts {
  const uses = nameUses({ runs, starts });
  const callers = new Map<
    string,
    { others: number; named: number; most: number; starts: number; since: string }
  >();
  const sessions = new Map<string, number>();
  for (const { kind, name, caller, starts: count, firstAt } of uses) {
    if (caller === "") continue;
    if (kind === "session") sessions.set(name, (sessions.get(name) ?? 0) + 1);
    if (kind !== "user" && kind !== "start") continue;
    const row = callers.get(caller) ?? { others: 0, named: 0, most: 0, starts: 0, since: firstAt };
    if (kind === "user") {
      row.others += 1;
      row.named += count;
      row.most = Math.max(row.most, count);
    } else row.starts += count;
    if (firstAt < row.since) row.since = firstAt;
    callers.set(caller, row);
  }
  return {
    state: "checked",
    callers: [...callers].map(([caller, row]) => ({ caller, ...row })),
    oldestAt: runs.map((run) => run.at).sort()[0] ?? null,
    isVouched: false,
    sharedSessions: [...sessions.values()].filter((count) => count > 1).length,
  };
}
