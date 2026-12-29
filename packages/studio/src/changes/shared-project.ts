// The project on a run store that several servers share, as the change stream tells it: one concern. The first look reads all
// of it, as project-state.ts does. After that this server keeps it, and a look asks the database only for the rows written
// since the last one (runs/postgres-changes.ts): it reads those runs again, by the same functions the endpoints use, and
// changes what they touch. However many pages are open, they share this one project. A look changes nothing before
// everything it needs is read, so one that fails is simply done again.

import {
  diffStudioProjectState,
  type StudioChangeBody,
  type StudioChangeRun,
  type StudioInterrupt,
  type StudioProjectState,
  type StudioRunLineage,
  type StudioThread,
} from "@omega/studio-protocol";
import { isToolWaitRow, readOpenInterruptRows } from "../calls/tool-waits.js";
import type { StudioServerState } from "../routes/route.js";
import type {
  PlacedRunLink,
  PostgresStudioChanges,
  StudioCountedTable,
  StudioWrittenSince,
} from "../runs/postgres-changes.js";
import { runSummaries } from "../threads/run-views.js";
import type { StudioThreadRow } from "../threads/thread-store.js";
import { threadView } from "../threads/thread-views.js";
import { changeRun, settledInterrupt } from "./project-state.js";

/** When a look gives more runs than this, and more than a twentieth of all (an import), the list of all runs is read instead of one after the other. */
const ONE_BY_ONE = 200;

type Summaries = Awaited<ReturnType<typeof runSummaries>>;
type Summary = Summaries extends ReadonlyMap<string, infer Item> ? Item : never;
/** The project as this server changes it in place. */
interface Shown {
  readonly runs: Record<string, StudioChangeRun>;
  readonly threads: Record<string, StudioThread>;
  interrupts: Readonly<Record<string, StudioInterrupt>>;
}

/** What this server holds of the project, and what it needs to change a part of it. */
interface Held {
  mark: string;
  readonly project: Shown;
  readonly rows: Map<string, StudioThreadRow>;
  readonly links: Map<string, PlacedRunLink>;
  /** A thread's runs, in the order they started. */
  readonly runsOf: Map<string, string[]>;
  readonly summaries: Map<string, Summary>;
  readonly attempts: Map<string, number>;
  readonly lineage: Map<string, StudioRunLineage>;
  readonly records: Set<string>;
  waits: ReadonlySet<string>;
  /** The versions of the rows the last look gave: the next one can give them again. */
  versions: ReadonlySet<string>;
  /** An open interrupt as clients see it, by its row and thread. */
  interrupts: ReadonlyMap<string, StudioInterrupt>;
}

/** What the change hub follows instead of its sources' `read` and `signature`. */
export interface FollowedProject
  extends Pick<SharedProject, "project" | "look" | "moved" | "forget" | "metadata" | "threadOf"> {
  /** How long it is kept after the last page is closed; a minute unless a test says otherwise. */
  readonly keptMs?: number;
}

const followed = new WeakMap<object, FollowedProject>();

/** Says that the hub of `owner` (its sources, a server's state) follows `project`. */
export function follow(owner: object, project: FollowedProject): void {
  followed.set(owner, project);
}

/** The project that is followed for `owner`; undefined for a store that is the server's own file. */
export function followedBy(owner: object): FollowedProject | undefined {
  return followed.get(owner);
}

export class SharedProject {
  private held: Held | undefined;

  constructor(
    private readonly state: StudioServerState,
    private readonly changes: PostgresStudioChanges,
  ) {}

  /** The whole project as of the last look; undefined before the first one. */
  get project(): StudioProjectState | undefined {
    return this.held?.project;
  }

  /** A thread's stored metadata as of the last look: what a caller's scope is checked against. */
  metadata(threadId: string): StudioThreadRow["metadata"] | undefined {
    return this.held?.rows.get(threadId)?.metadata;
  }

  /** The thread a run is stored in, as of the last look. */
  threadOf(runId: string): string | null | undefined {
    return this.held?.links.get(runId)?.threadId;
  }

  /** Forgets the project (nobody listens any more): the next look reads all of it. */
  forget(): void {
    this.held = undefined;
  }

  /** Whether anything at all was written in the database since the last look. */
  async moved(): Promise<boolean> {
    return (await this.changes.mark()) !== this.held?.mark;
  }

