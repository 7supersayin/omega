// A wish about a run that another server on the same store executes: one concern. Only the server that executes a run can stop
// it (the abort goes through its own memory). So a server that is asked to stop a run executing elsewhere writes a wish into the
// store both share, and the executing server, which looks for wishes once a second while it executes anything, takes the wish
// and stops the run its own way (runs/carry-out-wishes.ts). The asking server answers when the run's row says that it ended.
//
// A wish is for one attempt of one run: a run that went on meanwhile (continued, or started again) is not stopped by it. `taken_at`
// is the executing server's word that it has the wish. Without it nothing was signalled, and the asking server takes the wish
// back at its deadline: a server of an earlier release never looks, and must not leave a wish that stops the run much later.
//
// The table (`studio_run_wishes`) is additive in both stores and has no schema version: an earlier release opens a store that has
// it and does not read it. In SQLite it is made by the first wish; a read makes nothing.

import { createId } from "@omega/core";
import type { SqliteConnection } from "../store/sqlite.js";
import { recoverInterruptedRun } from "./interrupted-recovery.js";
import { query, type PostgresPool } from "./postgres-connection.js";
import { lightRun, type StudioRunRow } from "./run-row.js";
import type { StudioRunIndexStore } from "./run-store.js";

/** How often the asking server reads the run it waits for. */
const WAIT_LOOK_MS = 250;
/**
 * How long a wish waits to be taken where a process that is gone shows at once (its PID). Shorter than a cancel's own 30 s:
 * `omega runs cancel` gives up after 30 s, and must still get the sentence that says where the run executes when that server
 * does not know wishes.
 */
const UNHEARD_MS = 25_000;
/**
 * Where a lease says whether a server lives, one that is gone shows when its lease ends, up to 30 s later (replica-lease.ts). A
 * wish waits this much longer than the cancel's own time there, so that stopping a dead server's run needs no second try.
 */
const LEASE_OVER_MS = 1_000;
/** A wish whose asking server ended before it took it back goes with the first wish made a day later. */
const KEPT_MS = 24 * 60 * 60_000;

/** Who wishes it (the caller as receipts name it) and why. */
export interface StudioRunAsker {
  readonly by: string;
  readonly reason?: string;
}

export interface StudioRunWish extends StudioRunAsker {
  readonly id: string;
  readonly runId: string;
  /** The attempt it is for (StudioRunOwner.attempt). */
  readonly attempt: string;
  /** `stop`. Another word is another release's: it is left alone. */
  readonly action: string;
  readonly at: string;
}

export interface StudioRunWishes {
  /** Keeps the wish, when its attempt still executes. */
  make(wish: StudioRunWish): Promise<void>;
  /** The wishes to stop a run that nobody has taken, oldest first. */
  toStop(): Promise<StudioRunWish[]>;
  /** True for the one caller that takes it. */
  take(id: string, at: string): Promise<boolean>;
  /** Whether it was taken; also for one that is gone, since only its asker and the server that took it remove it. */
  isTaken(id: string): Promise<boolean>;
  /** Takes a wish back that nobody has taken; false when it was taken. */
  withdraw(id: string): Promise<boolean>;
  remove(id: string): Promise<void>;
}

const dayBefore = (at: string): string => new Date(Date.parse(at) - KEPT_MS).toISOString();
const wishJson = ({ by, reason }: StudioRunAsker): string =>
  JSON.stringify({ by, ...(reason === undefined ? {} : { reason }) });

/** A stored wish, or none for a row that does not read as one. */
function wishOf(row: Record<string, unknown>): StudioRunWish[] {
  try {
    const said = JSON.parse(String(row.wish_json)) as Record<string, unknown> | null;
    if (said === null || typeof said !== "object" || typeof said.by !== "string") return [];
    return [
      {
        id: String(row.id),
        runId: String(row.run_id),
        attempt: String(row.attempt),
        action: String(row.action),
        at: String(row.at),
        by: said.by,
        ...(typeof said.reason === "string" ? { reason: said.reason } : {}),
      },
    ];
  } catch {
    return [];
  }
}

