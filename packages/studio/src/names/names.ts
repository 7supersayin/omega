// Which names a caller who signed in to `omega serve` may give a run: one concern. A userId or workspaceId counts when the sign-in
// vouches for it (vouched.ts) or when the store proves it from before names were checked (evidence.ts, name-table.ts). A
// sessionId that is not the caller's stands for a session of the caller's own. A project says more with `actsForUsers`.

import { createHash } from "node:crypto";
import { statfsSync } from "node:fs";
import path from "node:path";
import type { ServeRunCaller } from "../receipts/run-caller.js";
import type { StudioDevStore } from "../store/dev-store.js";
import {
  actorOf,
  comparable,
  isSignedIn,
  NOBODY,
  nameUses,
  runsForOthers,
  type MemoryNames,
  type StoredStart,
} from "./evidence.js";
import type { CallerRow, NameMark, NameTable, UseOfName } from "./name-table.js";
import { nameNotices } from "./notices.js";
import { vouchedNames, type VouchedNames } from "./vouched.js";

/**
 * `checked`: names count as said above. `open`: this store does not last, so it can prove nobody's name, and the project has not
 * said anything: names are taken as sent, as before. `lost`: the table is gone; the store proves nothing and is not read again.
 */
export type NamesState = "checked" | "open" | "lost";

const LONG_SESSION = 80;
const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");
const markOf = ({ kind, id }: Pick<ServeRunCaller, "kind" | "id">, name: string): string =>
  sha256(JSON.stringify([kind, id, name])).slice(0, 32);

/** Whether `sessionId` is a session kept apart for a caller, and for this one. `~` cannot stand in a thread id. */
export function ownSessionMark(
  caller: Pick<ServeRunCaller, "kind" | "id">,
  sessionId: string,
): "own" | "another" | undefined {
  const [, name, mark] = /^(.*)~([0-9a-f]{32})$/su.exec(sessionId) ?? [];
  if (name === undefined) return undefined;
  return mark === markOf(caller, name) ? "own" : "another";
}

/** The caller's own session that `sessionId` stands for. */
export function ownSession(caller: Pick<ServeRunCaller, "kind" | "id">, sessionId: string): string {
  if (ownSessionMark(caller, sessionId) === "own") return sessionId;
  const name = sessionId.length > LONG_SESSION ? sha256(sessionId) : sessionId;
  return `${name}~${markOf(caller, name)}`;
}

interface NamesOptions {
  readonly table?: NameTable | undefined;
  readonly state: NamesState;
  readonly actsForUsers?: boolean | undefined;
  readonly notice?: ((line: string) => void) | undefined;
}

export class StudioNames {
  readonly state: NamesState;
  private readonly table: NameTable | undefined;
  private readonly notice: (line: string) => void;
  private readonly told = new Set<string>();
  private readonly backEnds = new Map<string, Promise<boolean>>();
  private isVouchedNoted = false;

  constructor(private readonly options: NamesOptions) {
    this.state = options.state;
    this.table = options.state === "lost" ? undefined : options.table;
    this.notice = options.notice ?? (() => undefined);
  }

  /** What the project said for this caller: its handler's word goes before the project's. */
  private settingOf(caller: ServeRunCaller): boolean | undefined {
    return caller.actsForUsers ?? this.options.actsForUsers;
  }

  /** Whether what this caller sends is taken as it is. The issuer of a dispatch credential signs the body, so it vouches for it. */
  async takesAsSent(caller: ServeRunCaller): Promise<boolean> {
    const setting = this.settingOf(caller);
    if (caller.actsForUsers !== undefined) await this.noteSettled(caller);
    if (caller.kind === "dispatch" || setting === true) return true;
    if (setting === false) return false;
    return this.state === "open" || (await this.isBackEnd(caller));
  }

