/**
 * Phase V slice 1 — file-backed persistence for scheduled tasks (so a schedule survives a restart). Reads/writes a
 * single JSON array at `<workspaceRoot>/.omega/scheduled-tasks.json`, matching the chat-memory store convention.
 * Only a missing file reads as empty; a corrupt one is quarantined as <file>.corrupt-<ts> (data kept) and recorded on lastCorruption.
 */
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { CorruptStoreFileError, readJsonFileOrQuarantine, withFileLockSync, writeFileAtomicSync } from "@omega/core";
import { ownField } from "../own-fields.js";
import { directoryTrustAllowsRelaxations } from "./directory-trust.js";
import { InMemoryScheduledTaskStore, isUsableScheduledTask, type ScheduledTask, type ScheduledTaskStore } from "./scheduler.js";

export function resolveScheduledTaskStorePath(workspaceRoot: string): string {
  return path.join(workspaceRoot, ".omega", "scheduled-tasks.json");
}

/**
 * Whether the workspace's own `.omega` stores (scheduled tasks, forged tools) may be read and acted on: only in a
 * folder the operator trusted (`directoryTrustAllowsRelaxations`, the one trust predicate: true only for a verified
 * `trusted` decision). A cloned repository can ship these files, so in an undecided or reduced folder, or one whose
 * trust log does not verify, nothing in them is loaded, run, fetched or mounted. Read fresh on every call.
 */
export function workspaceOmegaStoresTrusted(input: { readonly workspaceRoot: string; readonly env?: NodeJS.ProcessEnv }): boolean {
  return directoryTrustAllowsRelaxations({ workspaceRoot: input.workspaceRoot, env: input.env ?? process.env });
}

/** The one notice an untrusted folder with `.omega` scheduled tasks or forged tools gets, or undefined when it has none. */
export function workspaceOmegaWithheldNotice(workspaceRoot: string): string | undefined {
  const files = [resolveScheduledTaskStorePath(workspaceRoot), path.join(workspaceRoot, ".omega", "forged-tools.json")];
  if (!files.some((file) => existsSync(file))) return undefined;
  return "This folder has scheduled tasks or forged tools under .omega. Omega does not load them in a folder you have not trusted; trust it (/trust, or omega chat --trust-directory trusted) to load them.";
}

/** Session-only schedules for workspaces that are not trusted, by resolved root: not read from or written to `.omega`. */
const untrustedSessionSchedules = new Map<string, InMemoryScheduledTaskStore>();
/** What this process could not write, by file: new schedules and changed ones. They hold until the file takes them. */
const unsavedSchedules = new Map<string, UnsavedSchedules>();
interface UnsavedSchedules {
  readonly tasks: readonly ScheduledTask[];
  /** Those of them that the file had. One that it does not have any more was erased, and is not written again. */
  readonly ofFile: ReadonlySet<string>;
}

/**
 * The scheduled-task store a chat surface uses for `workspaceRoot`. In a trusted folder it is the workspace file
 * (`.omega/scheduled-tasks.json`); a schedule created in this process while the folder was not trusted is added to
 * the file once the folder is trusted. In any other folder it is a session-only store: the file is not read, so its
 * tasks do not fire and its monitors do not run, and nothing is written into it. A file that cannot be written loses
 * nothing of this process: `sayNotSaved` gets one line about it, and each later call tries again.
 */
export function workspaceScheduledTaskStore(workspaceRoot: string, env?: NodeJS.ProcessEnv, sayNotSaved?: (text: string) => void, userId?: string): ScheduledTaskStore {
  return userScheduledTaskStore(folderScheduledTaskStore(workspaceRoot, env, sayNotSaved), userId);
}

/**
 * The tasks a chat of `userId` (undefined: a chat without `--user`) may see and run: its own, and those that name no user.
 * A change keeps every task it does not show as the store holds it at that moment. Whoever makes a task gives it the
 * chat's user (`userId`): a task of no user that the file has lost must not become this user's when it is written again.
 */
