/**
 * A small, pure index for the agent rows shown by the TUI.
 *
 * The board version is the invalidation key: a repeated version returns the exact same snapshot, so
 * a render that only changes the visible page does no work. On a new version, helper records are
 * reused when their identity and visible fields are unchanged; only changed records are normalized.
 */
import type { AgentState } from "./agent-tries.js";
import { agentStateOf, doesAgain } from "./agent-tries.js";
import type { TeamGroup, TeamHelper } from "./team-rows.js";
import { foldersIn } from "./team-names.js";
import type { JobNumbers } from "./agent-groups.js";

export type AgentPriority =
  "needsYou" | "failed" | "working" | "waiting" | "done" | "stopping" | "stopped";

export interface AgentAdmissionSummary {
  readonly requested: number;
  readonly active: number;
  readonly queued: number;
  readonly done: number;
  readonly failed: number;
}

export interface AgentGroupRollup {
  readonly name: string;
  readonly numbers: JobNumbers;
  readonly helpers: readonly TeamHelper[];
}

export type AgentPartGroupSummary = AgentGroupRollup;

export interface AgentSearchEntry {
  readonly helper: TeamHelper;
  readonly text: string;
}

export type AgentQueryMode = "prefix" | "substring";

export interface AgentGroupsIndex {
  readonly version: number;
  readonly numbers: JobNumbers;
  readonly admission: AgentAdmissionSummary;
  readonly admissionSummary: AgentAdmissionSummary;
  readonly buckets: Readonly<Record<AgentPriority, readonly TeamHelper[]>>;
  readonly priorityBuckets: Readonly<Record<AgentPriority, readonly TeamHelper[]>>;
  readonly folders: ReadonlyMap<string, AgentGroupRollup>;
  readonly parts: ReadonlyMap<string, AgentPartGroupSummary>;
  readonly partGroups: ReadonlyMap<string, AgentPartGroupSummary>;
  readonly searchIndex: readonly AgentSearchEntry[];
  readonly selectionKeys: readonly string[];
  readonly all: readonly TeamHelper[];
  readonly needsYou: readonly TeamHelper[];
  readonly failed: readonly TeamHelper[];
  readonly working: readonly TeamHelper[];
  readonly waiting: readonly TeamHelper[];
  readonly done: readonly TeamHelper[];
  readonly stopping: readonly TeamHelper[];
  readonly stopped: readonly TeamHelper[];
  readonly query: (query: string, mode?: AgentQueryMode) => readonly TeamHelper[];
  readonly search: (query: string) => readonly TeamHelper[];
  readonly prefix: (query: string) => readonly TeamHelper[];
  readonly retainSelectionKey: (previous: string | undefined) => string | undefined;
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

const EMPTY_ADMISSION: AgentAdmissionSummary = {
  requested: 0,
  active: 0,
  queued: 0,
  done: 0,
  failed: 0,
};

const value = (one: unknown): string =>
  typeof one === "string" ? one : one == null ? "" : String(one);

const stateBucket = (state: AgentState): AgentPriority =>
  state === "needs you" ? "needsYou" : state;

function signatureOf(helper: TeamHelper, state: AgentState): string {
  return [
    state,
    helper.id,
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
    helper.reason,
    helper.teams.length,
  ]
    .map(value)
    .join("\u0001");
}

function recordOf(helper: TeamHelper, previous?: RecordOfHelper): RecordOfHelper {
  const state = helper.memberId === "" ? "waiting" : agentStateOf(helper);
  const signature = signatureOf(helper, state);
  if (previous?.helper === helper && previous.signature === signature) return previous;
  const folders = foldersIn(helper.task).filter((one): one is string => one !== undefined);
  const searchText = [
    helper.id,
    helper.memberId,
    helper.name,
    helper.task,
    helper.role,
    helper.file,
    helper.partId,
    ...folders,
  ]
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
  const bucket = record.again ? "done" : stateBucket(record.state);
  const at = 1 + PRIORITIES.indexOf(bucket);
  target[at] = (target[at] ?? 0) + 1;
}

function numbersOf(records: readonly RecordOfHelper[]): JobNumbers {
  const count: NumberCount = [0, 0, 0, 0, 0, 0, 0, 0];
  let again = 0;
  for (const record of records) {
    addNumbers(count, record);
    if (record.again && record.state === "working") again += 1;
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

function admissionOf(numbers: JobNumbers): AgentAdmissionSummary {
  return {
    requested: numbers.all,
    active: numbers.needsYou + numbers.working + numbers.stopping,
    queued: numbers.waiting,
    done: numbers.done + numbers.stopped,
    failed: numbers.failed,
  };
}

function rollups(
  records: readonly RecordOfHelper[],
  key: (record: RecordOfHelper) => readonly string[],
): ReadonlyMap<string, AgentGroupRollup> {
  const grouped = new Map<string, RecordOfHelper[]>();
  for (const record of records) {
    for (const name of key(record)) {
      const rows = grouped.get(name);
      if (rows === undefined) grouped.set(name, [record]);
      else rows.push(record);
    }
  }
  return new Map(
    [...grouped].map(([name, rows]) => [
      name,
      { name, numbers: numbersOf(rows), helpers: rows.map(({ helper }) => helper) },
    ]),
  );
}

function emptyIndex(version: number): AgentGroupsIndex {
  const buckets = Object.fromEntries(
    PRIORITIES.map((name) => [name, [] as readonly TeamHelper[]]),
  ) as unknown as Record<AgentPriority, readonly TeamHelper[]>;
  const empty = (): readonly TeamHelper[] => [];
  const noSelection = (): string | undefined => undefined;
  return {
    version,
    numbers: EMPTY_NUMBERS,
    admission: EMPTY_ADMISSION,
    admissionSummary: EMPTY_ADMISSION,
    buckets,
    priorityBuckets: buckets,
    folders: new Map(),
    parts: new Map(),
    partGroups: new Map(),
    searchIndex: [],
    selectionKeys: [],
    all: [],
    ...buckets,
    query: empty,
    search: empty,
    prefix: empty,
    retainSelectionKey: noSelection,
  };
}

export function createAgentGroupsIndex(): AgentGroupsIndexCache {
  let version: number | undefined;
  let snapshot = emptyIndex(0);
  let recordsByHelper = new Map<TeamHelper, RecordOfHelper>();
  return {
    get(nextVersion, helpers) {
      if (version === nextVersion) return snapshot;
      const priorHelpers = snapshot.all;
      let priorBySelectionKey:
        | Map<string, { readonly helper: TeamHelper; readonly index: number }>
        | undefined;
      const records: RecordOfHelper[] = [];
      const nextRecords = new Map<TeamHelper, RecordOfHelper>();
      for (const helper of helpers) {
        const record = recordOf(helper, recordsByHelper.get(helper));
        records.push(record);
        nextRecords.set(helper, record);
      }
      const buckets = Object.fromEntries(
        PRIORITIES.map((name) => [name, [] as TeamHelper[]]),
      ) as Record<AgentPriority, TeamHelper[]>;
      const searchIndex: AgentSearchEntry[] = [];
      for (const record of records) {
        buckets[stateBucket(record.state)].push(record.helper);
        searchIndex.push({ helper: record.helper, text: record.searchText });
      }
      const all = records.map(({ helper }) => helper);
      const frozenBuckets = Object.fromEntries(
        PRIORITIES.map((name) => [name, buckets[name]!.slice()]),
      ) as unknown as Record<AgentPriority, readonly TeamHelper[]>;
      const queryCache = new Map<string, readonly TeamHelper[]>();
      const query = (input: string, mode: AgentQueryMode = "substring"): readonly TeamHelper[] => {
        const needle = input.trim().toLowerCase();
        const cacheKey = mode + ":" + needle;
        const cached = queryCache.get(cacheKey);
        if (cached !== undefined) return cached;
        const result =
          needle === ""
            ? all
            : searchIndex
                .filter(({ text }) =>
                  mode === "prefix"
                    ? text.split(" ").some((word) => word.startsWith(needle))
                    : text.includes(needle),
                )
                .map(({ helper }) => helper);
        queryCache.set(cacheKey, result);
        return result;
      };
      const selectionKeys = all.map((helper) => helper.id);
      const bySelectionKey = new Map(selectionKeys.map((key, at) => [key, all[at]!]));
      const byMemberId = new Map(
        all.filter(({ memberId }) => memberId !== "").map((helper) => [helper.memberId, helper]),
      );
      const retainSelectionKey = (previous: string | undefined): string | undefined => {
        if (all.length === 0) return undefined;
        if (previous === undefined) return all[0]?.id;
        if (bySelectionKey.has(previous)) return previous;
        if (priorBySelectionKey === undefined) {
          priorBySelectionKey = new Map(
            priorHelpers.map((helper, index) => [helper.id, { helper, index }]),
          );
        }
        const prior = priorBySelectionKey.get(previous);
        if (prior === undefined) return all[0]?.id;
        const replacement =
          prior.helper.memberId === "" ? undefined : byMemberId.get(prior.helper.memberId);
        if (replacement !== undefined) return replacement.id;
        return all[Math.min(prior.index, all.length - 1)]?.id;
      };
      const numbers = numbersOf(records);
      const folders = rollups(records, ({ folders }) => folders);
      const parts = rollups(records, ({ part }) => [part]);
      const admission = admissionOf(numbers);
      snapshot = {
        version: nextVersion,
        numbers,
        admission,
        admissionSummary: admission,
        buckets: frozenBuckets,
        priorityBuckets: frozenBuckets,
        folders,
        parts,
        partGroups: parts,
        searchIndex,
        selectionKeys,
        all,
        ...frozenBuckets,
        query,
        search: (input) => query(input, "substring"),
        prefix: (input) => query(input, "prefix"),
        retainSelectionKey,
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

const lookupCaches = new WeakMap<object, AgentGroupsIndexCache>();
const iterableCaches = new WeakMap<object, AgentGroupsIndexCache>();
const rootTeamCaches = new WeakMap<object, AgentGroupsIndexCache>();
const iterableRootTeams = new WeakMap<object, object>();

function getOrCreateCache(
  store: WeakMap<object, AgentGroupsIndexCache>,
  key: object,
): AgentGroupsIndexCache {
  let cache = store.get(key);
  if (cache === undefined) {
    cache = createAgentGroupsIndex();
    store.set(key, cache);
  }
  return cache;
}

function rootTeamObjectOf(helper: TeamHelper): object | undefined {
  const team: TeamGroup | unknown = helper.team;
  if (typeof team !== "object" || team === null) return undefined;
  let current = team as TeamGroup;
  const visited = new Set<object>();
  while (typeof current.parent === "object" && current.parent !== null && !visited.has(current)) {
    visited.add(current);
    current = current.parent;
  }
  return current;
}

function uniformRootTeamOf(helpers: readonly TeamHelper[]): object | undefined {
  if (helpers.length === 0) return undefined;
  const root = rootTeamObjectOf(helpers[0]!);
  if (root === undefined) return undefined;
  for (let i = 1; i < helpers.length; i += 1) {
    if (rootTeamObjectOf(helpers[i]!) !== root) return undefined;
  }
  return root;
}

export function memoizedAgentGroupsIndex(
  key: object,
  version: number,
  helpers: Iterable<TeamHelper>,
): AgentGroupsIndex {
  return getOrCreateCache(lookupCaches, key).get(version, helpers);
}

export const indexForAgentGroups = memoizedAgentGroupsIndex;

export function indexAgentGroups(version: number, helpers: Iterable<TeamHelper>): AgentGroupsIndex {
  if (Array.isArray(helpers)) {
    if (helpers.length === 0) return emptyIndex(version);
    const firstRoot = rootTeamObjectOf(helpers[0]!);
    const cached = iterableCaches.get(helpers);
    if (cached !== undefined && iterableRootTeams.get(helpers) === firstRoot) {
      return cached.get(version, helpers);
    }
    const root = uniformRootTeamOf(helpers);
    if (root !== undefined) {
      const cache = getOrCreateCache(rootTeamCaches, root);
      iterableCaches.set(helpers, cache);
      iterableRootTeams.set(helpers, root);
      return cache.get(version, helpers);
    }
    const cache = createAgentGroupsIndex();
    iterableCaches.set(helpers, cache);
    iterableRootTeams.delete(helpers);
    return cache.get(version, helpers);
  }
  const items = [...helpers];
  if (items.length === 0) return emptyIndex(version);
  const root = uniformRootTeamOf(items);
  if (root !== undefined) {
    return getOrCreateCache(rootTeamCaches, root).get(version, items);
  }
  if (typeof helpers === "object" && helpers !== null && !("next" in helpers)) {
    return getOrCreateCache(iterableCaches, helpers).get(version, items);
  }
  return createAgentGroupsIndex().get(version, items);
}

export const buildAgentGroupsIndex = indexAgentGroups;

export function queryAgentGroups(
  index: AgentGroupsIndex,
  query: string,
  mode: AgentQueryMode = "substring",
): readonly TeamHelper[] {
  return index.query(query, mode);
}