  async mayNameUser(caller: ServeRunCaller, userId: string): Promise<boolean> {
    if (caller.kind === "dispatch" || userId === caller.id) return true;
    const vouched = vouchedNames(caller.id, caller.attributes);
    const name = comparable(userId);
    if (vouched.users.has(name)) {
      await this.sayWhoElseUsed(caller, userId);
      return this.noteVouched();
    }
    const others = this.table === undefined ? [] : await this.othersOf(caller, userId);
    if (vouched.weakUsers.has(name) && others.length === 0) return this.noteVouched();
    if (await this.takesAsSent(caller)) return true;
    if (this.settingOf(caller) === false || this.table === undefined) return false;
    return this.mostlyUsed(caller, await this.table.usesOf("user", userId), others);
  }

  async mayNameWorkspace(caller: ServeRunCaller, workspaceId: string): Promise<boolean> {
    if (vouchedNames(caller.id, caller.attributes).workspaces.has(comparable(workspaceId)))
      return true;
    if (await this.takesAsSent(caller)) return true;
    if (this.settingOf(caller) === false || this.table === undefined) return false;
    // A workspace is shared: who worked in it before still does.
    const uses = await this.table.usesOf("workspace", workspaceId);
    return uses.some((use) => use.caller === actorOf(caller.id));
  }

  /** The session a run of this caller gets for `sessionId`, which is not its thread's. */
  async sessionFor(caller: ServeRunCaller, sessionId: string): Promise<string> {
    if (await this.ownsSession(caller, sessionId)) return sessionId;
    const isOthers =
      this.table !== undefined &&
      (await this.table.usesOf("session", sessionId)).some((use) => use.caller !== NOBODY);
    if (isOthers)
      this.sayOnce(
        `session ${caller.id} ${sessionId}`,
        `${shown(caller.id)} sent a sessionId that somebody else began. It stands for a session of ${shown(caller.id)} alone now. To share a conversation, use a thread.`,
      );
    return ownSession(caller, sessionId);
  }

  async ownsSession(caller: ServeRunCaller, sessionId: string): Promise<boolean> {
    if (await this.takesAsSent(caller)) return true;
    const mark = ownSessionMark(caller, sessionId);
    if (mark !== undefined || this.settingOf(caller) === false || this.table === undefined)
      return mark === "own";
    return this.mostlyUsed(caller, await this.table.usesOf("session", sessionId), []);
  }

  /** Whether a thread may not take `threadId` as its name: a session of somebody else has it, and the thread would show it. */
  async isSessionOfOthers(caller: ServeRunCaller, threadId: string): Promise<boolean> {
    if (this.table === undefined || (await this.takesAsSent(caller))) return false;
    const uses = await this.table.usesOf("session", threadId);
    return uses.some((use) => use.caller !== actorOf(caller.id));
  }

  /** Notes a session name that is kept as it was sent, so that no thread takes it later. */
  async noteSession(sessionId: string): Promise<void> {
    if (this.state !== "checked" || this.table === undefined || this.told.has(`noted ${sessionId}`))
      return;
    if (this.told.size < MOST_TOLD) this.told.add(`noted ${sessionId}`);
    await this.table.noteSession(sessionId);
  }

  /** Whose name `userId` is beside this caller: who signs in with it, and who used it, without programs that ran for others. */
  private async othersOf(caller: ServeRunCaller, userId: string): Promise<readonly string[]> {
    const table = this.table!;
    const others = new Set((await table.usesOf("own", userId)).map((use) => use.caller));
    for (const { caller: other } of await table.usesOf("user", userId))
      if (other !== NOBODY && !runsForOthers(await table.pastOf(other))) others.add(other);
    others.delete(actorOf(caller.id));
    return [...others];
  }

  /** Whether this caller used a name more often than any other caller that is no back end, and nobody has it as an id. */
  private async mostlyUsed(
    caller: ServeRunCaller,
    uses: readonly UseOfName[],
    others: readonly string[],
  ): Promise<boolean> {
    const me = uses.find((use) => use.caller === actorOf(caller.id));
    if (me === undefined || others.some((other) => !uses.some((use) => use.caller === other)))
      return false;
    for (const use of uses) {
      if (use.caller === NOBODY || use === me) continue;
      if (use.starts < me.starts || (use.starts === me.starts && use.firstAt >= me.firstAt))
        continue;
      if (!runsForOthers(await this.table!.pastOf(use.caller))) return false;
    }
    return true;
  }