export function userScheduledTaskStore(inner: ScheduledTaskStore, userId: string | undefined): ScheduledTaskStore {
  const ownerOf = (task: ScheduledTask): string | undefined => ownField(task, "userId");
  const shown = (task: ScheduledTask): boolean => ownerOf(task) === undefined || ownerOf(task) === userId;
  /** `change`, made for the tasks this chat shows, as a change of the whole store. */
  const within = (change: (tasks: readonly ScheduledTask[]) => readonly ScheduledTask[]) => (held: readonly ScheduledTask[]): readonly ScheduledTask[] => {
    const mine = held.filter(shown);
    const next = change(mine);
    if (next === mine) return held;
    return [...held.filter((task) => !shown(task)), ...next];
  };
  return {
    ...(userId !== undefined ? { userId } : {}),
    load: () => inner.load().filter(shown),
    save: (tasks) => {
      inner.keep(within((mine) => {
        const ids = new Set(mine.map((task) => task.id));
        return tasks.map((task) => (userId === undefined || ids.has(task.id) || ownerOf(task) !== undefined ? task : { ...task, userId }));
      }));
    },
    mutate: (change) => inner.mutate(within(change)).filter(shown),
    keep: (change) => inner.keep(within(change)).filter(shown),
    onlyHere: (id) => inner.onlyHere?.(id) === true,
    isGone: () => inner.isGone?.() !== false,
    get skipped() { return inner.skipped ?? 0; }
  };
}

function folderScheduledTaskStore(workspaceRoot: string, env?: NodeJS.ProcessEnv, sayNotSaved?: (text: string) => void): ScheduledTaskStore {
  const key = path.resolve(workspaceRoot);
  if (!workspaceOmegaStoresTrusted({ workspaceRoot, env: env ?? process.env })) {
    let session = untrustedSessionSchedules.get(key);
    if (session === undefined) {
      session = new InMemoryScheduledTaskStore();
      untrustedSessionSchedules.set(key, session);
    }
    return session;
  }
  const filePath = resolveScheduledTaskStorePath(workspaceRoot);
  const file = new WorkspaceScheduledTaskStore(filePath, () => workspaceOmegaStoresTrusted({ workspaceRoot, env: env ?? process.env }), sayNotSaved);
  if (unsavedSchedules.has(filePath)) file.keep((tasks) => tasks);
  const session = untrustedSessionSchedules.get(key);
  if (session !== undefined) {
    const carried = session.load();
    if (carried.length > 0) file.keep((held) => [...held, ...carried.filter((task) => !held.some((other) => other.id === task.id))]);
    else file.load();
    untrustedSessionSchedules.delete(key); // after the read: a file that could not be read keeps them for the next try
  }
  return file;
}

export class FileScheduledTaskStore implements ScheduledTaskStore {
  /** Set when the last load() found and quarantined a corrupt file. */
  lastCorruption?: CorruptStoreFileError;
  /** Entries the last read left out because they are not usable tasks (`isUsableScheduledTask`). Every write keeps them. */
  private unusable: readonly unknown[] = [];
  private gone = true;
  constructor(protected readonly file: string) {}

  get skipped(): number {
    return this.unusable.length;
  }

  isGone(): boolean {
    return this.gone;
  }

  load(): readonly ScheduledTask[] {
    return this.held();
  }

  /** The usable tasks as the file holds them. */
  protected held(): readonly ScheduledTask[] {
    let parsed: unknown;
    this.gone = true;
    this.unusable = [];
    try {
      parsed = readJsonFileOrQuarantine(this.file);
    } catch (e) {
      if (!(e instanceof CorruptStoreFileError)) throw unreadable(e, this.file);
      this.lastCorruption = e; // moved aside, never overwritten; chat keeps running with an empty list
      return [];
    }
    this.gone = parsed === undefined;
    const entries: readonly unknown[] = Array.isArray(parsed) ? parsed : [];
    this.unusable = entries.filter((entry) => !isUsableScheduledTask(entry));
    return entries.filter(isUsableScheduledTask);
  }

  /** `keep` of a whole list. */
  save(tasks: readonly ScheduledTask[]): void {
    this.keep(() => tasks);
  }

  mutate(change: (tasks: readonly ScheduledTask[]) => readonly ScheduledTask[]): readonly ScheduledTask[] {
    try {
      mkdirSync(path.dirname(this.file), { recursive: true }); // the lock lies beside the file
      return withFileLockSync(`${this.file}.lock`, () => {
        // held() moves a corrupt file aside first, so its bytes are never written over.
        const held = this.held();
        const next = change(held);
        if (next !== held) writeFileAtomicSync(this.file, JSON.stringify([...next, ...this.unusable], null, 2));
        return next;
      }, { timeoutMs: 1_000 });
    } catch (error) {
      if (error instanceof ScheduledTasksUnreadableError) throw error;
      throw new Error(`Omega cannot save .omega/scheduled-tasks.json (${whyNotSaved(error)})`, { cause: error });
    }
  }

