// The small table of what a store proved about names (evidence.ts), in the store's SQLite file or on a run store URL's database: one
// concern. It is written once and outlives the runs it was made from. Names are kept as hashes with the store's own salt;
// a caller stands there with the id it signed in with, as in the receipts, because the owner is told of it. Its tables are made where it is written, not by a numbered migration, so an older version still
// opens the store. A mark beside it says that it was written: a table that is gone is never made again from later runs.

import { createHmac, randomBytes } from "node:crypto";
import { ownField } from "../own-fields.js";
import {
  query,
  transaction,
  type PostgresPool,
  type Transact,
} from "../runs/postgres-connection.js";
import { sqliteTransaction, type SqliteConnection, type SqliteValue } from "../store/sqlite.js";
import {
  comparable,
  NOBODY,
  type CallerPast,
  type NameUse,
  type NameUseKind,
  type StoredRunNames,
  type StoredStart,
} from "./evidence.js";

export interface NameMark {
  /** When names were first checked here: what a run says that started later proves nothing. */
  readonly writtenAt: string;
  readonly salt: string;
  /** False: the project's memory could not be read then, and is read at a later start. */
  readonly hasMemory: boolean;
  /** When the oldest run was started that the table was made from. */
  readonly oldestAt: string | null;
  /** The sign-in has returned a name other than the id, and a run used it. */
  readonly isVouched: boolean;
}

export interface UseOfName {
  readonly caller: string;
  readonly starts: number;
  readonly firstAt: string;
}

/** A name of somebody else that a caller used, as the table keeps it. */
export interface NameOfOther {
  readonly hash: string;
  readonly starts: number;
}

export interface CallerRow extends CallerPast {
  readonly caller: string;
  readonly since: string;
  /** The project has said whether it may run for others. */
  readonly isSettled: boolean;
}

export interface NameTable {
  /** The mark, or undefined when the table was never written. */
  mark(): Promise<NameMark | undefined>;
  /** Writes `uses` with the mark in one transaction, unless another server has done so; adds to a table without memory. */
  write(
    uses: readonly NameUse[],
    mark: Omit<NameMark, "isVouched" | "salt">,
    salt?: string,
  ): Promise<void>;
  usesOf(kind: NameUseKind, name: string): Promise<readonly UseOfName[]>;
  pastOf(caller: string): Promise<CallerRow>;
  /** The names of others that a caller used, as hashes, and how often. */
  namesOf(caller: string): Promise<readonly NameOfOther[]>;
  /** `name` as the table keeps it. */
  hash(kind: NameUseKind, name: string): Promise<string>;
  /** Notes a session that somebody other than a signed-in caller names from now on. */
  noteSession(name: string): Promise<void>;
  noteVouched(): Promise<void>;
  /** Notes that the project has said whether this caller may run for others. */
  noteSettled(caller: string): Promise<void>;
  callers(): Promise<readonly CallerRow[]>;
  /** How many sessions two or more signed-in callers used. */
  sharedSessions(): Promise<number>;
  /** Forgets every use and keeps the mark: the store stays closed. */
  clear(): Promise<void>;
  /** The names of every stored run from before names were checked. */
  storedRuns(): Promise<readonly StoredRunNames[]>;
  /** Every use, as it is kept, for a store that takes over this one's. */
  kept(): Promise<readonly NameUse[]>;
}

type Row = Readonly<Record<string, unknown>>;
const hashed = (salt: string, kind: NameUseKind, name: string): string =>
  name === ""
    ? ""
    : createHmac("sha256", salt)
        .update(`${kind === "own" ? "user" : kind}:${comparable(name)}`)
        .digest("base64url");

const CALLERS = `SELECT caller, SUM(CASE WHEN kind = 'user' THEN 1 ELSE 0 END) AS others, SUM(CASE WHEN kind = 'user' THEN starts ELSE 0 END) AS named,
  MAX(CASE WHEN kind = 'user' THEN starts ELSE 0 END) AS most,
  SUM(CASE WHEN kind = 'start' THEN starts ELSE 0 END) AS starts, SUM(CASE WHEN kind = 'settled' THEN 1 ELSE 0 END) AS settled, MIN(first_at) AS since
  FROM studio_name_uses WHERE caller <> '' AND kind IN ('user', 'start', 'settled')`;
