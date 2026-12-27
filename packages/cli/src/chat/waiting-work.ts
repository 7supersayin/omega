/**
 * Work that waits for a used-up plan or limit (limit-wait.ts), noted beside the chats of its folder. When its window was
 * closed, the next start there asks whether to go on. The note holds the chat, two times and who paid, and nothing that was said.
 */
import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, rmSync, unlinkSync } from "node:fs";
import path from "node:path";
import { listLiveSessions, processIsGone } from "./live-sessions.js";
import { writeFileAtomic } from "./skills-signing.js";

/** Who pays for the requests of a chat. */
export interface PaidBy {
  readonly vendor: string;
  /** A plan pays, and not a key with which each request costs. */
  readonly isOnPlan: boolean;
}

export interface WaitingWork extends PaidBy {
  readonly sessionId: string;
  /** When the limit cut the work off. */
  readonly since: number;
  /** When the plan or the limit works again. */
  readonly until: number;
  /** Each note has its own word: a window that saw an older one does not take the work. */
  readonly noted?: string;
}

/** Work that waits longer than this behind its time is forgotten: nobody came back for it. */
const FORGOTTEN_MS = 14 * 86_400_000;
const NAME = /^[A-Za-z0-9_-]{1,128}$/u;

const folderOf = (root: string): string => path.join(root, "waiting-work");
/** A chat whose id is no plain name is not noted. */
const fileOf = (root: string, sessionId: string): string | undefined =>
  NAME.test(sessionId) ? path.join(folderOf(root), `${sessionId}.json`) : undefined;

/** `root`: where the chats of the folder are kept. A disk that takes no note costs only the question at the next start. */
export function noteWaitingWork(
  root: string,
  { sessionId, since, until, vendor, isOnPlan }: WaitingWork,
): void {
  const file = fileOf(root, sessionId);
  if (file === undefined) return;
  try {
    mkdirSync(folderOf(root), { recursive: true, mode: 0o700 });
    const note = { since, until, vendor, isOnPlan, noted: randomUUID() };
    writeFileAtomic(file, `${JSON.stringify(note)}\n`);
  } catch {
    // see above
  }
}

export function forgetWaitingWork(root: string, sessionId: string): void {
  const file = fileOf(root, sessionId);
  try {
    if (file !== undefined) rmSync(file, { force: true });
  } catch {
    // it is asked about once more
  }
}

/** Takes the work out of the folder: true for one window alone, however many of them ask about it. */
export function claimWaitingWork(root: string, { sessionId, noted }: WaitingWork): boolean {
  if (noted === undefined || readWork(root, sessionId)?.noted !== noted) return false;
  try {
    unlinkSync(fileOf(root, sessionId)!);
    return true;
  } catch {
    return false; // another window was faster
  }
}

const readWork = (root: string, sessionId: string): WaitingWork | undefined => {
  try {
    const { since, until, vendor, isOnPlan, noted } = JSON.parse(
      readFileSync(fileOf(root, sessionId)!, "utf8"),
    ) as Record<keyof WaitingWork, unknown>;
    return typeof since === "number" &&
      typeof until === "number" &&
      typeof vendor === "string" &&
      typeof isOnPlan === "boolean" &&
      typeof noted === "string"
      ? { sessionId, since, until, vendor, isOnPlan, noted }
      : undefined;
  } catch {
    return undefined;
  }
};

/** The work of a closed chat that has waited last; undefined when none does. A chat that is open in another window waits itself. */
export function closedWaitingWork(
  root: string,
  env: NodeJS.ProcessEnv,
  now = Date.now(),
  openChats: () => readonly string[] = () =>
    listLiveSessions({ env }).flatMap((entry) => (processIsGone(entry) ? [] : [entry.sessionId])),
): WaitingWork | undefined {
  let names: readonly string[];
  try {
    names = readdirSync(folderOf(root));
  } catch {
    return undefined;
  }
  const noted = names.flatMap((name) => {
    const sessionId = name.replace(/\.json$/u, "");
    const work =
      name.endsWith(".json") && NAME.test(sessionId) ? readWork(root, sessionId) : undefined;
    if (work !== undefined && now - work.until <= FORGOTTEN_MS) return [work];
    if (work !== undefined) forgetWaitingWork(root, sessionId);
    return [];
  });
  if (noted.length === 0) return undefined;
  const open = new Set(openChats());
  return noted
    .filter(({ sessionId }) => !open.has(sessionId))
    .sort((left, right) => right.since - left.since)[0];
}