  /** Whether the store shows that this caller ran for others before names were checked. Its own names do not count as others. */
  private isBackEnd(caller: ServeRunCaller): Promise<boolean> {
    const known = this.backEnds.get(caller.id);
    if (known !== undefined) return known;
    const answer =
      this.table === undefined ? Promise.resolve(false) : this.readsAsBackEnd(caller, this.table);
    if (this.backEnds.size >= MOST_TOLD) this.backEnds.clear();
    this.backEnds.set(caller.id, answer);
    answer.catch(() => this.backEnds.delete(caller.id));
    return answer;
  }

  private async readsAsBackEnd(caller: ServeRunCaller, table: NameTable): Promise<boolean> {
    const { others, starts } = await table.pastOf(actorOf(caller.id));
    if (!runsForOthers({ others, named: starts, most: 0, starts })) return false; // too few names, whatever they are
    const { users, weakUsers }: VouchedNames = vouchedNames(caller.id, caller.attributes);
    const own = new Set(
      await Promise.all([...users, ...weakUsers].map((name) => table.hash("user", name))),
    );
    const used = (await table.namesOf(actorOf(caller.id)))
      .filter(({ hash }) => !own.has(hash))
      .map((name) => name.starts);
    const [named, most] = used.reduce(
      ([sum, top], count) => [sum + count, Math.max(top, count)],
      [0, 0],
    );
    return runsForOthers({ others: used.length, named, most, starts });
  }

  /** The line about a caller that ran for others ends once the project's handler has said whether it may. */
  private async noteSettled(caller: ServeRunCaller): Promise<void> {
    if (
      this.table === undefined ||
      this.told.has(`settled ${caller.id}`) ||
      this.told.size >= MOST_TOLD
    )
      return;
    this.told.add(`settled ${caller.id}`);
    const past = await this.table.pastOf(actorOf(caller.id));
    if (!past.isSettled && past.others >= 2) await this.table.noteSettled(actorOf(caller.id));
  }

  private async noteVouched(): Promise<true> {
    if (!this.isVouchedNoted && this.table !== undefined && this.state === "checked") {
      this.isVouchedNoted = true;
      await this.table.noteVouched();
    }
    return true;
  }

  private async sayWhoElseUsed(caller: ServeRunCaller, userId: string): Promise<void> {
    const asked = `asked ${caller.id} ${userId}`;
    if (this.table === undefined || this.told.has(asked) || this.told.size >= MOST_TOLD) return;
    this.told.add(asked);
    if ((await this.othersOf(caller, userId)).length === 0) return;
    this.sayOnce(
      `name ${caller.id}`,
      `the sign-in returned a name for ${shown(caller.id)} under which other callers ran before. It counts for ${shown(caller.id)}. Let the sign-in return an e-mail address only when it is checked.`,
    );
  }

  private sayOnce(key: string, line: string): void {
    if (this.told.has(key) || this.told.size >= MOST_TOLD) return;
    this.told.add(key);
    this.notice(`omega serve: ${line}`);
  }

  /** Forgets every name (the deployment's erase); the store stays checked. */
  async clear(): Promise<void> {
    this.backEnds.clear();
    await this.table?.clear();
  }
}

const MOST_TOLD = 10_000;
/** A caller's id in a line of the log, without anything that could begin another line. */
const shown = (id: string): string => JSON.stringify(id.length > 64 ? `${id.slice(0, 63)}…` : id);

const kept = new WeakMap<object, StudioNames>();
/** The names of a server that nobody told of a sign-in: only what the sign-in vouches for counts. */
const UNTOLD = new StudioNames({ state: "checked" });

export const namesOf = (devStore: object): StudioNames => kept.get(devStore) ?? UNTOLD;

/** Container layers and memory: what is written there is gone with the container or the machine (statfs numbers of Linux). */
const LOST_WITH_THE_SERVER: ReadonlySet<number> = new Set([
  0x794c7630, // overlay
  0x61756673, // aufs
  0x01021994, // tmpfs
  0x858458f6, // ramfs
]);

