/**
 * A git worktree of its own for each agent of a swarm that writes.
 *
 * Agents that write side by side in one folder are in each other's way: one runs the tests while another has half a file on the
 * disk. Here each of them gets a checkout of its own on a branch of its own (`omega/chat/swarm-…/<part>-…`), with its file
 * tools and its commands rooted in it. What it made is saved as a commit on that branch as soon as it ends, and its checkout
 * goes: so a swarm of a hundred agents never has more checkouts on the disk than agents that work now.
 *
 * - All of them begin from the same state: the last commit with what the person has not committed yet. A part that depends on
 *   others begins from their work, whoever of them was done first.
 * - At the end the work is joined in the order of the parts. Work that fits together comes in. Where two agents changed the
 *   same lines neither of them wins: both stay on their branches, with a worktree and a patch, and the answer names the lines'
 *   files, the parts and the branches. The same holds where the person changed these lines meanwhile.
 * - Nothing is written into a folder without a yes, and nothing of the person's is written over.
 * - A checkout is removed only when a commit on its branch has all that it held, and a branch only when its work has arrived.
 * - An agent that only reads gets none. Outside a git repository there are none at all, and the swarm works as before.
 */
import { existsSync, lstatSync, realpathSync } from "node:fs";
import {
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  rmdir,
  statfs,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { snapshotOfCheckout } from "../chat/background-worktree-base.js";
import {
  backgroundWorktreesOf,
  type ChatBackgroundWorktree,
  ignoredInWorktree,
  prepareBackgroundWorktree,
  reasonToKeepWorktree,
  removeBackgroundWorktree,
  sanitizeRefPart,
} from "../chat/background-worktrees.js";
import {
  hasHiddenApprovalText,
  stringifyTerminalSafeJson,
} from "../chat/terminal-text-sanitizer.js";
import { eachWithGit } from "../chat/git-exec.js";
import type { ChatConfirmRequest } from "../chat/types.js";
import { createPrefixedIdentifier } from "../identifiers.js";
import { type SocietyMemberWorktree, WORKTREE_FILES_TOLD } from "./contract.js";
import {
  bytesAsLeft,
  changesBetween,
  commitOfChanges,
  firstLine,
  folderNow,
  git,
  gitLine,
  type HeldPart,
  IS_REPOSITORY,
  type JoinedParts,
  joinParts,
  type PartToJoin,
  savePatchOf,
  type TargetFolder,
  type WorktreeChange,
  writeInto,
} from "./society-worktree-git.js";
import type {
  FixedSocietyMemberRunner,
  FixedSocietyMemberRunnerInput,
} from "./tool-member-runner.js";

/**
 * Who gets a worktree of its own.
 *
 * - `auto`: every agent that writes, as soon as two of them do, or another swarm writes in the same repository, or the part
 *   asks for one.
 * - `per-agent`: every agent that writes.
 * - `shared`: none; they write into one copy together.
 * - `none`: none.
 */
export type SocietyWorktreePolicy = "auto" | "per-agent" | "shared" | "none";
export const SOCIETY_WORKTREE_POLICIES: readonly SocietyWorktreePolicy[] = [
  "auto",
  "per-agent",
  "shared",
  "none",
];
export const DEFAULT_SOCIETY_WORKTREE_POLICY: SocietyWorktreePolicy = "auto";

/** The most checkouts of one swarm on the disk at once, whatever its width. */
export const MOST_WORKTREES_AT_ONCE = 32;

export interface SocietyWorktreePart {
  readonly id: string;
  /** Whether it changes files. */
  readonly writes: boolean;
  /**
   * The files and folders that are its own, from the top of the open folder. Only these come in; what else its commands left
   * stays on its branch. Absent: all that it changed is its work.
   */
  readonly files?: readonly string[];
  readonly dependsOn?: readonly string[];
  /** It wants a worktree of its own, also when nobody else writes. */
  readonly ownWorktree?: boolean;
}

/** Whether the writing agents of a swarm get worktrees of their own, and why. */
export function decideSocietyWorktrees(input: {
  readonly policy?: SocietyWorktreePolicy | undefined;
  readonly parts: readonly Pick<SocietyWorktreePart, "writes" | "ownWorktree">[];
  /** Agents of other swarms that write in the same repository now. */
  readonly otherWriters?: number;
  /** Why no worktree can be made here. */
  readonly whyNot?: string | undefined;
}): { readonly kind: "per-agent" | "shared" | "none"; readonly why: string } {
  const { policy = DEFAULT_SOCIETY_WORKTREE_POLICY, parts, otherWriters = 0, whyNot } = input;
  const writers = parts.filter(({ writes }) => writes);
  if (policy === "none") return { kind: "none", why: "worktrees are switched off" };
  if (writers.length === 0) return { kind: "none", why: "no agent writes" };
  if (policy === "shared") return { kind: "shared", why: "the agents share one copy" };
  if (whyNot !== undefined) return { kind: "shared", why: whyNot };
  if (policy === "per-agent") return { kind: "per-agent", why: "every agent that writes gets one" };
  if (writers.length > 1) return { kind: "per-agent", why: `${writers.length} agents write` };
  if (otherWriters > 0)
    return { kind: "per-agent", why: "another swarm writes in this repository" };
  return writers.some(({ ownWorktree }) => ownWorktree === true)
    ? { kind: "per-agent", why: "its part asks for one" }
    : { kind: "shared", why: "one agent writes, and nobody else does" };
}

/** What an agent works in. */
export interface SocietyWorktreeLane {
  readonly partId: string;
  /** The top of its checkout. */
  readonly worktreePath: string;
  /** The open folder in its checkout: where its tools and commands are rooted. */
  readonly root: string;
  readonly branch: string;
  /** Whether it may run commands: only where a kernel keeps them out of the repository and of every other checkout. */
  readonly runsCommands: boolean;
  /** For its instructions. */
  readonly note: string;
  readonly identity: SocietyMemberWorktree;
}

/** News of the worktree of one part. */
export interface SocietyWorktreeNews {
  readonly partId: string;
  readonly memberId?: string;
  /** The team that the member belongs to (core's node id). */
  readonly teamId?: string;
  readonly worktree: SocietyMemberWorktree;
}

/** Work that is kept outside of the folder, and where. */
export interface KeptSocietyWork {
  readonly part: string;
  readonly why: string;
  readonly files: readonly string[];
  readonly branch: string;
  /** A checkout of the branch, when there is one. */
  readonly worktreePath?: string;
  readonly patch?: string;
}

/** Files that several parts changed in ways that do not fit together. */
export interface SocietyWorktreeConflict {
  readonly paths: readonly string[];
  /** The parts, in their order. One alone is in conflict with what the folder has now. */
  readonly parts: readonly string[];
  readonly withFolder: boolean;
  readonly why: string;
}

export interface SocietyWorktreesOutcome {
  readonly runId: string;
  /** Whether a person was asked, and whether the files were written. */
  readonly asked: boolean;
  readonly approved: boolean;
  /** Parts whose work is in the folder now. */
  readonly merged: readonly string[];
  /** Files written into the folder, from its top. */
  readonly added: readonly string[];
  readonly changed: readonly string[];
  readonly deleted: readonly string[];
  /** Of all that was written: `3 files changed, 40 insertions(+)`. */
  readonly diffStat: string;
  readonly conflicts: readonly SocietyWorktreeConflict[];
  /** Work that did not come in: held back, refused, or of an agent that did not finish. */
  readonly kept: readonly KeptSocietyWork[];
  /** Changes of a part outside its own files, and what no commit can hold. */
  readonly leftOut: readonly {
    readonly part: string;
    readonly paths: readonly string[];
    readonly why: string;
  }[];
  /** The branch that holds all the joined work when it was not taken. */
  readonly joinedBranch?: string;
  readonly members: readonly SocietyWorktreeNews[];
  /** One line for a person. */
  readonly status: string;
}

export interface SettleSocietyWorktreesInput {
  /** Where the work goes. The open folder unless given: another folder is a copy of it. */
  readonly into?: string;
  /** Asked once, with all files, before one is written. Absent: nobody can answer, and nothing is written. */
  readonly confirm?: (request: ChatConfirmRequest) => Promise<boolean>;
  /** Why a file may not come in, from the top of the folder; its part then stays out. */
  readonly refuses?: (file: string) => string | undefined;
  /** The run was stopped: everything is kept, nothing is written. */
  readonly stopped?: boolean;
}

export interface SocietyWorktrees {
  readonly runId: string;
  /** Whether the agents that write get worktrees of their own now, and why. */
  decision(): ReturnType<typeof decideSocietyWorktrees>;
  /**
   * Parts that joined the swarm while it runs. Throws for an id that is taken. `atOnce`: so many can work at the same time from now
   * on, when that is more than before.
   */
  addParts(parts: readonly SocietyWorktreePart[], atOnce?: number): void;
  /** Runs the work of a part in its worktree, and saves what it left there. Without one for this part `lane` is undefined. */
  inWorktree<Result>(
    partId: string,
    work: (lane: SocietyWorktreeLane | undefined) => Promise<Result>,
    who?: { readonly memberId?: string; readonly teamId?: string; readonly signal?: AbortSignal },
  ): Promise<Result>;
  /** The same around a member runner: the member finds its worktree as its work directory. */
  around(runner: FixedSocietyMemberRunner): FixedSocietyMemberRunner;
  /** The worktree that a part works in now. */
  readonly laneOf: (partId: string) => SocietyWorktreeLane | undefined;
  worktreeOf(partId: string): SocietyMemberWorktree | undefined;
  /** Checkouts on the disk now, and the most there ever were. */
  onDisk(): { readonly now: number; readonly most: number };
  /** Joins the work of all parts that are done and brings it into the folder. Once. */
  settle(input: SettleSocietyWorktreesInput): Promise<SocietyWorktreesOutcome>;
  /** After {@link settle} into a copy: whether the copy has come into the person's folder. Only then the branches go. */
  landed(arrived: boolean): Promise<string | undefined>;
}

export interface StartSocietyWorktreesInput {
  readonly workspaceRoot: string;
  readonly parts: readonly SocietyWorktreePart[];
  readonly policy?: SocietyWorktreePolicy;
  readonly runId?: string;
  /** How many agents work at once. */
  readonly atOnce?: number;
  readonly onChange?: (news: SocietyWorktreeNews) => void;
  /**
   * Whether commands that run in the checkout at `root` can change nothing in `places`: the repository's own `.git`, which all checkouts
   * share, the folder of the person, and the other checkouts. Asked for each checkout. Without it no agent runs commands.
   */
  readonly keepsCommandsOutOf?: (root: string, places: readonly string[]) => boolean;
  /** Free space, for tests. */
  readonly space?: (folder: string) => Promise<FreeSpace>;
}

export interface FreeSpace {
  readonly bytes: number;
  /** Undefined where the disk does not count them. */
  readonly files: number | undefined;
}

const SWARM = "swarm-";
/** The commit that the parts of a swarm begin from, when the folder has changes that are not committed. */
const BEGINS = "omega: where a swarm begins";
const OWNER_FILE = "owner.json";
/** Omega's own state is never the work of an agent. */
const OMEGA_STATE = "**/.omega/**";
/** So much of the disk stays free for everything else. */
const BYTES_LEFT_FREE = 512 * 1024 ** 2;
const FILES_LEFT_FREE = 10_000;
/** Git makes several checkouts of one repository at the same time, but more of them only wait for each other. */
const CHECKOUTS_MADE_AT_ONCE = 4;
const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** Places that are given in the order they were asked for. */
class Places {
  private taken = 0;
  private readonly waiting: (() => void)[] = [];
  constructor(private size: number) {}

  /** Never makes it narrower. Whoever waits for a place that is new gets it at once. */
  widen(size: number): void {
    this.size = Math.max(this.size, size);
    while (this.taken < this.size && this.waiting.length > 0) {
      this.taken += 1;
      this.waiting.shift()!();
    }
  }

  async take(signal?: AbortSignal): Promise<void> {
    if (signal?.aborted === true) throw stoppedBy(signal);
    if (this.taken < this.size) {
      this.taken += 1;
      return;
    }
    await new Promise<void>((resolve, reject) => {
      const go = (): void => {
        signal?.removeEventListener("abort", stop);
        resolve();
      };
      const stop = (): void => {
        this.waiting.splice(this.waiting.indexOf(go), 1);
        reject(stoppedBy(signal!));
      };
      this.waiting.push(go);
      signal?.addEventListener("abort", stop, { once: true });
    });
  }

  give(): void {
    const next = this.waiting.shift();
    if (next === undefined) this.taken -= 1;
    else next();
  }

  async hold<Result>(work: () => Promise<Result>, signal?: AbortSignal): Promise<Result> {
    await this.take(signal);
    try {
      return await work();
    } finally {
      this.give();
    }
  }
}

function stoppedBy(signal: AbortSignal): Error {
  if (signal.reason instanceof Error) return signal.reason;
  const error = new Error("The agent was stopped.");
  error.name = "AbortError";
  return error;
}

/** What is going on in a repository, across all swarms of this process. */
class Repository {
  readonly making = new Places(CHECKOUTS_MADE_AT_ONCE);
  /** The runs, each with the number of its parts that write and are not over. */
  readonly writing = new Map<string, () => number>();
}
const repositories = new Map<string, Repository>();
const repositoryOf = (top: string): Repository => {
  const known = repositories.get(top) ?? new Repository();
  repositories.set(top, known);
  return known;
};

/** Two swarms do not bring their work into one folder at the same moment. */
const settling = new Map<string, Promise<unknown>>();
async function oneAfterTheOther<Result>(
  folder: string,
  work: () => Promise<Result>,
): Promise<Result> {
  const before = settling.get(folder) ?? Promise.resolve();
  const mine = before.then(work, work);
  const quiet = mine.then(
    () => undefined,
    () => undefined,
  );
  settling.set(folder, quiet);
  try {
    return await mine;
  } finally {
    if (settling.get(folder) === quiet) settling.delete(folder);
  }
}

/** Where the open folder lies in its repository. */
interface Home {
  readonly top: string;
  readonly prefix: string;
}

interface Lane {
  readonly part: SocietyWorktreePart;
  readonly name: string;
  state: "waiting" | "working" | "over";
  memberId?: string;
  teamId?: string;
  worktree?: ChatBackgroundWorktree;
  /** Its checkout is on the disk and counted. */
  isOnDisk: boolean;
  /** What it began from, and the parts whose work is in that. */
  start?: string;
  startHolds: ReadonlySet<string>;
  /** Parts that it depends on and that do not fit together: its agent is told. */
  apart: readonly string[];
  /** All that it left, on its branch. */
  saved?: string;
  /** What of it may come in, on `start`. */
  tip?: string;
  changes: readonly WorktreeChange[];
  mayCome: readonly WorktreeChange[];
  holds: ReadonlySet<string>;
  asLeft: ReadonlyMap<string, string>;
  diffStat: string;
  /** Why its work does not come in. */
  failed?: string;
  /** Why its checkout had to stay. */
  stays?: string;
  ignored: string;
  fate?: SocietyMemberWorktree["state"];
  readonly links: string[];
  runsCommands: boolean;
}

const WRITES = /^(?:implement|fix|package)$/u;

/** Finds out where the folder lies, and why no worktree can be made of it. */
async function homeOf(workspaceRoot: string): Promise<Home | { readonly whyNot: string }> {
  try {
    const [top = "", prefix = ""] = (
      await git(workspaceRoot, ["rev-parse", "--show-toplevel", "--show-prefix"])
    ).split("\n");
    if (top === "") return { whyNot: "this folder is not in a git repository" };
    const head = await gitLine(top, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]).catch(
      () => "",
    );
    return head === "" ? { whyNot: "this repository has no commit yet" } : { top, prefix };
  } catch (error) {
    return /not a git repository/u.test(messageOf(error))
      ? { whyNot: "this folder is not in a git repository" }
      : { whyNot: `git does not work here (${firstLine(error)})` };
  }
}

