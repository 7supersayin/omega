/**
 * A small, pure index for the agent rows shown by the TUI.
 *
 * The board version is the invalidation key: a repeated version returns the exact same snapshot, so
 * a render that only changes the visible page does no work. On a new version, helper records are
 * reused when their identity and visible fields are unchanged; only changed records are normalized.
 */
import type { AgentState } from "./agent-tries.js";
import { agentStateOf, doesAgain } from "./agent-tries.js";
import type { TeamHelper } from "./team-rows.js";
import { foldersIn } from "./team-names.js";
import type { JobNumbers } from "./agent-groups.js";

export type AgentPriority = "needsYou" | "failed" | "working" | "waiting" | "done" | "stopping" | "stopped";

export interface AgentGroupRollup {
  readonly name: string;
  readonly numbers: JobNumbers;
  readonly helpers: readonly TeamHelper[];
}

export interface AgentSearchEntry {
  readonly helper: TeamHelper;
  /** Lowercase searchable fields, kept ready for substring matching. */
  readonly text: string;
}

export interface AgentGroupsIndex {
  readonly version: number;
  readonly numbers: JobNumbers;
  readonly buckets: Readonly<Record<AgentPriority, readonly TeamHelper[]>>;
  /** Alias useful to callers that call these state buckets. */
  readonly priorityBuckets: Readonly<Record<AgentPriority, readonly TeamHelper[]>>;
  readonly folders: ReadonlyMap<string, AgentGroupRollup>;
  readonly parts: ReadonlyMap<string, AgentGroupRollup>;
  readonly searchIndex: readonly AgentSearchEntry[];
  readonly all: readonly TeamHelper[];
  readonly needsYou: readonly TeamHelper[];
  readonly failed: readonly TeamHelper[];
  readonly working: readonly TeamHelper[];
  readonly waiting: readonly TeamHelper[];
  readonly done: readonly TeamHelper[];
  readonly stopping: readonly TeamHelper[];
  readonly stopped: readonly TeamHelper[];
  /** Case-insensitive substring search over the pre-lowercased index. */
  readonly search: (query: string) => readonly TeamHelper[];
}

export interface AgentGroupsIndexCache {
  readonly get: (version: number, helpers: Iterable<TeamHelper>) => AgentGroupsIndex;
  readonly clear: () => void;
}

interface RecordOfHelper {
  readonly helper: TeamHelper;
  readonly state: AgentState;
  readonly signature: string;
  readonly searchText: string;
  readonly folders: readonly string[];
  readonly part: string;
  readonly again: boolean;
}

const PRIORITIES: readonly AgentPriority[] = [
  "needsYou",
  "failed",
  "working",
  "waiting",
  "done",
  "stopping",
  "stopped",
];

const EMPTY_NUMBERS: JobNumbers = {
  all: 0,
  needsYou: 0,
  failed: 0,
  working: 0,
  stopping: 0,
  waiting: 0,
  done: 0,
  stopped: 0,
};

const FIELD_OF: Readonly<Record<AgentPriority, keyof JobNumbers>> = {
  needsYou: "needsYou",
  failed: "failed",
  working: "working",
  waiting: "waiting",
  done: "done",
  stopping: "stopping",
  stopped: "stopped",
};

const stateBucket = (state: AgentState): AgentPriority =>
  state === "needs you" ? "needsYou" : state;

const value = (one: unknown): string => (typeof one === "string" ? one : one == null ? "" : String(one));

function signatureOf(helper: TeamHelper, state: AgentState): string {
  return [
    state,
    helper.name,
    helper.task,
    helper.role,
    helper.file,
    helper.partId,
    helper.memberId,
    helper.end,
    helper.stoppedBy,
    helper.queued,
    helper.needs?.what,
    helper.says,
    helper.sentence,
    helper.teams.length,
  ].map(value).join("\u0001");
}

function recordOf(helper: TeamHelper, previous?: RecordOfHelper): RecordOfHelper {
  const state = agentStateOf(helper);
  const signature = signatureOf(helper, state);
  if (previous?.helper === helper && previous.signature === signature) return previous;
  const folders = foldersIn(helper.task).filter((one): one is string => one !== undefined);
  const searchText = [helper.name, helper.task, helper.role, helper.file, helper.partId, helper.memberId, ...folders]
    .filter((one) => one !== undefined && one !== "")
    .join(" ")
    .toLowerCase();
  return {
    helper,
    state,
    signature,
    searchText,
    folders,
    part: helper.partId ?? "(unassigned)",
    again: doesAgain(helper),
  };
}

