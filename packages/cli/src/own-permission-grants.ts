/**
 * Which grants and requests of a tool-permission store this person's own Omega made here, and which of its grants are
 * used or revoked by now. Whose approval a grant is says its signature (`permission-yes.ts`).
 *
 * The store (`.omega/tool-permissions.json`) is a file in the project: a used grant comes back with an old file, and its
 * signature still holds. So `omega permissions approve` also keeps a digest of each grant it makes in the Omega home,
 * using or revoking the grant removes the digest, and a grant signed as one that has a digest covers no call without. A
 * run keeps the digest of the request it queues, too, and shares a waiting request only when it is one of those: a
 * request that came with the store can ask for more than the call does (a grant that lasts longer, or one for each of
 * the callers it names). For the same reason a request queued here is approved only as it was queued. Its digest
 * therefore outlives the decision: the file can put a request back as waiting after a refusal, or after another run
 * found it expired.
 *
 * The file is not keyed, as `directory-trust/project-providers.json` is not: whoever can write the Omega home can
 * already add an MCP server there; a repository can write neither.
 */
import { createHash } from "node:crypto";
import {
  accessSync,
  constants,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import {
  FilePermissionStore,
  canonicalJson,
  nowIso,
  type PermissionGrantRecord,
  type PermissionRequestRecord,
  type PermissionStore,
} from "@omega/core";
import { resolveDirectoryKey } from "./chat/directory-trust.js";
import { withFileLock } from "./chat/directory-trust-lock.js";
import { connectBaseHomeDir } from "./connect/store.js";
import { permissionYesWasNoted } from "./permission-yes.js";

type ConsumeInput = Parameters<NonNullable<PermissionStore["consumePerCallGrant"]>>[0];
type StoredRecord = PermissionGrantRecord | PermissionRequestRecord;
/** Store -> grant or request id -> digest of the record, with {@link DECIDED} and the time after a decided request's. */
type Digests = Map<string, Map<string, string>>;

/** What the Omega home has noted, read once for one lookup ({@link OwnPermissionStore.records}). */
export interface OwnRecords {
  /** This person's own Omega made this very grant or request here, and it was not used up, revoked or decided. */
  isOwn(record: StoredRecord): boolean;
  /** The grant is noted, by whatever name of the store: it was not used up or revoked. */
  holds(grant: PermissionGrantRecord): boolean;
  /**
   * This home signed the grant and has no record of it: see {@link NO_RECORD_OF_GRANT}. Not known of a grant from a
   * version that kept no digests, so that one counts as it did there.
   */
  isOver(grant: PermissionGrantRecord): boolean;
}

/** What is known of a grant that {@link OwnRecords.isOver}: a copy of the home has the key that signs, not the record. */
export const NO_RECORD_OF_GRANT =
  "this Omega home has no record of it. It was used or revoked already, you gave it with another copy of this home, or the record was lost since, for example when this home was restored.";

const DECIDED = " decided ";
/**
 * How long the digest of a decided request is kept, by this machine's clock: nothing in the project can shorten it. Far
 * longer than a request waits (seven days), so its id is no longer at hand by then. Grants and waiting requests stay.
 */
const DECIDED_KEPT_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * `<omega home>/directory-trust/tool-permission-grants.json`. In the base home, as the store key and the key that signs
 * are (`permission-yes.ts`), so a grant used or revoked under one profile is so for all.
 */
export function ownPermissionGrantsPath(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(connectBaseHomeDir(env), "directory-trust", "tool-permission-grants.json");
}

/**
 * The name a store goes by: the real path of its folder, then the way to it below that folder as written. A link
 * inside a project that leads to another folder's store therefore stays this project's store. One file can have more
 * than one name, by the folder a command runs in ({@link OwnPermissionStore.namesHolding}).
 */
function storeKey(storePath: string): string {
  const full = path.resolve(storePath);
  const omegaDir = full.lastIndexOf(`${path.sep}.omega${path.sep}`);
  const below = path.relative(process.cwd(), full);
  const inCwd = below !== "" && !below.startsWith("..") && !path.isAbsolute(below);
  const folder =
    omegaDir > 0 ? full.slice(0, omegaDir) : inCwd ? process.cwd() : path.dirname(full);
  return path.join(realFolder(folder), path.relative(folder, full));
}

/** The real path of a folder, also of one that is not made yet: the store gets the same name before and after. */
function realFolder(folder: string): string {
  const above = path.dirname(folder);
  if (existsSync(folder) || above === folder) return resolveDirectoryKey(folder);
  return path.join(realFolder(above), path.basename(folder));
}

/** Over the whole grant, or all that a request asks for, so one changed in any of it is another one. */
function recordDigest(record: StoredRecord): string {
  const left = Object.hasOwn(record, "requestId") ? SIGNATURE_FIELDS : DECISION_FIELDS;
  return createHash("sha256")
    .update(canonicalJson(without(record, left)))
    .digest("hex");
}

/** What the signature writes into a grant, and the time that using it writes. */
const SIGNATURE_FIELDS: ReadonlySet<string> = new Set(["metadata", "updatedAt"]);

/** What a decision writes into a request. A grant takes none of these from the request. */
const DECISION_FIELDS: ReadonlySet<string> = new Set([
  "status",
  "updatedAt",
  "decidedAt",
  "reviewerId",
  "decisionReason",
  "expiresAt",
  "approvedArguments",
  "metadata",
]);

function without(record: StoredRecord, fields: ReadonlySet<string>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(record).filter(([field]) => !fields.has(field)));
}