  /**
   * Looks for what changed since the last look. The project stays as it was until the returned function is called: that one takes
   * the change over, at once and without a wait, and gives what a client has to apply (undefined: nothing a client sees).
   */
  async look(): Promise<() => StudioChangeBody | undefined> {
    const { state } = this,
      { interrupts } = state.controls;
    await state.controls.recover();
    await interrupts.syncAll();
    const held = this.held;
    const found = held === undefined ? undefined : await this.changes.since(held.mark);
    if (held === undefined || found === undefined) return this.whole();
    const fresh = <Row extends { readonly id: string; readonly version: string }>(
      table: string,
      rows: readonly Row[],
    ) => rows.filter((row) => !held.versions.has(`${table}:${row.id}:${row.version}`));
    const runs = fresh("runs", found.runs.rows),
      records = fresh("records", found.records.rows),
      threads = fresh("threads", found.threads.rows);
    const links = fresh("links", found.links.rows),
      lineage = fresh("lineage", found.lineage.rows);
    const gone = {
      runs: await this.gone("runs", held.attempts, runs, found.runs.count),
      records: await this.gone("records", held.records, records, found.records.count),
      threads: await this.gone("threads", held.rows, threads, found.threads.count),
      links: await this.gone("links", held.links, links, found.links.count),
      lineage: await this.gone("lineage", held.lineage, lineage, found.lineage.count),
    };
    const read = new Set(
      [...runs, ...records, ...lineage]
        .map((row) => row.id)
        .concat(gone.runs, gone.records, gone.lineage),
    );
    const summaries =
      read.size === 0
        ? (new Map() as Summaries)
        : await runSummaries(
            state,
            undefined,
            read.size > Math.max(ONE_BY_ONE, held.summaries.size / 20) ? undefined : [...read],
          );
    const parents = new Map<string, StudioRunLineage>();
    for (const { id } of lineage) {
      const from = await state.devStore.lineageRecords.get(id);
      if (from !== undefined) parents.set(id, from);
    }
    const linkOf = new Map(links.map(({ id, link }) => [id, link]));
    const open = await this.open(
      (runId) => (linkOf.get(runId) ?? held.links.get(runId))?.threadId,
      held.interrupts,
    );
    const settled = await this.settled(held, open.pending);
    return () => {
      if (this.held !== held) return undefined; // Forgotten meanwhile.
      const touched = new Set(read),
        touchedThreads = new Set([...threads.map((row) => row.id), ...gone.threads]);
      for (const id of [...held.waits, ...open.waits])
        if (held.waits.has(id) !== open.waits.has(id)) touched.add(id);
      for (const id of [...linkOf.keys(), ...gone.links]) touched.add(id);
      const touchThreadsOf = () => {
        for (const id of touched) {
          const threadId = held.links.get(id)?.threadId;
          if (threadId != null) touchedThreads.add(threadId);
        }
      };
      touchThreadsOf();
      for (const { id, attempt } of runs) held.attempts.set(id, attempt);
      for (const id of gone.runs) held.attempts.delete(id);
      for (const { id } of records) held.records.add(id);
      for (const id of gone.records) held.records.delete(id);
      for (const id of read) {
        const summary = summaries.get(id);
        if (summary === undefined) held.summaries.delete(id);
        else held.summaries.set(id, summary);
      }
      for (const { id, row } of threads) held.rows.set(id, row);
      for (const id of gone.threads) held.rows.delete(id);
      for (const id of gone.lineage) held.lineage.delete(id);
      for (const [id, from] of parents) held.lineage.set(id, from);
      for (const id of gone.links) place(held, id, undefined);
      for (const [id, link] of linkOf) place(held, id, link);
      touchThreadsOf();
      const before = part(held.project, touched, touchedThreads);
      held.waits = open.waits;
      held.interrupts = open.views;
      held.versions = versionsOf(found);
      held.mark = found.mark;
      for (const id of touched) set(held.project.runs, id, runOf(held, id));
      for (const id of touchedThreads) set(held.project.threads, id, viewOf(held, id));
      const after = { ...part(held.project, touched, touchedThreads), interrupts: open.pending };
      const body = diffStudioProjectState(before, after, (id) => settled.get(id));
      held.project.interrupts = open.pending;
      return body;
    };
  }

  /** Reads all of the project. Its mark is taken first, so what is written during the read is looked at again. */
  private async whole(): Promise<() => StudioChangeBody | undefined> {
    const { state } = this,
      before = this.held;
    const mark = await this.changes.mark();
    const summaries = new Map(await runSummaries(state));
    const attempts = await state.devStore.runStore.index.attempts();
    const lineage = new Map(await state.devStore.lineageRecords.all());
    const rows = new Map((await state.devStore.records.threads.list()).map((row) => [row.id, row]));
    const links = new Map<string, PlacedRunLink>(),
      runsOf = new Map<string, string[]>();
    for (const link of await this.changes.links()) {
      links.set(link.runId, link);
      if (link.threadId === null) continue;
      const runs = runsOf.get(link.threadId);
      if (runs === undefined) runsOf.set(link.threadId, [link.runId]);
      else runs.push(link.runId);
    }
    const records = await this.changes.ids("records");
    const open = await this.open((runId) => links.get(runId)?.threadId, new Map());
    const settled =
      before === undefined
        ? new Map<string, StudioInterrupt | undefined>()
        : await this.settled(before, open.pending);
    const held: Held = {
      mark,
      project: { runs: {}, threads: {}, interrupts: open.pending },
      rows,
      links,
      runsOf,
      summaries,
      attempts,
      lineage,
      records,
      waits: open.waits,
      versions: new Set(),
      interrupts: open.views,
    };
    for (const id of summaries.keys()) set(held.project.runs, id, runOf(held, id));
    for (const id of rows.keys()) set(held.project.threads, id, viewOf(held, id));
    return () => {
      if (this.held !== before) return undefined;
      this.held = held;
      return before === undefined
        ? undefined
        : diffStudioProjectState(before.project, held.project, (id) => settled.get(id));
    };
  }

