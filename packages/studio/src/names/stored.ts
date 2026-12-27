// What a store's owner should know about names before `omega serve` checks them: read from the store file and its receipts, changing
// nothing, also from a store of an earlier version. One concern. `omega doctor` shows it.

import { existsSync } from "node:fs";
import { studioAuditLocation } from "../interrupts/controls.js";
import { readStudioStoreSnapshot, type SqliteConnection } from "../store/sqlite.js";
import { isSignedIn } from "./evidence.js";
import { callersIn, markIn, sharedSessionsIn, storedRunNames, storedStarts } from "./name-table.js";
import { factsOf, nameNotices, type NameFacts } from "./notices.js";

const checkedFacts = (db: SqliteConnection): NameFacts | undefined => {
  const mark = markIn(db);
  return mark === undefined
    ? undefined
    : {
        state: "checked",
        callers: callersIn(db),
        oldestAt: mark.oldestAt,
        isVouched: mark.isVouched,
        sharedSessions: sharedSessionsIn(db),
      };
};

/** The lines for the owner of the store at `location`; none for a store in which nobody signed in. */
export async function storedNameNotices(location: string): Promise<readonly string[]> {
  if (!existsSync(location)) return [];
  const { facts, runs } = await readStudioStoreSnapshot(location, (db) => {
    const facts = checkedFacts(db);
    return { facts, runs: facts === undefined ? storedRunNames(db) : [] };
  });
  const receipts = studioAuditLocation(location);
  const starts =
    facts !== undefined || !existsSync(receipts)
      ? []
      : await readStudioStoreSnapshot(receipts, storedStarts);
  const read = facts ?? factsOf(runs, starts);
  if (runs.length === 0 && starts.some(({ caller }) => isSignedIn(caller)))
    return [
      "people signed in to this server, and this store holds none of their runs: they are in a run store URL's database, or deleted. omega serve says at its first start whom they were for.",
    ];
  return read.callers.length === 0 ? [] : nameNotices(read, { isComplete: true });
}