type NumberCount = [number, number, number, number, number, number, number, number];

function addNumbers(target: NumberCount, record: RecordOfHelper): void {
  target[0] += 1;
  const bucket = 1 + PRIORITIES.indexOf(stateBucket(record.state));
  target[bucket] = (target[bucket] ?? 0) + 1;
}

function numbersOf(records: readonly RecordOfHelper[]): JobNumbers {
  const count: NumberCount = [0, 0, 0, 0, 0, 0, 0, 0];
  let again = 0;
  for (const record of records) {
    addNumbers(count, record);
    if (record.again) again += 1;
  }
  const [all, needsYou, failed, working, waiting, done, stopping, stopped] = count;
  return {
    all,
    needsYou,
    failed,
    working,
    stopping,
    waiting,
    done,
    stopped,
    ...(again > 0 ? { again } : {}),
  };
}

function rollups(records: readonly RecordOfHelper[], key: (record: RecordOfHelper) => readonly string[]): ReadonlyMap<string, AgentGroupRollup> {
  const grouped = new Map<string, RecordOfHelper[]>();
  for (const record of records) {
    for (const name of key(record)) {
      const rows = grouped.get(name);
      if (rows === undefined) grouped.set(name, [record]);
      else rows.push(record);
    }
  }
  return new Map([...grouped].map(([name, rows]) => [name, {
    name,
    numbers: numbersOf(rows),
    helpers: rows.map(({ helper }) => helper),
  }]));
}

function emptyIndex(version: number): AgentGroupsIndex {
  const buckets = Object.fromEntries(PRIORITIES.map((name) => [name, [] as readonly TeamHelper[]])) as unknown as Record<AgentPriority, readonly TeamHelper[]>;
  return {
    version,
    numbers: EMPTY_NUMBERS,
    buckets,
    priorityBuckets: buckets,
    folders: new Map(),
    parts: new Map(),
    searchIndex: [],
    all: [],
    ...buckets,
    search: () => [],
  };
}

export function createAgentGroupsIndex(): AgentGroupsIndexCache {
  let version: number | undefined;
  let snapshot = emptyIndex(0);
  let recordsByHelper = new Map<TeamHelper, RecordOfHelper>();
  return {
    get(nextVersion, helpers) {
      if (version === nextVersion) return snapshot;
      const records: RecordOfHelper[] = [];
      const nextRecords = new Map<TeamHelper, RecordOfHelper>();
      for (const helper of helpers) {
        const record = recordOf(helper, recordsByHelper.get(helper));
        records.push(record);
        nextRecords.set(helper, record);
      }
      const buckets = Object.fromEntries(PRIORITIES.map((name) => [name, [] as TeamHelper[]])) as Record<AgentPriority, TeamHelper[]>;
      const searchIndex: AgentSearchEntry[] = [];
      for (const record of records) {
        buckets[stateBucket(record.state)].push(record.helper);
        searchIndex.push({ helper: record.helper, text: record.searchText });
      }
      const all = records.map(({ helper }) => helper);
      const frozenBuckets = Object.fromEntries(PRIORITIES.map((name) => [name, buckets[name]!.slice()])) as unknown as Record<AgentPriority, readonly TeamHelper[]>;
      const search = (query: string): readonly TeamHelper[] => {
        const needle = query.trim().toLowerCase();
        if (needle === "") return all;
        return searchIndex.filter(({ text }) => text.includes(needle)).map(({ helper }) => helper);
      };
      snapshot = {
        version: nextVersion,
        numbers: numbersOf(records),
        buckets: frozenBuckets,
        priorityBuckets: frozenBuckets,
        folders: rollups(records, ({ folders }) => folders),
        parts: rollups(records, ({ part }) => [part]),
        searchIndex,
        all,
        ...frozenBuckets,
        search,
      };
      version = nextVersion;
      recordsByHelper = nextRecords;
      return snapshot;
    },
    clear() {
      version = undefined;
      recordsByHelper = new Map();
      snapshot = emptyIndex(0);
    },
  };
}

const defaultCache = createAgentGroupsIndex();

/** Convenience form for callers that do not need to hold a cache object themselves. */
export function indexAgentGroups(version: number, helpers: Iterable<TeamHelper>): AgentGroupsIndex {
  return defaultCache.get(version, helpers);
}

/** Explicitly named alias for integrations that prefer “build” terminology. */
export const buildAgentGroupsIndex = indexAgentGroups;
