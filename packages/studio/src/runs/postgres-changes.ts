// What was written in the run store's database since the last look at it, for the project change stream of the servers that
// share it (changes/shared-project.ts): one concern. PostgreSQL keeps with each row the transaction that wrote it (`xmin`,
// the row version runs/short-records.ts reads too), and a snapshot says which transactions had ended when it was taken. A
// look gives every row whose writer is not older than the oldest transaction that was still open at the last look. So no
// change is missed: not one of a server whose clock differs, not a second one in the same millisecond, and not one whose
// transaction began before the last look and ended after it. A row can be given twice; its `version` is then the same.
// Rows that are gone are found by the number of rows there are. No table, index or trigger is needed for it.
//
// `txid_current_snapshot` is the older name of `pg_current_snapshot`: PostgreSQL before 13 has only that one.

import type { StudioRunLink, StudioThreadRow } from "../threads/thread-store.js";
import { linkFromRow, threadFromRow } from "../threads/thread-store.js";
import { query, type PostgresPool } from "./postgres-connection.js";
import type { StudioThreadsStore } from "./run-store-records.js";

/** A row a look gave: `version` is another one after each write of it. */
interface WrittenRow {
  readonly id: string;
  readonly version: string;
}
/** The rows of a table written since the last look, and how many rows it holds now. */
export interface WrittenRows<Row> {
  readonly count: number;
  readonly rows: readonly Row[];
}
/** A run's link and its place among all links: the order the runs started in. */
export interface PlacedRunLink extends StudioRunLink {
  readonly seq: number;
}

export interface StudioWrittenSince {
  /** What the next look asks from. */
  readonly mark: string;
  readonly runs: WrittenRows<WrittenRow & { readonly attempt: number }>;
  /** Core's records of runs. */
  readonly records: WrittenRows<WrittenRow>;
  readonly threads: WrittenRows<WrittenRow & { readonly row: StudioThreadRow }>;
  readonly links: WrittenRows<WrittenRow & { readonly link: PlacedRunLink }>;
  readonly lineage: WrittenRows<WrittenRow>;
}

const TABLES = {
  runs: ["studio_runs", "id"],
  records: ["omega_workflow_runs", "id"],
  threads: ["studio_threads", "id"],
  links: ["studio_run_links", "run_id"],
  lineage: ["studio_run_lineage", "run_id"],
} as const;
export type StudioCountedTable = keyof typeof TABLES;

/** The oldest transaction a mark says was still open. */
const oldestOpen = (mark: string): bigint => BigInt(mark.slice(0, mark.indexOf(":")));

/** `table`'s rows written since, as one JSON value: the rows with `columns`, and the number of all rows. */
const written = (
  table: string,
  id: string,
  columns = "",
): string => `(SELECT json_build_object('count', count(*), 'rows',
  COALESCE(json_agg(json_build_object('id', ${id}, 'version', t.xmin::text || '/' || t.ctid::text${columns})) FILTER (WHERE age(t.xmin) <= since.age), '[]'::json)) FROM ${table} t)`;

const changes = new WeakMap<StudioThreadsStore, PostgresStudioChanges>();

/** Says in which database the threads of `threads` are, with the runs and the rest of its store (postgres-run-store.ts). */
export function changesAreIn(threads: StudioThreadsStore, pool: PostgresPool): void {
  changes.set(threads, new PostgresStudioChanges(pool));
}

/** What was written in the store that `threads` is a part of; undefined when nothing is known of it. */
export function changesOf(threads: StudioThreadsStore): PostgresStudioChanges | undefined {
  return changes.get(threads);
}

export class PostgresStudioChanges {
  /** Whether core's records are in this schema: a run store opened alone has none. */
  private withRecords: boolean | undefined;

  constructor(private readonly pool: PostgresPool) {}

  /** Another text once any transaction that writes has begun or ended in this database server since. It reads no table. */
  async mark(): Promise<string> {
    return String(
      (await query(this.pool, "look for changes", "SELECT txid_current_snapshot()::text AS mark"))
        .rows[0]!.mark,
    );
  }

  /** What was written since `mark`; undefined when `mark` is not from this database's past (it was restored from a copy). */
  async since(mark: string): Promise<StudioWrittenSince | undefined> {
    this.withRecords ??=
      (
        await query(
          this.pool,
          "find the run records",
          "SELECT to_regclass('omega_workflow_runs') IS NOT NULL AS there",
        )
      ).rows[0]!.there === true;
    const oldest = oldestOpen(mark);
    const row = (
      await query(
        this.pool,
        "read the changes",
        `SELECT txid_current_snapshot()::text AS mark,
      ${written("studio_runs", "t.id", ", 'attempt', t.attempt")} AS runs,
      ${this.withRecords ? written("omega_workflow_runs", "t.id") : `json_build_object('count', 0, 'rows', '[]'::json)`} AS records,
      ${written("studio_threads", "t.id", ", 'row', to_json(t)")} AS threads,
      ${written("studio_run_links", "t.run_id", ", 'row', to_json(t)")} AS links,
      ${written("studio_run_lineage", "t.run_id")} AS lineage
      FROM (SELECT age($1::text::xid) AS age) AS since`,
        [String(oldest % 4_294_967_296n)],
      )
    ).rows[0]!;
    const next = String(row.mark);
    if (oldestOpen(next) < oldest) return undefined;
    type Written = WrittenRows<WrittenRow & { readonly row: Record<string, unknown> }>;
    const threads = row.threads as Written,
      links = row.links as Written;
    return {
      mark: next,
      runs: row.runs as StudioWrittenSince["runs"],
      records: row.records as StudioWrittenSince["records"],
      lineage: row.lineage as StudioWrittenSince["lineage"],
      threads: {
        count: threads.count,
        rows: threads.rows.map(({ id, version, row: thread }) => ({
          id,
          version,
          row: threadFromRow(thread),
        })),
      },
      links: {
        count: links.count,
        rows: links.rows.map(({ id, version, row: link }) => ({
          id,
          version,
          link: placedLink(link),
        })),
      },
    };
  }

  /** The ids of every row there is now. */
  async ids(table: StudioCountedTable): Promise<Set<string>> {
    if (table === "records" && this.withRecords === false) return new Set();
    const [name, id] = TABLES[table];
    return new Set(
      (await query(this.pool, "list the ids", `SELECT ${id} AS id FROM ${name}`)).rows.map((row) =>
        String(row.id),
      ),
    );
  }

  /** Every link, in the order the runs started. */
  async links(): Promise<PlacedRunLink[]> {
    return (
      await query(this.pool, "list run links", "SELECT * FROM studio_run_links ORDER BY seq ASC")
    ).rows.map(placedLink);
  }
}

const placedLink = (row: Record<string, unknown>): PlacedRunLink => ({
  ...linkFromRow(row as never),
  seq: Number(row.seq),
});