  /** `mutate` for a caller that has nobody to tell: a failed write must not crash the live session. */
  keep(change: (tasks: readonly ScheduledTask[]) => readonly ScheduledTask[]): readonly ScheduledTask[] {
    try {
      return this.mutate(change);
    } catch { /* not saved */ }
    try {
      return this.load();
    } catch {
      return [];
    }
  }
}

/**
 * The file of a trusted folder, with what this process could not write to it on top. When the folder is no longer
 * trusted, a run that was taken from the file still gets its mark taken off there, and nothing else goes into it.
 */
class WorkspaceScheduledTaskStore extends FileScheduledTaskStore {
  constructor(file: string, private readonly trusted: () => boolean, private readonly sayNotSaved?: (text: string) => void) {
    super(file);
  }

  override load(): readonly ScheduledTask[] {
    return this.withUnsaved(super.load());
  }

  /** Other windows see the tasks in the file, so a change to one of them holds only once it is written. */
  override mutate(change: (tasks: readonly ScheduledTask[]) => readonly ScheduledTask[]): readonly ScheduledTask[] {
    return this.change(change, false);
  }

  /** A change that cannot be written holds for this process, and `sayNotSaved` gets one line about it. */
  override keep(change: (tasks: readonly ScheduledTask[]) => readonly ScheduledTask[]): readonly ScheduledTask[] {
    return this.change(change, true);
  }

  onlyHere(id: string): boolean {
    if (this.unsaved()?.tasks.some((task) => task.id === id) !== true) return false;
    try {
      return !this.held().some((task) => task.id === id);
    } catch {
      return false; // the file cannot be read, so nobody can say what it holds
    }
  }

  /** What this process could not write yet; none of it belongs to the file of a folder that is no longer trusted. */
  private unsaved(): UnsavedSchedules | undefined {
    const unsaved = unsavedSchedules.get(this.file);
    return unsaved === undefined || !this.trusted() ? undefined : unsaved;
  }

  private change(change: (tasks: readonly ScheduledTask[]) => readonly ScheduledTask[], keep: boolean): readonly ScheduledTask[] {
    const unsaved = this.unsaved();
    let held: readonly ScheduledTask[] = [], before: readonly ScheduledTask[] = [], next: readonly ScheduledTask[] | undefined;
    const apply = (saved: readonly ScheduledTask[]): readonly ScheduledTask[] => {
      held = saved;
      before = this.withUnsaved(saved);
      next = change(before);
      return next === before && unsaved === undefined ? saved : next;
    };
    try {
      const tasks = super.mutate(apply);
      if (unsaved !== undefined) unsavedSchedules.delete(this.file);
      return tasks;
    } catch (problem) {
      if (problem instanceof ScheduledTasksUnreadableError) throw problem;
      const tasks = next ?? apply(this.held()); // `change` runs once: a caller may collect what it took in it
      const shared = new Set(held.map((task) => task.id));
      const changed = [...tasks.filter(notIn(before)), ...before.filter(notIn(tasks))];
      if (!keep && changed.some(({ id }) => shared.has(id) || unsaved?.tasks.some((task) => task.id === id) !== true)) throw problem;
      const differs = new Set(tasks.filter(notIn(held)).map((task) => task.id));
      if (differs.size === 0) return tasks;
      unsavedSchedules.set(this.file, { tasks: tasks.filter((task) => differs.has(task.id)), ofFile: new Set([...shared, ...(unsaved?.ofFile ?? [])]) });
      if (unsaved === undefined) this.sayNotSaved?.(`Schedules can not be saved in ${this.file} (${codeOf(problem)}). New ones and changes hold for this chat only.`);
      return tasks;
    }
  }