const NAMES_OF = "SELECT name, starts FROM studio_name_uses WHERE caller = ? AND kind = 'user'";
const nameOfOther = (row: Row): NameOfOther => ({
  hash: String(row.name),
  starts: Number(row.starts),
});
const SHARED = `SELECT COUNT(*) AS n FROM (SELECT name FROM studio_name_uses WHERE kind = 'session' AND caller <> '' GROUP BY name HAVING COUNT(*) > 1) AS shared`;
const COLUMNS = `kind TEXT NOT NULL, name TEXT NOT NULL, caller TEXT NOT NULL, starts BIGINT NOT NULL, first_at TEXT NOT NULL, last_at TEXT NOT NULL,
  PRIMARY KEY (kind, name, caller)`;
const MARK =
  "id INTEGER PRIMARY KEY CHECK (id = 1), written_at TEXT NOT NULL, salt TEXT NOT NULL, has_memory INTEGER NOT NULL, oldest_at TEXT, is_vouched INTEGER NOT NULL";

const markOf = (row: Row | undefined): NameMark | undefined =>
  row === undefined
    ? undefined
    : {
        writtenAt: String(row.written_at),
        salt: String(row.salt),
        hasMemory: Number(row.has_memory) === 1,
        oldestAt:
          row.oldest_at === null || row.oldest_at === undefined ? null : String(row.oldest_at),
        isVouched: Number(row.is_vouched) === 1,
      };
const callerOf = (row: Row): CallerRow => ({
  caller: String(row.caller),
  others: Number(row.others),
  named: Number(row.named),
  most: Number(row.most),
  starts: Number(row.starts),
  since: String(row.since),
  isSettled: Number(row.settled) > 0,
});
const useOf = (row: Row): UseOfName => ({
  caller: String(row.caller),
  starts: Number(row.starts),
  firstAt: String(row.first_at),
});
const optional = (value: unknown): string | undefined =>
  typeof value === "string" && value !== "" ? value : undefined;

/** Uses of a name in rows that hold hashes already (`kept`) go in as they are. */
const KEPT = Symbol("kept");
const nameIn = (use: NameUse, salt: string): string =>
  (use as { readonly [KEPT]?: true })[KEPT] === true ? use.name : hashed(salt, use.kind, use.name);
const keptUse = (row: Row): NameUse =>
  ({
    kind: String(row.kind) as NameUseKind,
    name: String(row.name),
    caller: String(row.caller),
    starts: Number(row.starts),
    firstAt: String(row.first_at),
    lastAt: String(row.last_at),
    [KEPT]: true,
  }) as NameUse;

/** A person's id is not kept in a run's policy when it reads as an address or is long: then only the receipt says who started it. */
const STARTER = /^(?!Deployment token$|Platform service$|dispatch:)[^…\\]+$/u;
export function starterOf(policy: unknown): string | undefined {
  if (typeof policy !== "string") return undefined;
  try {
    const { startedBy } = JSON.parse(policy) as {
      readonly startedBy?: {
        readonly name?: unknown;
        readonly channel?: unknown;
        readonly schedule?: unknown;
      };
    };
    if (
      typeof startedBy?.name !== "string" ||
      startedBy.channel !== undefined ||
      startedBy.schedule !== undefined
    )
      return undefined;
    return STARTER.test(startedBy.name) ? `user:${startedBy.name}` : undefined;
  } catch {
    return undefined;
  }
}

/** The names of stored runs, without the runs that a version which checks names has started: those carry who signed in. */
export function storedRunNames(db: SqliteConnection): readonly StoredRunNames[] {
  const has = (table: string): boolean =>
    db.prepare("SELECT 1 AS n FROM sqlite_schema WHERE type = 'table' AND name = ?").get(table) !==
    undefined;
  if (!has("studio_runs") || !has("studio_run_links")) return [];
  const policy = has("studio_run_policies")
    ? "(SELECT policy_json FROM studio_run_policies p WHERE p.run_id = r.id)"
    : "NULL";
  return db
    .prepare(
      `SELECT r.id AS id, l.thread_id AS thread_id, r.created_at AS at, json_extract(r.input_json, '$.userId') AS user_id,
        json_extract(r.input_json, '$.workspaceId') AS workspace_id, json_extract(r.input_json, '$.sessionId') AS session_id, ${policy} AS policy_json
        FROM studio_runs r LEFT JOIN studio_run_links l ON l.run_id = r.id
        WHERE json_valid(r.input_json) AND json_type(r.input_json, '$.metadata."omega:caller"') IS NULL`,
    )
    .all()
    .map(runOf);
}

const runOf = (row: Row): StoredRunNames => ({
  id: String(row.id),
  threadId: optional(row.thread_id) ?? null,
  at: String(row.at),
  userId: optional(row.user_id),
  workspaceId: optional(row.workspace_id),
  sessionId: optional(row.session_id),
  caller: starterOf(row.policy_json),
});