const TO_STOP =
  "SELECT id, run_id, attempt, action, wish_json, at FROM studio_run_wishes WHERE taken_at IS NULL AND action = 'stop' ORDER BY at, id";

/** Part of a Postgres run store's schema (postgres-schema.ts). A deleted run's wishes go with it, whichever release deletes it. */
export const RUN_WISHES_TABLE = `
  CREATE TABLE IF NOT EXISTS studio_run_wishes (
    id text PRIMARY KEY,
    run_id text NOT NULL REFERENCES studio_runs (id) ON DELETE CASCADE,
    attempt text NOT NULL,
    action text NOT NULL,
    wish_json text NOT NULL,
    at text NOT NULL,
    taken_at text
  );
  CREATE INDEX IF NOT EXISTS studio_run_wishes_by_run ON studio_run_wishes (run_id);
`;

function postgresRunWishes(pool: PostgresPool): StudioRunWishes {
  const sql = (operation: string, text: string, values: readonly unknown[] = []) =>
    query(pool, operation, text, values);
  const one = async (operation: string, text: string, values: readonly unknown[]) =>
    (await sql(operation, text, values)).rows.length > 0;
  return {
    async make(wish) {
      await sql("clear old wishes", "DELETE FROM studio_run_wishes WHERE at < $1", [
        dayBefore(wish.at),
      ]);
      await sql(
        "keep a wish to stop a run",
        `INSERT INTO studio_run_wishes (id, run_id, attempt, action, wish_json, at)
        SELECT $1, id, $3, $4, $5, $6 FROM studio_runs WHERE id = $2 AND owner_attempt = $3 AND status = 'running'`,
        [wish.id, wish.runId, wish.attempt, wish.action, wishJson(wish), wish.at],
      );
    },
    async toStop() {
      return (await sql("read the wishes to stop a run", TO_STOP)).rows.flatMap(wishOf);
    },
    take: (id, at) =>
      one(
        "take a wish",
        "UPDATE studio_run_wishes SET taken_at = $2 WHERE id = $1 AND taken_at IS NULL RETURNING id",
        [id, at],
      ),
    async isTaken(id) {
      return !(await one(
        "read a wish",
        "SELECT id FROM studio_run_wishes WHERE id = $1 AND taken_at IS NULL",
        [id],
      ));
    },
    withdraw: (id) =>
      one(
        "take a wish back",
        "DELETE FROM studio_run_wishes WHERE id = $1 AND taken_at IS NULL RETURNING id",
        [id],
      ),
    async remove(id) {
      await sql("remove a wish", "DELETE FROM studio_run_wishes WHERE id = $1", [id]);
    },
  };
}

function sqliteRunWishes(db: SqliteConnection): StudioRunWishes {
  let there = false;
  const present = (): boolean =>
    (there ||=
      db
        .prepare(
          "SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = 'studio_run_wishes'",
        )
        .get() !== undefined);
  const changed = (text: string, ...values: string[]): boolean =>
    Number(db.prepare(text).run(...values).changes) > 0;
  return {
    async make(wish) {
      if (!present()) {
        db.exec(`CREATE TABLE IF NOT EXISTS studio_run_wishes (
          id TEXT PRIMARY KEY, run_id TEXT NOT NULL, attempt TEXT NOT NULL, action TEXT NOT NULL, wish_json TEXT NOT NULL, at TEXT NOT NULL, taken_at TEXT)`);
      }
      changed("DELETE FROM studio_run_wishes WHERE at < ?", dayBefore(wish.at));
      changed(
        `INSERT INTO studio_run_wishes (id, run_id, attempt, action, wish_json, at)
        SELECT ?, id, owner_attempt, ?, ?, ? FROM studio_runs WHERE id = ? AND owner_attempt = ? AND status = 'running'`,
        wish.id,
        wish.action,
        wishJson(wish),
        wish.at,
        wish.runId,
        wish.attempt,
      );
    },
    async toStop() {
      return present() ? db.prepare(TO_STOP).all().flatMap(wishOf) : [];
    },
    async take(id, at) {
      return (
        present() &&
        changed(
          "UPDATE studio_run_wishes SET taken_at = ? WHERE id = ? AND taken_at IS NULL",
          at,
          id,
        )
      );
    },
    async isTaken(id) {
      return (
        db
          .prepare("SELECT 1 AS found FROM studio_run_wishes WHERE id = ? AND taken_at IS NULL")
          .get(id) === undefined
      );
    },
    async withdraw(id) {
      return changed("DELETE FROM studio_run_wishes WHERE id = ? AND taken_at IS NULL", id);
    },
    async remove(id) {
      if (present()) changed("DELETE FROM studio_run_wishes WHERE id = ?", id);
    },
  };
}