/** The saved digests. A missing or unreadable file vouches for nothing. */
function readDigests(file: string): Digests {
  const out: Digests = new Map();
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return out;
  }
  for (const [store, grants] of entriesOf(raw, "stores")) {
    const digests = new Map<string, string>();
    for (const [id, digest] of Object.entries(grants ?? {}))
      if (typeof digest === "string") digests.set(id, digest);
    out.set(store, digests);
  }
  return out;
}

function entriesOf(value: unknown, field: string): [string, unknown][] {
  if (typeof value !== "object" || value === null || !Object.hasOwn(value, field)) return [];
  const held = (value as Record<string, unknown>)[field];
  return typeof held === "object" && held !== null ? Object.entries(held) : [];
}

/**
 * The permission store of a folder, read and written as {@link FilePermissionStore} does, that also keeps in the Omega
 * home which of its grants and waiting requests were made here ({@link OwnPermissionStore.isOwn}). The store's format is
 * unchanged.
 */
export class OwnPermissionStore extends FilePermissionStore {
  private readonly key: string;
  private readonly file: string;
  /** False once a grant was made without a signature: it could not be made, or the Omega home could not take the digest. */
  signed = true;
  /** False once a grant was to go whose digest is still in the Omega home: an older copy of the store has it back. */
  forgotten = true;
  /** False once a grant was withdrawn that the Omega home has no digest of: another home, or a copy of it, may hold one. */
  known = true;

  constructor(
    private readonly storePath: string,
    private readonly env: NodeJS.ProcessEnv = process.env,
    /** Signs each grant made here (`permissionYesSigner`). None: the store of a run, which makes no grants. */
    private readonly sign?: (grant: PermissionGrantRecord) => PermissionGrantRecord,
  ) {
    super(storePath);
    this.key = storeKey(storePath);
    this.file = ownPermissionGrantsPath(env);
  }

  /** What is noted now. Every lookup asks again: another process may have used or revoked a grant since. */
  records(): OwnRecords {
    const stores = readDigests(this.file);
    const holds = (grant: PermissionGrantRecord): boolean =>
      [...stores.values()].some((digests) => digests.has(grant.id));
    return {
      isOwn: (record) => stores.get(this.key)?.get(record.id) === recordDigest(record),
      holds,
      isOver: (grant) => !holds(grant) && permissionYesWasNoted(grant, this.env),
    };
  }

  /** {@link OwnRecords.isOwn}, for one record. */
  isOwn(record: StoredRecord): boolean {
    return this.records().isOwn(record);
  }