/** Who started each run and made each thread, by the receipts in the audit file `db`: they are kept when the runs are deleted. */
export function storedStarts(db: SqliteConnection): readonly StoredStart[] {
  const field = (name: string): string =>
    `json_extract(authorization_json, '$.metadata.studioReceipt.${name}')`;
  return db
    .prepare(
      `SELECT ${field("runId")} AS run_id, ${field("threadId")} AS thread_id, ${field("actor")} AS actor,
        COALESCE(${field("at")}, recorded_at) AS at FROM omega_audit_log WHERE CASE WHEN json_valid(authorization_json) THEN
          ${field("action")} IN ('thread.create', 'thread.copy', 'thread.import') OR (${field("runId")} IS NOT NULL AND (${field("action")} IN ('run.start', 'run.replay', 'run.fork')
          OR ${field("operationId")} IN ('sendChatMessage', 'editChatMessage', 'retryChatReply'))) ELSE 0 END`,
    )
    .all()
    .map((row) => ({
      runId: optional(row.run_id) ?? null,
      threadId: optional(row.thread_id) ?? null,
      caller: optional(ownField(row, "actor")) ?? NOBODY,
      at: String(ownField(row, "at")),
    }));
}

const hasTable = (db: SqliteConnection): boolean =>
  db
    .prepare(
      "SELECT 1 AS n FROM sqlite_schema WHERE type = 'table' AND name IN ('studio_name_mark', 'studio_name_uses')",
    )
    .all().length === 2;
/** The mark of the table in the store file `db`, its callers and how many sessions more than one of them used. */
export const markIn = (db: SqliteConnection): NameMark | undefined =>
  hasTable(db) ? markOf(db.prepare("SELECT * FROM studio_name_mark").get()) : undefined;
export const callersIn = (db: SqliteConnection): readonly CallerRow[] =>
  db.prepare(`${CALLERS} GROUP BY caller`).all().map(callerOf);
export const sharedSessionsIn = (db: SqliteConnection): number =>
  Number(db.prepare(SHARED).get()?.n ?? 0);

export class SqliteNameTable implements NameTable {
  private known: NameMark | undefined;

  constructor(private readonly db: SqliteConnection) {}

  mark(): Promise<NameMark | undefined> {
    return Promise.resolve(markIn(this.db));
  }

  private salt(): string {
    this.known ??= markOf(this.db.prepare("SELECT * FROM studio_name_mark").get());
    return this.known?.salt ?? "";
  }

  write(
    uses: readonly NameUse[],
    mark: Omit<NameMark, "isVouched" | "salt">,
    given?: string,
  ): Promise<void> {
    sqliteTransaction(this.db, () => {
      this.db.exec(`CREATE TABLE IF NOT EXISTS studio_name_uses (${COLUMNS}) WITHOUT ROWID;
        CREATE INDEX IF NOT EXISTS studio_name_uses_by_caller ON studio_name_uses (caller, kind);
        CREATE TABLE IF NOT EXISTS studio_name_mark (${MARK});`);
      const written = markOf(this.db.prepare("SELECT * FROM studio_name_mark").get());
      if (written !== undefined && (written.hasMemory || !mark.hasMemory)) return;
      const salt = written?.salt ?? given ?? randomBytes(16).toString("base64url");
      const insert =
        this.db.prepare(`INSERT INTO studio_name_uses VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (kind, name, caller) DO UPDATE SET
        starts = MAX(starts, excluded.starts), first_at = MIN(first_at, excluded.first_at), last_at = MAX(last_at, excluded.last_at)`);
      for (const use of uses) insert.run(...rowOf(use, salt));
      this.db
        .prepare(
          "INSERT INTO studio_name_mark VALUES (1, ?, ?, ?, ?, 0) ON CONFLICT (id) DO UPDATE SET has_memory = excluded.has_memory",
        )
        .run(mark.writtenAt, salt, mark.hasMemory ? 1 : 0, mark.oldestAt);
    });
    return Promise.resolve();
  }

  usesOf(kind: NameUseKind, name: string): Promise<readonly UseOfName[]> {
    const rows = this.db
      .prepare("SELECT * FROM studio_name_uses WHERE kind = ? AND name = ?")
      .all(kind, hashed(this.salt(), kind, name));
    return Promise.resolve(rows.map(useOf));
  }

  pastOf(caller: string): Promise<CallerRow> {
    const row = this.db.prepare(`${CALLERS} AND caller = ? GROUP BY caller`).get(caller);
    return Promise.resolve(row === undefined ? noPast(caller) : callerOf(row));
  }