  private withUnsaved(held: readonly ScheduledTask[]): readonly ScheduledTask[] {
    const unsaved = this.unsaved();
    if (unsaved === undefined) return held;
    // By id, and all tasks of an id together: a file edited by hand can have an id twice.
    const isErased = (id: string): boolean => !this.isGone() && unsaved.ofFile.has(id) && !held.some((task) => task.id === id);
    const left = new Map(unsaved.tasks.filter(({ id }) => !isErased(id)).map(({ id }) => [id, unsaved.tasks.filter((task) => task.id === id)] as const));
    const ids = new Set(left.keys());
    const saved = held.flatMap((task) => {
      if (!ids.has(task.id)) return [task];
      const ours = left.get(task.id) ?? [];
      left.delete(task.id);
      return ours;
    });
    return [...saved, ...[...left.values()].flat()];
  }
}

function notIn(saved: readonly ScheduledTask[]): (task: ScheduledTask) => boolean {
  const known = new Set(saved.map((task) => JSON.stringify(task)));
  return (task) => !known.has(JSON.stringify(task));
}

/** The code of the error behind a write that failed, or why in plain words when it has none. */
function codeOf(problem: unknown): string {
  const { cause } = problem as Error;
  return (cause as NodeJS.ErrnoException | undefined)?.code ?? whyNotSaved(cause ?? problem);
}

function whyNotSaved(error: unknown): string {
  const { code, message } = error as NodeJS.ErrnoException;
  if (code === "ENOSPC" || code === "EDQUOT") return "the disk is full";
  if (code === "EROFS") return "the disk is read-only";
  if (code === "EACCES" || code === "EPERM") return "no permission to write there";
  return code ?? (message.startsWith("Timed out") ? "another Omega window is using it" : "it could not be written");
}

/** The error of a file that is there and cannot be read, in words for the person whose schedules do not run. */
function unreadable(cause: unknown, file: string): Error {
  const reason = cause instanceof Error ? cause.message : String(cause);
  const where = reason.includes(file) ? "" : ` (${file})`; // some reasons, such as EISDIR, do not name the file
  const error = new ScheduledTasksUnreadableError(`the scheduled tasks can not be read: ${reason}${where}`, { cause });
  return Object.assign(error, { code: (cause as NodeJS.ErrnoException | undefined)?.code });
}

/** The scheduled-task file is there and cannot be read; the message names the reason and the file. */
export class ScheduledTasksUnreadableError extends Error {}

/** The scheduled tasks of one user in the file of a folder, for `omega memory erase --user`. */
export interface TasksOfUser {
  readonly file: string;
  readonly count: number;
  /** Why the file cannot be read: it may hold some. */
  readonly unread?: string;
  /** Erases them from the file as it is now. `failed` says why it could not be changed. */
  erase(): { readonly erased: number; readonly failed?: string };
}

/** The tasks that name `userId`, whatever else is in them. Those of others, and those that name no user, are not looked at. */
export function tasksOfUser(userId: string, workspaceRoot: string): TasksOfUser {
  const file = resolveScheduledTaskStorePath(workspaceRoot);
  const isOfUser = (entry: unknown): boolean => typeof entry === "object" && entry !== null && ownField(entry as Partial<ScheduledTask>, "userId") === userId;
  const look = (): { readonly count: number; readonly unread?: string } => {
    try {
      return { count: entriesOf(file).filter(isOfUser).length };
    } catch (error) {
      return { count: 0, unread: whyNotErased(error) };
    }
  };
  return {
    file,
    ...look(),
    erase() {
      const { count, unread } = look();
      if (count === 0) return { erased: 0, ...(unread !== undefined ? { failed: unread } : {}) };
      try {
        return withFileLockSync(`${file}.lock`, () => {
          const held = entriesOf(file), kept = held.filter((entry) => !isOfUser(entry));
          if (kept.length < held.length) writeFileAtomicSync(file, JSON.stringify(kept, null, 2));
          return { erased: held.length - kept.length };
        }, { timeoutMs: 2_000 });
      } catch (error) {
        return { erased: 0, failed: whyNotErased(error) };
      }
    }
  };
}

/** The entries of the file as they are. A broken file stays where it is: it can hold a task of the user. */
function entriesOf(file: string): readonly unknown[] {
  let text: string;
  try {
    if (!statSync(file).isFile()) throw new Error("not a file");
    text = readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  let held: unknown;
  try {
    held = JSON.parse(text);
  } catch {
    throw new Error("not valid JSON"); // the parser's own message quotes the text
  }
  return Array.isArray(held) ? held : [];
}

function whyNotErased(error: unknown): string {
  const { code, message } = error as NodeJS.ErrnoException;
  return code ?? (message.startsWith("Timed out") ? "in use" : message);
}