/** Why agents cannot get worktrees of their own in this folder; undefined where they can. */
export async function whyNoSocietyWorktrees(workspaceRoot: string): Promise<string | undefined> {
  const home = await homeOf(path.resolve(workspaceRoot));
  return "whyNot" in home ? home.whyNot : undefined;
}

/**
 * Starts the worktrees of a swarm. It never throws because of git: where no worktree can be made, `decision()` says why, and
 * every part runs without one.
 */
export async function startSocietyWorktrees(
  input: StartSocietyWorktreesInput,
): Promise<SocietyWorktrees> {
  const workspaceRoot = path.resolve(input.workspaceRoot);
  const runId = input.runId ?? createPrefixedIdentifier("swarm");
  const session = sanitizeRefPart(runId.startsWith(SWARM) ? runId : `${SWARM}${runId}`);
  const mayIsolate = input.policy !== "none" && input.policy !== "shared";
  const home = mayIsolate ? await homeOf(workspaceRoot) : { whyNot: "" };
  const run = new Run(input, workspaceRoot, runId, session, "top" in home ? home : undefined);
  if ("whyNot" in home && home.whyNot !== "") run.whyNot = home.whyNot;
  run.addParts(input.parts);
  if ("top" in home) {
    await saveOrphanedSocietyWorktrees({ workspaceRoot }).catch(() => []);
    await run.makeFirst();
  }
  return run;
}