  /** Whether an active grant made here answers the request with this id. */
  async approvedHere(requestId: string): Promise<boolean> {
    const active = await this.listGrants({ status: "active" });
    const own = this.records();
    return active.some((grant) => grant.requestId === requestId && own.isOwn(grant));
  }

  override async createRequest(input: PermissionRequestRecord): Promise<PermissionRequestRecord> {
    this.keep(input);
    return super.createRequest(input);
  }

  /** `choose` sees only the waiting requests that were queued here. */
  override async upsertPendingRequest(
    choose: Parameters<FilePermissionStore["upsertPendingRequest"]>[0],
  ): Promise<PermissionRequestRecord> {
    return super.upsertPendingRequest((pending) => {
      const own = this.records();
      const chosen = choose(pending.filter((request) => own.isOwn(request)));
      if (!own.isOwn(chosen)) this.keep(chosen);
      return chosen;
    });
  }

  /**
   * A request queued here is approved only as it was queued, also when it was decided before and the file calls it
   * waiting again: one that differs is rejected, and this throws.
   */
  override async updateRequest(
    ...[id, patch]: Parameters<FilePermissionStore["updateRequest"]>
  ): Promise<PermissionRequestRecord> {
    const saved = await super.updateRequest(id, patch);
    const queued = this.queuedDigest(id);
    const decision = Object.hasOwn(patch, "status") ? patch.status : undefined;
    if (queued === undefined || decision === undefined) return saved;
    this.note(id, `${queued}${DECIDED}${nowIso()}`, this.namesHolding(id));
    if (decision !== "approved" || recordDigest(saved) === queued) return saved;
    // Compared as it was saved, so a change made while the person approves is seen, too. No grant exists yet.
    const reason = "the store no longer holds it as your Omega noted it when it was queued";
    await super.updateRequest(id, {
      status: "rejected",
      decisionReason: `Not approved: ${reason}.`,
    });
    throw new Error(
      `Permission request ${id} was not approved: ${reason}, so the approval could cover something else than what was asked. The request is now rejected. Run the task again and approve the new request.`,
    );
  }

  /**
   * The digest is kept first, so a run that waits for the grant never sees it without one. The grant counts under each
   * name of this store that its request was queued under, too: the run may know the file by another name than `approve`.
   * Without a digest it is not signed either: signed, it would count as used already.
   */
  override async createGrant(input: PermissionGrantRecord): Promise<PermissionGrantRecord> {
    const names = this.namesHolding(input.requestId);
    const noted = this.note(input.id, recordDigest(input), names);
    let grant = input;
    if (this.sign !== undefined) {
      try {
        if (noted) grant = this.sign(input);
        else this.signed = false;
      } catch {
        this.signed = false;
      }
    }
    return super.createGrant(grant);
  }

  /**
   * The digest of a grant made for this store goes first, whatever the file holds: the project can move it away, damage
   * it or exchange it at any moment. A grant from elsewhere (this is a copy of its folder) goes once this store turned
   * out to have it. One that has neither is only not found: the folder that has it keeps it.
   */
  override async updateGrant(
    ...[id, patch]: Parameters<FilePermissionStore["updateGrant"]>
  ): Promise<PermissionGrantRecord> {
    const own = !this.readable() || this.namesHolding(id).length > 0;
    if (own && !this.withdraw(id)) this.forgotten = false;
    const saved = await super.updateGrant(id, patch);
    if (!own && !this.withdraw(id)) this.forgotten = false;
    return saved;
  }

  /**
   * A grant made here is used only once, also when an older store file is put back in between. Its digest goes before
   * the store is written, so a run that is stopped halfway leaves a grant that no longer counts. Nor does one count that
   * a run in a copy of the folder used after the caller looked.
   */
  override async consumePerCallGrant(
    input: ConsumeInput,
  ): Promise<PermissionGrantRecord | undefined> {
    let own: OwnRecords | undefined;
    return super.consumePerCallGrant({
      ...input,
      match: (grant, request) =>
        (input.match?.(grant, request) ?? true) &&
        ((own ??= this.records()).holds(grant) ? this.forget(grant.id) : !own.isOver(grant)),
    });
  }