  /** The ids this server holds of a table that has fewer rows than it should. */
  private async gone(
    table: StudioCountedTable,
    held: { has(id: string): boolean; keys(): Iterable<string>; readonly size: number },
    written: readonly { readonly id: string }[],
    count: number,
  ): Promise<string[]> {
    if (
      held.size + new Set(written.map(({ id }) => id).filter((id) => !held.has(id))).size ===
      count
    )
      return [];
    const now = await this.changes.ids(table);
    return [...held.keys()].filter((id) => !now.has(id));
  }

  /** The open interrupts and the runs with a tool call that waits for a person; a row that did not change keeps its view. */
  private async open(
    threadOf: (runId: string) => string | null | undefined,
    known: ReadonlyMap<string, StudioInterrupt>,
  ) {
    const { interrupts } = this.state.controls,
      rows = await readOpenInterruptRows(interrupts);
    const views = new Map<string, StudioInterrupt>(),
      pending: Record<string, StudioInterrupt> = {};
    for (const row of rows) {
      const key = JSON.stringify([row, threadOf(row.runId) ?? null]),
        view = known.get(key) ?? (await interrupts.viewRow(row));
      views.set(key, view);
      if (view.status === "pending") pending[view.id] = view;
    }
    return { views, pending, waits: new Set(rows.filter(isToolWaitRow).map((row) => row.runId)) };
  }

  /** The interrupts that no longer wait, as their records say now. */
  private async settled(
    held: Held,
    pending: Readonly<Record<string, StudioInterrupt>>,
  ): Promise<Map<string, StudioInterrupt | undefined>> {
    const settled = new Map<string, StudioInterrupt | undefined>();
    for (const id of Object.keys(held.project.interrupts))
      if (!Object.hasOwn(pending, id)) settled.set(id, await settledInterrupt(this.state, id));
    return settled;
  }
}

function versionsOf(found: StudioWrittenSince): Set<string> {
  return new Set(
    (["runs", "records", "threads", "links", "lineage"] as const).flatMap((table) =>
      found[table].rows.map((row) => `${table}:${row.id}:${row.version}`),
    ),
  );
}

/** Puts a run's link (undefined: it has none any more) in its place among the runs of its thread, and takes it out of the thread it was in. */
function place(held: Held, runId: string, link: PlacedRunLink | undefined): void {
  const old = held.links.get(runId)?.threadId;
  if (old != null) {
    const rest = (held.runsOf.get(old) ?? []).filter((id) => id !== runId);
    if (rest.length === 0) held.runsOf.delete(old);
    else held.runsOf.set(old, rest);
  }
  if (link === undefined) {
    held.links.delete(runId);
    return;
  }
  held.links.set(runId, link);
  if (link.threadId === null) return;
  // A link can come after a later one: its transaction ended last.
  held.runsOf.set(
    link.threadId,
    [...(held.runsOf.get(link.threadId) ?? []), runId].sort(
      (a, b) => held.links.get(a)!.seq - held.links.get(b)!.seq,
    ),
  );
}

function runOf(held: Held, id: string): StudioChangeRun | undefined {
  const summary = held.summaries.get(id);
  return summary === undefined
    ? undefined
    : changeRun(summary, held.links.get(id), held.waits.has(id), held.attempts.get(id));
}

function viewOf(held: Held, id: string): StudioThread | undefined {
  const row = held.rows.get(id);
  return row === undefined
    ? undefined
    : threadView(row, held.runsOf.get(id) ?? [], held.summaries, held.waits, held.lineage);
}

function set<Item>(items: Record<string, Item>, id: string, item: Item | undefined): void {
  if (item === undefined) delete items[id];
  else items[id] = item;
}

/** The named runs and threads of a project, and all of its interrupts. */
function part(
  project: StudioProjectState,
  runs: ReadonlySet<string>,
  threads: ReadonlySet<string>,
): StudioProjectState {
  const of = <Item>(items: Readonly<Record<string, Item>>, ids: ReadonlySet<string>) =>
    Object.fromEntries(
      [...ids].filter((id) => Object.hasOwn(items, id)).map((id) => [id, items[id]!]),
    );
  return {
    runs: of(project.runs, runs),
    threads: of(project.threads, threads),
    interrupts: project.interrupts,
  };
}