class Run implements SocietyWorktrees {
  whyNot: string | undefined;
  private readonly lanes = new Map<string, Lane>();
  private readonly names = new Set<string>();
  private readonly places: Places;
  private readonly repository: Repository | undefined;
  private readonly target: TargetFolder | undefined;
  private base: Promise<string> | undefined;
  private size: Promise<FreeSpace> | undefined;
  private modules: Promise<readonly string[]> | undefined;
  /** The `.git` that all checkouts share. */
  private shared: Promise<string> | undefined;
  private hasOwner: Promise<void> | undefined;
  private isSettled = false;
  private live = 0;
  /** Checkouts that are being made: the disk does not show them yet. */
  private promised = 0;
  private most = 0;
  private freed: (() => void)[] = [];
  private joined: { readonly commit: string; readonly lanes: readonly Lane[] } | undefined;

  constructor(
    private readonly input: StartSocietyWorktreesInput,
    private readonly workspaceRoot: string,
    readonly runId: string,
    private readonly session: string,
    home: Home | undefined,
  ) {
    const { atOnce = MOST_WORKTREES_AT_ONCE } = input;
    this.places = new Places(Math.max(1, Math.min(MOST_WORKTREES_AT_ONCE, Math.floor(atOnce))));
    if (home === undefined) return;
    this.target = { ...home, folder: workspaceRoot };
    this.repository = repositoryOf(home.top);
    this.repository.writing.set(
      runId,
      () =>
        [...this.lanes.values()].filter(({ part, state }) => part.writes && state !== "over")
          .length,
    );
  }

  decision(): ReturnType<typeof decideSocietyWorktrees> {
    const others = [...(this.repository?.writing ?? [])].filter(([id]) => id !== this.runId);
    return decideSocietyWorktrees({
      policy: this.input.policy,
      parts: [...this.lanes.values()].map(({ part }) => part),
      otherWriters: others.reduce((sum, [, count]) => sum + count(), 0),
      whyNot: this.whyNot,
    });
  }

  addParts(parts: readonly SocietyWorktreePart[], atOnce = 1): void {
    if (this.isSettled) throw new Error("This swarm is over: no part can join it.");
    const ids = parts.map(({ id }) => id);
    const taken = ids.find((id, at) => this.lanes.has(id) || ids.indexOf(id) !== at);
    if (taken !== undefined)
      throw new Error(`This swarm has a part ${JSON.stringify(taken)} already.`);
    for (const part of parts) this.laneFor(part);
    this.places.widen(Math.min(MOST_WORKTREES_AT_ONCE, Math.floor(atOnce)));
  }

  private laneFor(part: SocietyWorktreePart): Lane {
    const readable =
      sanitizeRefPart(part.id)
        .replace(/\.{2,}/gu, "-")
        .replace(/^\.+/u, "") || "part";
    let name = readable;
    for (let nth = 2; this.names.has(name); nth += 1) name = `${readable}-${nth}`;
    this.names.add(name);
    const lane: Lane = {
      part,
      name,
      state: "waiting",
      isOnDisk: false,
      startHolds: new Set(),
      apart: [],
      changes: [],
      mayCome: [],
      holds: new Set(),
      asLeft: new Map(),
      diffStat: "",
      ignored: "",
      links: [],
      runsCommands: false,
    };
    this.lanes.set(part.id, lane);
    return lane;
  }

  /** The first worktree is made at once: where none can be made, all agents share a copy instead of failing one by one. */
  async makeFirst(): Promise<void> {
    if (this.decision().kind !== "per-agent") return;
    const first = [...this.lanes.values()].find(
      ({ part }) => part.writes && (part.dependsOn ?? []).length === 0,
    );
    if (first === undefined) return;
    try {
      await this.open(first);
    } catch (error) {
      this.whyNot = `no worktree could be made (${firstLine(error)})`;
      this.release();
    }
  }

  readonly laneOf = (partId: string): SocietyWorktreeLane | undefined => {
    const lane = this.lanes.get(partId);
    return lane?.state === "working" && lane.isOnDisk ? this.told(lane) : undefined;
  };

  worktreeOf(partId: string): SocietyMemberWorktree | undefined {
    const lane = this.lanes.get(partId);
    return lane?.worktree === undefined || lane.state === "waiting" ? undefined : identityOf(lane);
  }

  onDisk(): { readonly now: number; readonly most: number } {
    return { now: this.live, most: this.most };
  }

  around(runner: FixedSocietyMemberRunner): FixedSocietyMemberRunner {
    return async (input) => {
      const partId = this.partOf(input);
      const { assignee: memberId, societyId: teamId, signal } = input;
      return this.inWorktree(
        partId,
        async (lane) =>
          runner(
            lane === undefined
              ? input
              : {
                  ...input,
                  context: {
                    ...input.context,
                    workDirectory: lane.root,
                    workDirectoryIsCopy: true,
                  },
                },
          ),
        { memberId, teamId, ...(signal === undefined ? {} : { signal }) },
      );
    };
  }

  /** A part that nobody announced is taken by its role. A team below this one can use an id once more. */
  private partOf({ subtaskId, societyId, context }: FixedSocietyMemberRunnerInput): string {
    const known = this.lanes.get(subtaskId);
    const isOfAnother = known?.teamId !== undefined && known.teamId !== societyId;
    const id = isOfAnother ? `${societyId}/${subtaskId}` : subtaskId;
    if (!this.lanes.has(id) && !this.isSettled) {
      const { role, dependsOn } = context.subtask;
      this.laneFor({ id, writes: WRITES.test(role), dependsOn });
    }
    return id;
  }