  /**
   * The digest a request was queued with, decided or not. Looked up by the id alone when this folder has none: the
   * folder was moved since, or the way to it is a link that now leads to another project.
   */
  private queuedDigest(id: string): string | undefined {
    const stores = readDigests(this.file);
    const held = stores.get(this.key) ?? new Map<string, string>();
    const digest = [held, ...stores.values()].find((digests) => digests.has(id))?.get(id);
    return digest?.split(DECIDED)[0];
  }

  private keep(record: StoredRecord): boolean {
    return this.note(record.id, recordDigest(record), []);
  }

  /** Keep a digest under this store's name and under `names`, others of the same store. */
  private note(id: string, digest: string, names: readonly string[]): boolean {
    return this.change((digests, stores) => {
      for (const name of names) stores.get(name)?.set(id, digest);
      digests.set(id, digest);
      return true;
    });
  }

  /**
   * False when there was no digest, or it could not be removed. A grant counts once, whatever name it is used by: its id
   * belongs to one approval, so it goes under every name. Which names lead to this file is up to links in the project.
   */
  private forget(id: string): boolean {
    return this.change((_digests, stores) => {
      if (![...stores.values()].some((held) => held.has(id))) return false;
      for (const held of stores.values()) held.delete(id);
      return true;
    });
  }

  /** The names of this very file that hold a digest for `id`. */
  private namesHolding(id: string): string[] {
    const file = resolveDirectoryKey(this.storePath);
    const same = (name: string): boolean =>
      name === this.key || (existsSync(name) && resolveDirectoryKey(name) === file);
    return [...readDigests(this.file)]
      .filter(([name, digests]) => digests.has(id) && same(name))
      .map(([name]) => name);
  }

  /**
   * Remove the digest of a grant under every name, as {@link forget} does: revoked in a copy of the folder, it does not
   * count in the folder it was approved in either. The digest of a request stays, also when its id was given for a
   * grant's: `approve` compares with it. False when a digest could not be removed or read.
   */
  private withdraw(id: string): boolean {
    if (!this.readable()) return false;
    const noted = [...readDigests(this.file).values()].some((digests) => digests.has(id));
    this.known = noted && !id.startsWith("perm_req_");
    if (!this.known) return true;
    return this.change((_digests, stores) => {
      for (const held of stores.values()) held.delete(id);
      return true;
    });
  }

  /** False when there is a record that this process may not read. None at all hides nothing. */
  private readable(): boolean {
    try {
      accessSync(this.file, constants.R_OK);
      return true;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      return code === "ENOENT" || code === "ENOTDIR";
    }
  }

  /** Change this store's digests under the file's lock. False when `change` says so, or the home cannot be written. */
  private change(change: (digests: Map<string, string>, stores: Digests) => boolean): boolean {
    const tmp = `${this.file}.tmp-${process.pid.toString(36)}`;
    try {
      mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
      return withFileLock(`${this.file}.lock`, () => {
        if (!this.readable()) return false; // written anew, it would lose what the other stores noted
        const stores = readDigests(this.file);
        const digests = stores.get(this.key) ?? new Map<string, string>();
        if (!change(digests, stores)) return false;
        stores.set(this.key, digests);
        const oldest = Date.now() - DECIDED_KEPT_MS;
        for (const held of stores.values())
          for (const [id, digest] of held)
            if (Date.parse(digest.split(DECIDED)[1] ?? "") < oldest) held.delete(id);
        const saved = Object.fromEntries(
          [...stores]
            .filter(([, held]) => held.size > 0)
            .map(([key, held]) => [key, Object.fromEntries(held)]),
        );
        writeFileSync(tmp, `${JSON.stringify({ version: 1, stores: saved }, null, 2)}\n`, {
          mode: 0o600,
        });
        renameSync(tmp, this.file);
        return true;
      });
    } catch {
      try {
        rmSync(tmp, { force: true });
      } catch {
        // Nothing was written there: the home is not a directory, or cannot be entered.
      }
      return false;
    }
  }
}