  namesOf(caller: string): Promise<readonly NameOfOther[]> {
    return Promise.resolve(this.db.prepare(NAMES_OF).all(caller).map(nameOfOther));
  }

  hash(kind: NameUseKind, name: string): Promise<string> {
    return Promise.resolve(hashed(this.salt(), kind, name));
  }

  noteSession(name: string): Promise<void> {
    const at = new Date().toISOString();
    this.db
      .prepare(
        "INSERT INTO studio_name_uses VALUES ('session', ?, '', 1, ?, ?) ON CONFLICT DO NOTHING",
      )
      .run(hashed(this.salt(), "session", name), at, at);
    return Promise.resolve();
  }

  noteSettled(caller: string): Promise<void> {
    const at = new Date().toISOString();
    this.db
      .prepare(
        "INSERT INTO studio_name_uses VALUES ('settled', '', ?, 0, ?, ?) ON CONFLICT DO NOTHING",
      )
      .run(caller, at, at);
    return Promise.resolve();
  }

  noteVouched(): Promise<void> {
    this.db.prepare("UPDATE studio_name_mark SET is_vouched = 1").run();
    return Promise.resolve();
  }

  callers(): Promise<readonly CallerRow[]> {
    return Promise.resolve(callersIn(this.db));
  }

  sharedSessions(): Promise<number> {
    return Promise.resolve(sharedSessionsIn(this.db));
  }

  clear(): Promise<void> {
    if (hasTable(this.db)) this.db.exec("DELETE FROM studio_name_uses;");
    return Promise.resolve();
  }

  storedRuns(): Promise<readonly StoredRunNames[]> {
    return Promise.resolve(storedRunNames(this.db));
  }

  kept(): Promise<readonly NameUse[]> {
    return Promise.resolve(this.db.prepare("SELECT * FROM studio_name_uses").all().map(keptUse));
  }
}

const noPast = (caller: string): CallerRow => ({
  caller,
  others: 0,
  named: 0,
  most: 0,
  starts: 0,
  since: "",
  isSettled: false,
});
const rowOf = (use: NameUse, salt: string): SqliteValue[] => [
  use.kind,
  nameIn(use, salt),
  use.caller,
  use.starts,
  use.firstAt,
  use.lastAt,
];

/** A stored input as Postgres can read it: a NUL or half a surrogate pair, which people's text can hold and no Postgres text can, is a U+FFFD. */
const READABLE = String.raw`CASE WHEN position('\u' in input_json) > 0 THEN regexp_replace(input_json, '\\u(0000|[dD][89a-fA-F][0-9a-fA-F]{2})', '\\ufffd', 'g') ELSE input_json END`;
const NAMES_LOCK =
  "SELECT pg_advisory_xact_lock(hashtext(current_schema() || ':omega-studio-names'))";
const ROWS_AT_ONCE = 1_000;

export class PostgresNameTable implements NameTable {
  private known: NameMark | undefined;

  constructor(private readonly pool: PostgresPool) {}

  private async rows(
    operation: string,
    text: string,
    values: readonly unknown[] = [],
  ): Promise<readonly Row[]> {
    return (await query(this.pool, operation, text, values)).rows;
  }

  private async has(): Promise<boolean> {
    return (
      (
        await this.rows(
          "look for its names",
          "SELECT to_regclass('studio_name_mark') IS NOT NULL AND to_regclass('studio_name_uses') IS NOT NULL AS both",
        )
      )[0]?.both === true
    );
  }

  async mark(): Promise<NameMark | undefined> {
    return (await this.has())
      ? markOf((await this.rows("read its names", "SELECT * FROM studio_name_mark"))[0])
      : undefined;
  }

  private async salt(): Promise<string> {
    this.known ??= await this.mark();
    return this.known?.salt ?? "";
  }