  async inWorktree<Result>(
    partId: string,
    work: (lane: SocietyWorktreeLane | undefined) => Promise<Result>,
    who: {
      readonly memberId?: string;
      readonly teamId?: string;
      readonly signal?: AbortSignal;
    } = {},
  ): Promise<Result> {
    const lane = this.lanes.get(partId);
    if (lane === undefined || this.isSettled) return work(undefined);
    if (who.memberId !== undefined) lane.memberId = who.memberId;
    if (who.teamId !== undefined) lane.teamId = who.teamId;
    if (!lane.part.writes || (this.decision().kind !== "per-agent" && !lane.isOnDisk)) {
      lane.state = "working";
      try {
        return await work(undefined);
      } finally {
        lane.state = "over";
      }
    }
    if (lane.state === "working") throw new Error(`Part ${partId} is being worked on already.`);
    if (!lane.isOnDisk) await this.open(lane, who.signal);
    lane.state = "working";
    this.tell(lane);
    let failed: string | undefined;
    try {
      return await work(this.told(lane));
    } catch (error) {
      failed =
        who.signal?.aborted === true
          ? "its agent was stopped"
          : `its agent ended with an error: ${firstLine(error)}`;
      throw error;
    } finally {
      await this.close(lane, failed);
    }
  }

  private rootOf(lane: Lane): string {
    return path.join(lane.worktree!.path, ...this.target!.prefix.split("/"));
  }

  private told(lane: Lane): SocietyWorktreeLane {
    const { path: worktreePath, branch } = lane.worktree!;
    const root = this.rootOf(lane);
    return {
      partId: lane.part.id,
      worktreePath,
      root,
      branch,
      runsCommands: lane.runsCommands,
      note: this.noteFor(lane, root),
      identity: identityOf(lane),
    };
  }

  private noteFor(lane: Lane, root: string): string {
    const { branch } = lane.worktree!;
    const apart = lane.apart.map((id) => {
      const other = this.lanes.get(id)!;
      return `${id} on ${other.worktree!.branch} (${other.mayCome
        .map(({ path: file }) => file)
        .slice(0, 8)
        .join(", ")})`;
    });
    return [
      `You work in your own git worktree (${root}), on your own branch (${branch}). Nobody else writes in it, and nothing you do in it changes the user's folder.`,
      lane.runsCommands
        ? "Your file tools act only inside it: a path that leaves it is refused. Commands start in it, so build and test your part there. Nothing outside of it can be written, installed packages (node_modules) and the repository's own .git included."
        : "Your file tools act only inside it: a path that leaves it is refused. No commands run here, for this computer cannot keep them inside your worktree: say in your answer what has to be run to check your part.",
      "Leave your files as they are when you are done: Omega saves them, joins the work of all agents and brings it in. Do not switch branches, push, or change another worktree.",
      ...(apart.length > 0
        ? [
            `These parts that yours builds on changed the same lines, so their work is not in your worktree: ${apart.join("; ")}. ${
              lane.runsCommands
                ? "Bring them together: read a file with \`git show <branch>:<path>\`, or merge each branch with \`git merge\`, settle every conflict and commit the merge."
                : "Build on what you see, and name in your answer what does not fit."
            }`,
          ]
        : []),
    ].join(" ");
  }

  private tell(lane: Lane): void {
    if (lane.worktree === undefined) return;
    try {
      this.input.onChange?.(newsOf(lane));
    } catch {
      // Whoever listens does not stop an agent.
    }
  }

  /** The state that all parts begin from, taken once. */
  private async baseCommit(): Promise<string> {
    this.base ??= snapshotOfCheckout(this.target!.top, BEGINS, {
      leaveOut: [OMEGA_STATE],
      headWhenClean: true,
    });
    return this.base;
  }

  /** What a part begins from: the common state, and on it the work of the parts that it names. */
  private async startOf(lane: Lane): Promise<void> {
    const base = await this.baseCommit();
    if (lane.saved !== undefined) return; // it goes on where it was
    const wanted = new Set<Lane>();
    const add = (id: string): void => {
      const other = this.lanes.get(id);
      if (other === undefined || other === lane || wanted.has(other)) return;
      if (other.tip !== undefined && other.failed === undefined) wanted.add(other);
      for (const next of other.part.dependsOn ?? []) add(next);
    };
    for (const id of lane.part.dependsOn ?? []) add(id);
    lane.start = base;
    if (wanted.size === 0) return;
    const parts = [...this.lanes.values()].filter((one) => wanted.has(one)).map(toJoin);
    const { commit, joined, held } = await joinParts({
      top: this.target!.top,
      now: base,
      ofFolder: new Set(),
      parts,
    });
    lane.start = commit;
    lane.startHolds = new Set(joined);
    lane.apart = parts.map(({ id }) => id).filter((id) => held.has(id));
  }

  private async open(lane: Lane, signal?: AbortSignal): Promise<void> {
    const { top, prefix } = this.target!;
    await this.places.take(signal);
    let isCounted = false;
    let isPromised = false;
    try {
      const isThere = lane.stays !== undefined && existsSync(lane.worktree!.path);
      if (!isThere) {
        await this.startOf(lane);
        await this.waitForRoom(signal);
        this.promised += 1;
        isPromised = true;
      }
      this.live += 1;
      this.most = Math.max(this.most, this.live);
      isCounted = true;
      if (isThere) {
        // It could not go the last time: its agent goes on in it.
        delete lane.stays;
        lane.isOnDisk = true;
        return;
      }
      const old = lane.worktree;
      const taskId = old === undefined ? lane.name : `${lane.name}-again`;
      const commit = lane.saved ?? lane.start!;
      const made = await this.repository!.making.hold(async () => {
        const make = async () =>
          prepareBackgroundWorktree({
            workspaceRoot: top,
            sessionId: this.session,
            taskId,
            base: {
              commit,
              from: lane.startHolds.size > 0 ? [...lane.startHolds].join(", ") : "the open folder",
            },
          });
        const first = await make();
        // Another git can hold a lock for a moment.
        return first.ok || !/lock/iu.test(first.reason) ? first : make();
      }, signal);
      if (!made.ok) throw new Error(`This agent got no worktree of its own: ${made.reason}`);
      lane.worktree = made.worktree;
      lane.isOnDisk = true;
      // The branch from before is in the new one.
      if (old !== undefined && lane.saved !== undefined)
        await this.dropBranch(old.branch, lane.saved);
      await (this.hasOwner ??= this.writeOwner());
      if (prefix !== "") await mkdir(this.told(lane).root, { recursive: true });
      lane.runsCommands = await this.mayRunCommands(lane);
      // Only commands need them.
      if (lane.runsCommands) await this.linkModules(lane);
    } catch (error) {
      if (lane.isOnDisk && lane.worktree !== undefined) {
        lane.state = "over";
        await this.askWhetherItStays(lane, lane.saved ?? lane.start!);
        await this.takeAway(lane);
      } else {
        if (isCounted) this.live -= 1;
        this.places.give();
      }
      throw error;
    } finally {
      if (isPromised) this.promised -= 1;
    }
  }