/** Where the wishes about the runs of an index are kept. Beside the index, so its exported type stays as it is. */
const stores = new WeakMap<StudioRunIndexStore, StudioRunWishes>();
/** Says that the runs of `index` are in this Postgres database (postgres-run-store.ts). */
export function runWishesArePostgres(index: StudioRunIndexStore, pool: PostgresPool): void {
  stores.set(index, postgresRunWishes(pool));
}
/** Says that the runs of `index` are in this SQLite file (store/dev-store.ts). */
export function runWishesAreSqlite(index: StudioRunIndexStore, db: SqliteConnection): void {
  stores.set(index, sqliteRunWishes(db));
}

/** The wishes about the runs of `index`; none for a store nothing is known of (a caller's own). */
export function runWishesOf(index: StudioRunIndexStore): StudioRunWishes | undefined {
  return stores.get(index);
}

const pause = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

/**
 * Asks the server that executes `run` to stop it, and waits. `moved`: that attempt executes no more (stopped, ended by itself,
 * or its server is gone), so the caller reads the run again. `taken`: the server has the wish, and the run has not stopped
 * within `timeoutMs`. `unheard`: nobody took the wish, which is taken back; the run goes on.
 */
export async function askToStopRun(
  index: StudioRunIndexStore,
  run: Pick<StudioRunRow, "id" | "owner">,
  asker: StudioRunAsker,
  timeoutMs: number,
  onTaken?: () => void,
): Promise<"moved" | "taken" | "unheard"> {
  const wishes = stores.get(index),
    attempt = run.owner?.attempt;
  if (wishes === undefined || attempt === undefined) return "unheard";
  const leased =
    run.owner?.runtime !== undefined ||
    (run.owner?.incarnation !== undefined && index.leases !== undefined);
  const takenMs = leased ? timeoutMs + LEASE_OVER_MS : timeoutMs,
    unheardMs = leased ? takenMs : Math.min(timeoutMs, UNHEARD_MS);
  const id = createId("studio_wish"),
    from = Date.now();
  await wishes.make({
    ...asker,
    id,
    runId: run.id,
    attempt,
    action: "stop",
    at: new Date().toISOString(),
  });
  try {
    for (let taken = false, readFails = 0; ; ) {
      try {
        const now = await lightRun(index, run.id);
        if (
          now === undefined ||
          now.status !== "running" ||
          now.owner?.attempt !== attempt ||
          (await recoverInterruptedRun(index, now))
        )
          return "moved";
        if (!taken && (await wishes.isTaken(id))) {
          taken = true;
          onTaken?.();
        }
        readFails = 0;
      } catch (error) {
        const left = from + (taken ? takenMs : unheardMs) - Date.now();
        if (readFails >= 1 || left <= 0) throw error;
        readFails += 1;
        await pause(Math.min(left, WAIT_LOOK_MS));
        continue;
      }
      const left = from + (taken ? takenMs : unheardMs) - Date.now();
      if (left <= 0) {
        if (taken || !(await wishes.withdraw(id))) return "taken";
        return "unheard";
      }
      await pause(Math.min(left, WAIT_LOOK_MS));
    }
  } finally {
    await wishes.remove(id).catch(() => undefined);
  }
}