  async write(
    uses: readonly NameUse[],
    mark: Omit<NameMark, "isVouched" | "salt">,
    given?: string,
  ): Promise<void> {
    await transaction(this.pool, "write its names", async (sql: Transact) => {
      await sql(NAMES_LOCK);
      await sql(`CREATE TABLE IF NOT EXISTS studio_name_uses (${COLUMNS})`);
      await sql(
        "CREATE INDEX IF NOT EXISTS studio_name_uses_by_caller ON studio_name_uses (caller, kind)",
      );
      await sql(`CREATE TABLE IF NOT EXISTS studio_name_mark (${MARK})`);
      const written = markOf((await sql("SELECT * FROM studio_name_mark")).rows[0]);
      if (written !== undefined && (written.hasMemory || !mark.hasMemory)) return;
      const salt = written?.salt ?? given ?? randomBytes(16).toString("base64url");
      for (let at = 0; at < uses.length; at += ROWS_AT_ONCE) {
        const some = uses.slice(at, at + ROWS_AT_ONCE).map((use) => rowOf(use, salt));
        const column = (index: number): unknown[] => some.map((row) => row[index]);
        await sql(
          `INSERT INTO studio_name_uses SELECT kind, name, caller, MAX(starts), MIN(first_at), MAX(last_at)
            FROM unnest($1::text[], $2::text[], $3::text[], $4::bigint[], $5::text[], $6::text[]) AS u (kind, name, caller, starts, first_at, last_at) GROUP BY kind, name, caller
            ON CONFLICT (kind, name, caller) DO UPDATE SET starts = GREATEST(studio_name_uses.starts, excluded.starts),
            first_at = LEAST(studio_name_uses.first_at, excluded.first_at), last_at = GREATEST(studio_name_uses.last_at, excluded.last_at)`,
          [0, 1, 2, 3, 4, 5].map(column),
        );
      }
      await sql(
        "INSERT INTO studio_name_mark VALUES (1, $1, $2, $3, $4, 0) ON CONFLICT (id) DO UPDATE SET has_memory = excluded.has_memory",
        [mark.writtenAt, salt, mark.hasMemory ? 1 : 0, mark.oldestAt],
      );
    });
  }

  async usesOf(kind: NameUseKind, name: string): Promise<readonly UseOfName[]> {
    const values = [kind, hashed(await this.salt(), kind, name)];
    return (
      await this.rows(
        "read a name",
        "SELECT * FROM studio_name_uses WHERE kind = $1 AND name = $2",
        values,
      )
    ).map(useOf);
  }

  async pastOf(caller: string): Promise<CallerRow> {
    if (caller.includes("\0")) return noPast(caller); // Postgres holds no such text.
    const [row] = await this.rows("read a caller", `${CALLERS} AND caller = $1 GROUP BY caller`, [
      caller,
    ]);
    return row === undefined ? noPast(caller) : callerOf(row);
  }

  async namesOf(caller: string): Promise<readonly NameOfOther[]> {
    if (caller.includes("\0")) return [];
    return (await this.rows("read a caller", NAMES_OF.replace("?", "$1"), [caller])).map(
      nameOfOther,
    );
  }

  async hash(kind: NameUseKind, name: string): Promise<string> {
    return hashed(await this.salt(), kind, name);
  }

  async noteSession(name: string): Promise<void> {
    await this.rows(
      "note a session",
      "INSERT INTO studio_name_uses VALUES ('session', $1, '', 1, $2, $2) ON CONFLICT DO NOTHING",
      [hashed(await this.salt(), "session", name), new Date().toISOString()],
    );
  }

  async noteSettled(caller: string): Promise<void> {
    await this.rows(
      "note a caller",
      "INSERT INTO studio_name_uses VALUES ('settled', '', $1, 0, $2, $2) ON CONFLICT DO NOTHING",
      [caller, new Date().toISOString()],
    );
  }

  async noteVouched(): Promise<void> {
    await this.rows("note a sign-in", "UPDATE studio_name_mark SET is_vouched = 1");
  }

  async callers(): Promise<readonly CallerRow[]> {
    return (await this.rows("read its callers", `${CALLERS} GROUP BY caller`)).map(callerOf);
  }

  async sharedSessions(): Promise<number> {
    return Number((await this.rows("read its sessions", SHARED))[0]?.n ?? 0);
  }

  async clear(): Promise<void> {
    if (await this.has()) await this.rows("forget its names", "DELETE FROM studio_name_uses");
  }

  async storedRuns(): Promise<readonly StoredRunNames[]> {
    const rows = await this.rows(
      "read whom its runs name",
      `WITH named AS (SELECT id, created_at, (${READABLE})::json AS input FROM studio_runs)
        SELECT r.id, l.thread_id, r.created_at AS at, r.input->>'userId' AS user_id, r.input->>'workspaceId' AS workspace_id, r.input->>'sessionId' AS session_id,
        p.policy_json FROM named r LEFT JOIN studio_run_links l ON l.run_id = r.id LEFT JOIN studio_run_policies p ON p.run_id = r.id
        WHERE r.input #> '{metadata,omega:caller}' IS NULL`,
    );
    return rows.map(runOf);
  }

  async kept(): Promise<readonly NameUse[]> {
    return (await this.rows("read its names", "SELECT * FROM studio_name_uses")).map(keptUse);
  }
}