  /** Asked anew for each checkout: whether what its agent runs stays in it. */
  private async mayRunCommands(lane: Lane): Promise<boolean> {
    const { keepsCommandsOutOf } = this.input;
    if (keepsCommandsOutOf === undefined) return false;
    const { top } = this.target!;
    try {
      this.shared ??= gitLine(top, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
      return keepsCommandsOutOf(this.rootOf(lane), [
        await this.shared,
        top,
        backgroundWorktreesOf(top),
      ]);
    } catch {
      return false;
    }
  }

  /** Says whose checkouts these are, so that nobody takes them for the ones of a program that has ended. */
  private async writeOwner(): Promise<void> {
    const folder = path.join(backgroundWorktreesOf(this.target!.top), this.session);
    await writeFile(path.join(folder, OWNER_FILE), JSON.stringify({ pid: process.pid }), {
      mode: 0o600,
    });
  }

  private async waitForRoom(signal: AbortSignal | undefined): Promise<void> {
    const { top } = this.target!;
    const folder = backgroundWorktreesOf(top);
    await mkdir(folder, { recursive: true });
    const { space = freeSpace } = this.input;
    this.size ??= sizeOf(top, await this.baseCommit());
    const [needed, { bytes, files }] = await Promise.all([this.size, space(folder)]);
    const more = this.promised + 1;
    const has =
      bytes >= more * needed.bytes + BYTES_LEFT_FREE &&
      (files === undefined || files >= more * (needed.files ?? 0) + FILES_LEFT_FREE);
    if (has) return;
    if (this.live === 0)
      throw new Error(
        "This agent got no worktree of its own: there is not enough room on the disk for one",
      );
    // One of the others will be done, and its checkout goes.
    await new Promise<void>((resolve, reject) => {
      const stop = (): void => reject(stoppedBy(signal!));
      this.freed.push(() => {
        signal?.removeEventListener("abort", stop);
        resolve();
      });
      signal?.addEventListener("abort", stop, { once: true });
      if (signal?.aborted === true) stop();
    });
    await this.waitForRoom(signal);
  }

  /**
   * Installed packages are not in git, and nothing can be built or tested without them: the checkout links the ones of the
   * folder. A link is never part of the work, and it is made only where commands cannot write through it (`mayRunCommands`).
   */
  private async linkModules(lane: Lane): Promise<void> {
    const { top } = this.target!;
    this.modules ??= git(top, [
      "ls-files",
      "--others",
      "--ignored",
      "--exclude-standard",
      "--directory",
      "-z",
    ]).then(
      (out) =>
        out
          .split("\0")
          .map((name) => name.replace(/\/$/u, ""))
          .filter((name) => path.posix.basename(name) === "node_modules"),
      () => [],
    );
    for (const name of await this.modules) {
      const link = path.join(lane.worktree!.path, ...name.split("/"));
      const from = path.join(top, ...name.split("/"));
      // Another folder behind a link is not the one of this project, and no link is put outside of the checkout.
      if (!isOwnFolder(from, top) || !isOwnFolder(path.dirname(link), lane.worktree!.path))
        continue;
      if (existsSync(link)) continue;
      const made = await symlink(
        from,
        link,
        process.platform === "win32" ? "junction" : "dir",
      ).then(
        () => true,
        () => false,
      );
      if (made) lane.links.push(name);
    }
  }

  /** Saves what the agent left on its branch, and lets the checkout go. It never throws: what cannot be saved stays where it is. */
  private async close(lane: Lane, failed: string | undefined): Promise<void> {
    if (failed === undefined) delete lane.failed;
    else lane.failed = failed;
    try {
      await this.save(lane);
      await this.takeAway(lane);
    } catch (error) {
      lane.stays = firstLine(error);
      lane.failed ??= `its work could not be saved: ${lane.stays}`;
      this.checkoutIsNoLongerCounted(lane);
    }
    lane.state = "over";
    this.tell(lane);
  }

  private async save(lane: Lane): Promise<void> {
    const { top, prefix } = this.target!;
    const { path: checkout, branch } = lane.worktree!;
    const start = lane.start!;
    // The agent has ended, and no program of the project runs from here on: git's settings are read once.
    const quick = { readings: new Map<string, Promise<unknown>>() };
    const [gitDir = "", head = "", headTree = "", tip = ""] = (
      await gitLine(
        checkout,
        ["rev-parse", "--absolute-git-dir", "HEAD", "HEAD^{tree}", `refs/heads/${branch}`],
        quick,
      )
    ).split("\n");
    const going = ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-merge", "rebase-apply"];
    if (going.some((name) => existsSync(path.join(gitDir, name))))
      throw new Error("a merge or rebase in it has not ended");
    const own = lane.part.files?.map(
      (file) => `${prefix}${path.posix.normalize(file).replace(/\/$/u, "")}`,
    );
    // A file that the part was to write counts, also where git ignores it.
    const named = (own ?? []).filter((file) => isFileAt(path.join(checkout, ...file.split("/"))));
    const ignored =
      named.length === 0
        ? []
        : (
            await git(checkout, ["check-ignore", "-z", "--stdin"], {
              input: named.map((file) => `${file}\0`).join(""),
              allowedExitCodes: [1],
              ...quick,
            })
          )
            .split("\0")
            .filter(Boolean);
    // Its agent can have gone to another branch: what its own one has goes along.
    const isBehind =
      tip !== head &&
      (await gitLine(checkout, ["rev-list", "--max-count=1", tip, "--not", head], quick)) !== "";
    const saved = await snapshotOfCheckout(checkout, `omega: ${lane.part.id} of a swarm`, {
      leaveOut: [OMEGA_STATE, ...lane.links.map(globOf)],
      alsoIgnored: ignored,
      headWhenClean: !isBehind,
      known: { gitDir, head, headTree },
      ...quick,
      ...(isBehind ? { parents: [tip] } : {}),
    });
    lane.changes = await changesBetween(top, start, saved, quick);
    const [asLeft, stat, inIt] = await Promise.all([
      bytesAsLeft(checkout, lane.changes, quick),
      lane.changes.length === 0
        ? ""
        : gitLine(top, ["diff-tree", "--shortstat", start, saved], quick),
      // Its agent has committed nothing itself, so it has merged nothing either.
      head === (lane.saved ?? start) ? [] : this.partsMergedIn(saved, lane),
    ]);
    lane.asLeft = asLeft;
    lane.diffStat = stat;
    // Asked before the branch moves: afterwards a deleted file would look like one that is staged and not saved.
    await this.askWhetherItStays(lane, saved, quick);
    lane.saved = saved;
    await gitLine(top, ["update-ref", `refs/heads/${branch}`, saved], quick);
    // They are saved, so nobody has to be told that they went with the worktree.
    if (ignored.length > 0) await git(checkout, ["read-tree", saved], quick);
    lane.mayCome = lane.changes.filter(
      ({ path: file, mode }) =>
        mode !== IS_REPOSITORY &&
        (own === undefined || own.some((one) => file === one || file.startsWith(`${one}/`))),
    );
    const taken = new Set(lane.mayCome.map(({ path: file }) => file));
    const whole = inIt.filter((other) => other.mayCome.every(({ path: file }) => taken.has(file)));
    lane.holds = new Set([
      ...lane.startHolds,
      ...whole.flatMap(({ part, holds }) => [part.id, ...holds]),
    ]);
    if (lane.mayCome.length === 0 && lane.startHolds.size === 0) return;
    lane.tip =
      lane.mayCome.length === lane.changes.length && whole.length === inIt.length
        ? saved
        : await commitOfChanges(
            top,
            start,
            lane.mayCome,
            `omega: ${lane.part.id} of a swarm`,
            whole.map(({ tip }) => tip!),
          );
  }

  /** The parts whose branch its agent has merged itself. */
  private async partsMergedIn(saved: string, lane: Lane): Promise<readonly Lane[]> {
    const others = [...this.lanes.values()].filter(
      (one) => one !== lane && one.tip !== undefined && !lane.startHolds.has(one.part.id),
    );
    if (others.length === 0) return [];
    const inIt = new Set(
      (await git(this.target!.top, ["rev-list", saved, "--not", lane.start!])).split("\n"),
    );
    return others.filter(({ tip, saved: all }) => inIt.has(tip!) || inIt.has(all!));
  }

  private async askWhetherItStays(
    lane: Lane,
    saved: string,
    more: { readonly readings?: Map<string, Promise<unknown>> } = {},
  ): Promise<void> {
    const { path: checkout, branch } = lane.worktree!;
    const why = await reasonToKeepWorktree({
      worktree: { path: checkout, branch, baseCommit: saved },
      uncommittedSaved: true,
      ...more,
    });
    if (why === undefined) delete lane.stays;
    else lane.stays = why;
  }

  /** Removes the checkout, unless something in it is on no branch. */
  private async takeAway(lane: Lane): Promise<void> {
    const worktree = lane.worktree!;
    if (lane.stays !== undefined) {
      this.checkoutIsNoLongerCounted(lane);
      return;
    }
    for (const name of lane.links.splice(0))
      await unlink(path.join(worktree.path, ...name.split("/"))).catch(() => undefined);
    lane.ignored = await ignoredInWorktree(worktree.path, new Map());
    // The branch goes with it only when it has nothing on top of what the agent began from.
    const isGone = await removeBackgroundWorktree({
      workspaceRoot: this.target!.top,
      worktree: { ...worktree, baseRef: lane.start!, baseCommit: lane.start! },
    });
    if (!isGone && existsSync(worktree.path)) lane.stays = "it could not be removed";
    this.checkoutIsNoLongerCounted(lane);
  }

  private checkoutIsNoLongerCounted(lane: Lane): void {
    if (!lane.isOnDisk) return;
    lane.isOnDisk = false;
    this.live -= 1;
    this.places.give();
    for (const go of this.freed.splice(0)) go();
  }

  async settle(input: SettleSocietyWorktreesInput): Promise<SocietyWorktreesOutcome> {
    if (this.isSettled) throw new Error("The work of this swarm was brought in already.");
    this.isSettled = true;
    const lanes = [...this.lanes.values()];
    // Made for an agent that never began.
    for (const lane of lanes)
      if (lane.isOnDisk && lane.state === "waiting") {
        await this.askWhetherItStays(lane, lane.start!);
        await this.takeAway(lane);
      }
    const nothing = (status: string): SocietyWorktreesOutcome => ({
      ...EMPTY,
      runId: this.runId,
      members: lanes
        .filter((lane) => lane.worktree !== undefined && lane.state !== "waiting")
        .map(newsOf),
      status,
    });
    try {
      if (
        this.target === undefined ||
        !lanes.some(
          ({ saved, state, isOnDisk }) => saved !== undefined || (state === "working" && isOnDisk),
        )
      )
        return nothing("No agent worked in a worktree of its own.");
      const into = path.resolve(input.into ?? this.workspaceRoot);
      return await oneAfterTheOther(into, () =>
        this.bringIn({ ...this.target!, folder: into }, lanes, input),
      );
    } finally {
      this.release();
    }
  }

  private async bringIn(
    target: TargetFolder,
    lanes: readonly Lane[],
    { confirm, refuses, stopped = false }: SettleSocietyWorktreesInput,
  ): Promise<SocietyWorktreesOutcome> {
    const { top, prefix } = target;
    const inFolder = (file: string): string => file.slice(prefix.length);
    for (const lane of lanes)
      if (lane.state === "working" && lane.isOnDisk) {
        lane.failed = "its agent had not ended";
        lane.stays = "its agent can still be writing in it";
      }
    const done = lanes.filter(({ tip, failed }) => tip !== undefined && failed === undefined);
    const plan = async (): Promise<Plan> => {
      const base = await this.baseCommit();
      const paths = done.flatMap(({ mayCome }) => mayCome.map(({ path: file }) => file));
      const now = await folderNow(target, base, paths);
      const heldBefore = new Map<string, HeldPart>();
      for (const { part, mayCome } of done) {
        const no = mayCome.flatMap(({ path: file }) => {
          const why = now.blocked.get(file) ?? refuses?.(inFolder(file));
          return why === undefined ? [] : [{ file, why }];
        });
        if (no.length > 0)
          heldBefore.set(part.id, {
            paths: no.map(({ file }) => file),
            with: [],
            withFolder: now.blocked.has(no[0]!.file),
            why: no[0]!.why,
          });
      }
      const foldsCase =
        (await gitLine(top, ["config", "--type=bool", "--default=false", "core.ignoreCase"])) ===
        "true";
      const result = await joinParts({
        top,
        now: now.commit,
        ofFolder: now.changed,
        parts: done.map(toJoin),
        heldBefore,
        foldsCase,
      });
      return { now, result, changes: await changesBetween(top, now.commit, result.commit) };
    };
    let made = await plan();
    const hasWork = made.changes.length > 0;
    const isAsked = hasWork && !stopped && confirm !== undefined;
    let whyNot = !hasWork
      ? ""
      : stopped
        ? "the swarm was stopped"
        : confirm === undefined
          ? "nobody could be asked"
          : "";
    if (isAsked) {
      const request = await this.card(target, made, done);
      const isYes = await confirm!(request).then(
        (answer) => answer === true,
        () => false,
      );
      if (!isYes) whyNot = "it was not approved";
      else {
        // What is written is what was shown.
        const again = await plan();
        if (sameChanges(made.changes, again.changes)) made = again;
        else whyNot = "your folder changed at these files while the question was open";
      }
    }
    let written: readonly WorktreeChange[] = [];
    let failed: readonly { readonly path: string; readonly why: string }[] = [];
    if (hasWork && whyNot === "") {
      const joined = new Set(made.result.joined);
      const left = done.filter(({ part }) => joined.has(part.id));
      ({ written, failed } = await writeInto({
        target,
        changes: made.changes,
        hasReturns: made.now.hasReturns,
        asLeft: ({ path: file, blob }) =>
          left
            .find(
              ({ mayCome, asLeft }) =>
                asLeft.has(file) && mayCome.some((one) => one.path === file && one.blob === blob),
            )
            ?.asLeft.get(file),
      }));
      if (failed.length > 0)
        whyNot = `${shownName(inFolder(failed[0]!.path))} could not be written: ${failed[0]!.why}`;
    }
    const isIn = whyNot === "";
    return this.report({ target, lanes, made, written, isIn, whyNot, isAsked, stopped });
  }

  private async report(at: {
    readonly target: TargetFolder;
    readonly lanes: readonly Lane[];
    readonly made: Plan;
    readonly written: readonly WorktreeChange[];
    readonly isIn: boolean;
    readonly whyNot: string;
    readonly isAsked: boolean;
    readonly stopped: boolean;
  }): Promise<SocietyWorktreesOutcome> {
    const { target, lanes, made, written, isIn, whyNot } = at;
    const { top, prefix } = target;
    const inFolder = (file: string): string =>
      file.startsWith(prefix) ? file.slice(prefix.length) : `/${file}`;
    const joined = new Set(made.result.joined);
    const keptLanes: { readonly lane: Lane; readonly held: HeldPart | undefined }[] = [];
    const mergedLanes: Lane[] = [];
    for (const lane of lanes) {
      const { part, changes } = lane;
      if (lane.worktree === undefined || lane.state === "waiting") continue;
      const held = made.result.held.get(part.id);
      if (joined.has(part.id) || (lane.failed === undefined && held === undefined)) {
        if (changes.length === 0) lane.fate = "unchanged";
        else if (lane.mayCome.length === 0) lane.fate = "kept";
        else {
          lane.fate = isIn ? "merged" : "kept";
          mergedLanes.push(lane);
        }
        // Where it was not taken, the branch with everything has it.
        if (lane.stays === undefined && (changes.length === 0 || lane.mayCome.length > 0)) continue;
      } else lane.fate = held !== undefined ? "conflict" : "kept";
      if (changes.length === 0 && lane.stays === undefined) {
        lane.fate = "unchanged";
        continue;
      }
      keptLanes.push({ lane, held });
    }
    // The worktree of a conflict is there again, so that somebody can work in it.
    const again = new Set(
      keptLanes
        .filter(({ lane, held }) => held !== undefined && lane.stays === undefined)
        .slice(0, MOST_WORKTREES_AT_ONCE)
        .map(({ lane }) => lane),
    );
    const kept = await eachWithGit(keptLanes, async ({ lane, held }): Promise<KeptSocietyWork> => {
      const { part, changes } = lane;
      const { path: worktreePath, branch } = lane.worktree!;
      if (again.has(lane)) await this.repository!.making.hold(() => this.checkOutAgain(lane));
      const patch =
        lane.saved === undefined || changes.length === 0
          ? undefined
          : await savePatchOf({
              top,
              workspaceRoot: this.workspaceRoot,
              from: lane.start!,
              to: lane.saved,
              name: `${this.session}-${lane.name}`.slice(0, 120),
            });
      return {
        part: part.id,
        why:
          lane.failed ??
          (held !== undefined
            ? whyHeld(held, inFolder)
            : lane.stays !== undefined
              ? `its worktree stays: ${lane.stays}`
              : "nothing that it changed is among its own files"),
        files: changes.map(({ path: file }) => inFolder(file)),
        branch,
        ...(existsSync(worktreePath) ? { worktreePath } : {}),
        ...(patch === undefined ? {} : { patch }),
      };
    });
    this.joined = { commit: made.result.commit, lanes: mergedLanes };
    const isCopy = target.folder !== this.workspaceRoot;
    const joinedBranch = isIn && isCopy ? undefined : await this.landed(isIn);
    for (const lane of lanes) if (lane.state !== "waiting") this.tell(lane);
    const names = (status: WorktreeChange["status"]): string[] =>
      written.filter((one) => one.status === status).map((one) => inFolder(one.path));
    const conflicts = conflictsOf(made.result.held, lanes, inFolder);
    const leftOut = lanes.flatMap(({ part, changes, mayCome, ignored }) => {
      const stray = changes
        .filter((one) => !mayCome.includes(one))
        .map(({ path: file }) => inFolder(file));
      return [
        ...(stray.length > 0
          ? [
              {
                part: part.id,
                paths: stray,
                why: "it is not among the files of this part, so it stays on its branch",
              },
            ]
          : []),
        ...(ignored !== ""
          ? [
              {
                part: part.id,
                paths: [ignored],
                why: "git ignores it, so it went with the worktree",
              },
            ]
          : []),
      ];
    });
    const mergedIds = isIn ? mergedLanes.map(({ part }) => part.id) : [];
    return {
      runId: this.runId,
      asked: at.isAsked,
      approved: isIn && written.length > 0,
      merged: mergedIds,
      added: names("added"),
      changed: names("changed"),
      deleted: names("deleted"),
      diffStat:
        isIn && written.length > 0
          ? await gitLine(top, ["diff-tree", "--shortstat", made.now.commit, made.result.commit])
          : "",
      conflicts,
      kept,
      leftOut,
      ...(joinedBranch === undefined ? {} : { joinedBranch }),
      members: lanes
        .filter((lane) => lane.worktree !== undefined && lane.state !== "waiting")
        .map(newsOf),
      status: statusOf({
        merged: mergedIds.length,
        files: written.length,
        conflicts,
        kept,
        whyNot,
        joinedBranch,
      }),
    };
  }

  async landed(arrived: boolean): Promise<string | undefined> {
    const { joined } = this;
    if (joined === undefined || joined.lanes.length === 0) return undefined;
    this.joined = undefined;
    const { top } = this.target!;
    let branch: string | undefined;
    if (!arrived) {
      // One branch with everything instead of one for each agent.
      branch = `omega/chat/${this.session}/all`;
      await gitLine(top, [
        "update-ref",
        `refs/heads/${branch}`,
        joined.commit,
        "0".repeat(joined.commit.length),
      ]);
    }
    for (const lane of joined.lanes) {
      const hasMore = lane.mayCome.length < lane.changes.length;
      if (!hasMore && lane.stays === undefined && !existsSync(lane.worktree!.path))
        await this.dropBranch(lane.worktree!.branch, lane.saved!);
    }
    return branch;
  }

  /** Deletes one of this swarm's branches, and only while it is still what the swarm made of it. */
  private async dropBranch(branch: string, saved: string): Promise<void> {
    if (!branch.startsWith(`omega/chat/${this.session}/`)) return;
    await gitLine(this.target!.top, ["update-ref", "-d", `refs/heads/${branch}`, saved]).catch(
      () => "",
    );
  }

  private async checkOutAgain(lane: Lane): Promise<void> {
    const { path: checkout, branch } = lane.worktree!;
    if (existsSync(checkout)) return;
    await mkdir(path.dirname(checkout), { recursive: true }).catch(() => undefined);
    await git(this.target!.top, ["worktree", "add", checkout, branch]).catch(() => undefined);
  }

  private async card(
    target: TargetFolder,
    { result, changes }: Plan,
    done: readonly Lane[],
  ): Promise<ChatConfirmRequest> {
    const inFolder = (file: string): string => shownName(file.slice(target.prefix.length));
    const joined = new Set(result.joined);
    const lines = [
      `The work of ${plural(joined.size, "agent")}, each from a worktree of its own (${plural(changes.length, "file")}):`,
      ...changes.map(({ path: file, status, mode }) => {
        const more =
          mode === "120000"
            ? " (a link)"
            : mode === "100755" && status === "added"
              ? " (a program)"
              : "";
        return `  ${status.padEnd(8)} ${inFolder(file)}${more}`;
      }),
      ...done
        .filter(({ part, mayCome }) => joined.has(part.id) && mayCome.length > 0)
        .map(
          ({ part, diffStat, worktree }) =>
            `${shownName(part.id)}: ${diffStat} (${worktree!.branch})`,
        ),
    ];
    if (result.held.size > 0) {
      lines.push(
        `Not among them (${plural(result.held.size, "part")}), and kept on their branches:`,
      );
      for (const [id, held] of result.held)
        lines.push(
          `  ${shownName(id)}: ${whyHeld(held, (file) => file.slice(target.prefix.length))}`,
        );
    }
    return {
      command: `bring in ${plural(changes.length, "file")} from ${plural(joined.size, "agent")}`,
      risk: "high",
      factor: "file_edit",
      kind: "file_edit",
      tool: "society_worktrees",
      detail: lines.join("\n"),
      grants: [],
      workspaceContained: true,
    };
  }

  /** No longer among those that write, and nothing of its folder stays when it is empty. */
  release(): void {
    this.repository?.writing.delete(this.runId);
    if (this.target === undefined) return;
    const { top } = this.target;
    const folder = path.join(backgroundWorktreesOf(top), this.session);
    void (async () => {
      const left = await readdir(folder).catch(() => []);
      if (left.some((name) => name !== OWNER_FILE)) return;
      await rm(path.join(folder, OWNER_FILE), { force: true });
      await rmdir(folder);
    })().catch(() => undefined);
  }
}

interface Plan {
  readonly now: Awaited<ReturnType<typeof folderNow>>;
  readonly result: JoinedParts;
  readonly changes: readonly WorktreeChange[];
}

const EMPTY = {
  asked: false,
  approved: false,
  merged: [],
  added: [],
  changed: [],
  deleted: [],
  diffStat: "",
  conflicts: [],
  kept: [],
  leftOut: [],
} as const;

const toJoin = ({ part, tip, mayCome, holds }: Lane): PartToJoin => ({
  id: part.id,
  tip: tip!,
  changes: mayCome,
  holds,
});

const isFileAt = (place: string): boolean => {
  const found = lstatSync(place, { throwIfNoEntry: false });
  return found !== undefined && !found.isDirectory();
};

/** A path as a pattern that means only itself. */
const globOf = (file: string): string => file.replace(/[\\*?[\]]/gu, "\\$&");

const plural = (count: number, one: string): string => `${count} ${one}${count === 1 ? "" : "s"}`;

/** A name from a disk or a model, on one line and with nothing hidden in it. */
const shownName = (name: string): string =>
  hasHiddenApprovalText(name) || /[\n\t]/u.test(name) ? stringifyTerminalSafeJson(name) : name;

const firstOf = (names: readonly string[], most = 5): string =>
  names.length <= most
    ? names.map(shownName).join(", ")
    : `${names.slice(0, most).map(shownName).join(", ")} and ${names.length - most} more`;

function whyHeld(held: HeldPart, inFolder: (file: string) => string): string {
  const files = held.paths.length === 0 ? "" : ` in ${firstOf(held.paths.map(inFolder))}`;
  const rivals = [...held.with.map(shownName), ...(held.withFolder ? ["your folder"] : [])];
  return `${held.why}${files}${rivals.length > 0 && held.paths.length > 0 ? ` (with ${firstOf(rivals)})` : ""}`;
}

function conflictsOf(
  held: ReadonlyMap<string, HeldPart>,
  lanes: readonly Lane[],
  inFolder: (file: string) => string,
): readonly SocietyWorktreeConflict[] {
  const groups = new Map<string, SocietyWorktreeConflict>();
  for (const { part } of lanes) {
    const one = held.get(part.id);
    if (one === undefined || one.paths.length === 0) continue;
    const ids = new Set([part.id, ...one.with]);
    const parts = lanes.map((lane) => lane.part.id).filter((id) => ids.has(id));
    const key = JSON.stringify([one.paths, parts]);
    groups.set(key, {
      paths: one.paths.map(inFolder),
      parts,
      withFolder: one.withFolder,
      why: one.why,
    });
  }
  return [...groups.values()];
}

function statusOf(at: {
  readonly merged: number;
  readonly files: number;
  readonly conflicts: readonly SocietyWorktreeConflict[];
  readonly kept: readonly KeptSocietyWork[];
  readonly whyNot: string;
  readonly joinedBranch: string | undefined;
}): string {
  const first =
    at.whyNot !== ""
      ? `Nothing was brought in: ${at.whyNot}.${at.joinedBranch === undefined ? "" : ` All of it is kept on the branch ${at.joinedBranch}.`}`
      : at.files === 0
        ? "No file was brought in."
        : `Brought in ${plural(at.files, "file")} from ${plural(at.merged, "agent")}.`;
  const files = [...new Set(at.conflicts.flatMap(({ paths }) => paths))];
  const conflict = files.length === 0 ? "" : ` In conflict: ${firstOf(files)}.`;
  const where =
    at.kept.length === 0
      ? ""
      : ` Kept, not brought in: ${at.kept
          .slice(0, 5)
          .map(({ part, branch }) => `${shownName(part)} on ${branch}`)
          .join(", ")}${at.kept.length > 5 ? ` and ${at.kept.length - 5} more` : ""}.`;
  return `${first}${conflict}${where}`;
}

const sameChanges = (one: readonly WorktreeChange[], other: readonly WorktreeChange[]): boolean =>
  JSON.stringify(one) === JSON.stringify(other);

function identityOf(lane: Lane): SocietyMemberWorktree {
  const { worktree, changes, diffStat, state, fate, saved } = lane;
  return {
    worktreePath: worktree!.path,
    branch: worktree!.branch,
    state:
      fate ??
      (state === "working"
        ? "working"
        : saved === undefined
          ? "kept"
          : changes.length === 0
            ? "unchanged"
            : "saved"),
    changedFiles: changes.slice(0, WORKTREE_FILES_TOLD).map(({ path: file }) => file),
    changedFileCount: changes.length,
    diffStat,
  };
}

const newsOf = (lane: Lane): SocietyWorktreeNews => ({
  partId: lane.part.id,
  ...(lane.memberId === undefined ? {} : { memberId: lane.memberId }),
  ...(lane.teamId === undefined ? {} : { teamId: lane.teamId }),
  worktree: identityOf(lane),
});

async function freeSpace(folder: string): Promise<FreeSpace> {
  const { bavail, bsize, files, ffree } = await statfs(folder);
  return { bytes: bavail * bsize, files: files > 0 ? ffree : undefined };
}

/** How much a checkout of this commit takes. */
async function sizeOf(top: string, commit: string): Promise<FreeSpace> {
  let bytes = 0;
  let files = 0;
  for (const entry of (await git(top, ["ls-tree", "-r", "-l", "-z", "--full-tree", commit])).split(
    "\0",
  )) {
    const size = /^\d+ \w+ \w+ +(\d+)\t/u.exec(entry)?.[1];
    if (size === undefined) continue;
    files += 1;
    bytes += Math.ceil(Number(size) / 4096) * 4096;
  }
  return { bytes, files };
}

/** Work of a swarm whose Omega has ended before it could save it. */
export interface SavedSocietyOrphan {
  readonly branch: string;
  readonly worktreePath: string;
}

/**
 * Saves what the agents of a swarm left whose Omega has ended in the middle: each checkout becomes a commit on its branch, and
 * goes. A swarm whose Omega still runs is left alone.
 */
export async function saveOrphanedSocietyWorktrees(input: {
  readonly workspaceRoot: string;
}): Promise<readonly SavedSocietyOrphan[]> {
  const home = await homeOf(path.resolve(input.workspaceRoot));
  if (!("top" in home)) return [];
  const all = backgroundWorktreesOf(home.top);
  const saved: SavedSocietyOrphan[] = [];
  for (const session of await readdir(all).catch(() => [])) {
    if (!session.startsWith(SWARM)) continue;
    const folder = path.join(all, session);
    const owner = path.join(folder, OWNER_FILE);
    if (await isAlive(owner)) continue;
    // Whoever moves the file has the work to do: two windows can open at the same moment.
    const mine = path.join(folder, `${OWNER_FILE}.${process.pid}`);
    if (
      !(await rename(owner, mine).then(
        () => true,
        () => false,
      ))
    )
      continue;
    for (const entry of await readdir(folder, { withFileTypes: true }).catch(() => [])) {
      if (!entry.isDirectory()) continue;
      const checkout = path.join(folder, entry.name);
      const one = await saveOrphan(home.top, checkout, session).catch(() => undefined);
      if (one !== undefined) saved.push(one);
    }
    await rm(mine, { force: true }).catch(() => undefined);
    await rmdir(folder).catch(() => undefined);
  }
  return saved;
}

async function isAlive(owner: string): Promise<boolean> {
  try {
    const { pid } = JSON.parse(await readFile(owner, "utf8")) as { pid?: unknown };
    if (typeof pid !== "number" || !Number.isSafeInteger(pid) || pid <= 0) return true;
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // Nobody knows whose it is: it is left as it is.
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

async function saveOrphan(
  top: string,
  checkout: string,
  session: string,
): Promise<SavedSocietyOrphan | undefined> {
  const branch = await gitLine(checkout, ["symbolic-ref", "--short", "HEAD"]);
  if (!branch.startsWith(`omega/chat/${session}/`)) return undefined;
  const before = await gitLine(checkout, ["rev-parse", "HEAD"]);
  const links = (await git(checkout, ["ls-files", "--others", "-z"]))
    .split("\0")
    .filter((name) => path.posix.basename(name) === "node_modules");
  const commit = await snapshotOfCheckout(checkout, "omega: saved after Omega had ended", {
    leaveOut: [OMEGA_STATE, ...links.map(globOf)],
    headWhenClean: true,
  });
  const stays = await reasonToKeepWorktree({
    worktree: { path: checkout, branch, baseCommit: commit },
    uncommittedSaved: true,
  });
  await gitLine(top, ["update-ref", `refs/heads/${branch}`, commit, before]);
  // Nothing was done in it when it still is where it began: a commit that another branch has, or the one made for the swarm.
  const elsewhere = ["--not", `--exclude=${branch}`, "--branches", "--tags", "--remotes"];
  const isUnused =
    commit === before &&
    ((await gitLine(top, ["log", "-1", "--format=%s", commit])) === BEGINS ||
      (await gitLine(top, ["rev-list", "--max-count=1", commit, ...elsewhere])) === "");
  if (stays === undefined) {
    for (const name of links)
      await unlink(path.join(checkout, ...name.split("/"))).catch(() => undefined);
    const baseRef = isUnused ? commit : `${commit}~1`;
    await removeBackgroundWorktree({
      workspaceRoot: top,
      worktree: { path: checkout, branch, baseRef },
    });
  }
  return isUnused && stays === undefined ? undefined : { branch, worktreePath: checkout };
}

/** A real folder at its own place in `top`: neither it nor a folder on the way to it is a link. */
function isOwnFolder(folder: string, top: string): boolean {
  try {
    return (
      lstatSync(folder).isDirectory() &&
      path.relative(realpathSync(top), realpathSync(folder)) === path.relative(top, folder)
    );
  } catch {
    return false;
  }
}