export function storeLasts(location: string, isOnUrl: boolean): boolean {
  if (isOnUrl) return true;
  if (location === ":memory:") return false;
  try {
    return (
      process.platform !== "linux" ||
      !LOST_WITH_THE_SERVER.has(statfsSync(path.dirname(location)).type)
    );
  } catch {
    return true;
  }
}

export interface OpenNamesOptions {
  readonly devStore: StudioDevStore;
  readonly actsForUsers?: boolean | undefined;
  readonly notice?: ((line: string) => void) | undefined;
  /** The receipts of starts and new threads, with who signed in. */
  readonly starts: () => Promise<readonly StoredStart[]>;
  /** What the project's memory said before that time, or undefined when it could not be read. */
  readonly memory: (before: string) => Promise<readonly MemoryNames[] | undefined>;
}

const WRITTEN = "names_written_at";

/**
 * Opens the names of a server with a sign-in, before anything old is deleted: writes the table at the first start that checks
 * names, reads it at every later one, and says at every start what the owner should know.
 */
export async function openStudioNames(options: OpenNamesOptions): Promise<StudioNames> {
  const { devStore, actsForUsers, notice } = options;
  const isOnUrl = devStore.runStoreExternal;
  const table = devStore.names;
  // The table of the file beside a run store URL, when the URL has one of its own.
  const local = isOnUrl && devStore.localNames !== table ? devStore.localNames : undefined;
  const key = isOnUrl ? `${WRITTEN}:url` : WRITTEN;
  const meta = devStore.sqlite;
  let mark: NameMark | undefined = await table.mark();
  const isLost =
    mark === undefined &&
    meta.prepare("SELECT 1 AS n FROM studio_meta WHERE key = ?").get(key) !== undefined;
  if (!isLost && (mark === undefined || !mark.hasMemory)) {
    const before = mark?.writtenAt ?? new Date().toISOString();
    const runs = [...(await table.storedRuns())];
    const localMark = await local?.mark();
    // Moved from the file beside it: what that one proves goes along.
    if (local !== undefined && localMark === undefined) runs.push(...(await local.storedRuns()));
    const old = runs.filter((run) => run.at < before);
    const starts = (await options.starts()).filter((start) => start.at < before);
    // A record proves a name only on a thread that a signed-in caller began, and by receipts that miss nobody: those of a run
    // store URL's other servers, and of a server whose disk is gone, are not here.
    const isUseful =
      !isOnUrl && starts.some(({ caller, threadId }) => threadId !== null && isSignedIn(caller));
    const memory = isUseful ? await options.memory(before) : [];
    const uses = nameUses({
      runs: old,
      starts,
      ...(memory === undefined ? {} : { memory }),
      isMemoryOnly: mark !== undefined,
    }).filter((use) => use.firstAt < before);
    const taken = localMark === undefined ? [] : await local!.kept();
    const oldestAt =
      [mark?.oldestAt, ...old.map((run) => run.at)]
        .filter((at) => typeof at === "string")
        .sort()[0] ?? null;
    await table.write(
      [...taken, ...uses],
      { writtenAt: before, hasMemory: memory !== undefined, oldestAt },
      localMark?.salt,
    );
    mark = await table.mark();
  }
  if (!isLost)
    meta
      .prepare("INSERT INTO studio_meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO NOTHING")
      .run(key, mark?.writtenAt ?? "");
  const callers: readonly CallerRow[] = isLost ? [] : await table.callers();
  // Runs from before would prove something, so a store that has or had any is checked, also in a container.
  const isEmpty = callers.length === 0 && mark?.oldestAt == null;
  const isOpen =
    !isLost && actsForUsers === undefined && isEmpty && !storeLasts(devStore.location, isOnUrl);
  const names = new StudioNames({
    table,
    state: isLost ? "lost" : isOpen ? "open" : "checked",
    actsForUsers,
    notice,
  });
  kept.set(devStore, names);
  if (notice !== undefined && actsForUsers === undefined) {
    const facts = {
      state: names.state,
      callers,
      oldestAt: mark?.oldestAt ?? null,
      isVouched: mark?.isVouched === true,
      sharedSessions: isLost ? 0 : await table.sharedSessions(),
    };
    for (const line of nameNotices(facts)) notice(`omega serve: ${line}`);
  }
  return names;
}
