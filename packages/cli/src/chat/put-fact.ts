/**
 * Which records of `.omega/memory.json` are facts that a person saved for a folder with `omega memory put`, so that its chats know them
 * (put-facts.ts). That file has more: what `omega memory ingest` and programs wrote, and what a person saved for somebody or something else.
 */
import path from "node:path";
import { type MemoryRecord, memoryRecordTtlExpired } from "@omega/core";
import { isQuarantinedMemoryRecord, screenMemoryRecordFactWrite } from "@omega/memory";
import { knownSecretValues } from "../connect/known-secret-values.js";
import { ownField } from "../own-fields.js";
import { isOwnFact } from "../own-facts.js";
import { foreignMemoryHold } from "../project-data-gate.js";
import { memoryFileHold } from "../project-memory-store.js";
import { CHAT_MEMORY_STORE_OPTIONS } from "./chat-memory-policy.js";
import { isMarkedInsideOmega, markOf, PUT_BY_A_TOOL, WHO_UNKNOWN } from "./chat-user-memory.js";
import { containsKnownCredential } from "./known-credential-memory.js";

export { PUT_BY_A_TOOL };

const fieldOf = (value: unknown, key: string): unknown =>
  value !== null && typeof value === "object" ? ownField(value, key) : undefined;

/** The file that `omega memory` works on in a folder. */
export const folderMemoryFile = (workspaceRoot: string): string =>
  path.join(workspaceRoot, ".omega", "memory.json");

/**
 * Whether this person's own Omega made that file, which its key says. Of any other chats use only what the person saved there themselves (own-facts.ts),
 * trusted folder or not: it can come at any time after the yes.
 */
export const isOwnFolderMemory = (workspaceRoot: string, env: NodeJS.ProcessEnv): boolean =>
  foreignMemoryHold(folderMemoryFile(workspaceRoot), env, true) === undefined;

/** Whether a person put it for the project itself: for all who work in the folder, and for nobody and nothing else. */
export function isPutFact(record: MemoryRecord, project: string): boolean {
  const forOthers = ["ownerId", "orgId", "agentId", "sessionId"] as const;
  const metadata: unknown = ownField(record, "metadata");
  return (
    record.scope === "workspace" &&
    ownField(record, "workspaceId") === project &&
    forOthers.every((key) => ownField(record, key) === undefined) &&
    typeof record.content === "string" &&
    record.content.trim() !== "" &&
    fieldOf(fieldOf(metadata, "provenance"), "source") === "user" &&
    !isQuarantinedMemoryRecord(record)
  );
}

/** `record` as `/remember` would have saved it, with personal data masked; undefined for what `/remember` refuses, such as a text with a key in it. */
export function asRemembered(
  record: MemoryRecord,
  keys: readonly string[],
): MemoryRecord | undefined {
  if (containsKnownCredential(record.content, keys)) return undefined;
  try {
    return screenMemoryRecordFactWrite(CHAT_MEMORY_STORE_OPTIONS.writeGate, record);
  } catch {
    return undefined;
  }
}

type InChats =
  | "known"
  | "after-trust"
  | "refused"
  | "inside-omega"
  | "who-unknown"
  | "not-for-chats"
  | "not-own";
const SAID: Readonly<Record<InChats, string | undefined>> = {
  known: "Chats in this folder know this from now on.",
  "after-trust": "Chats in this folder use it once you trust the folder.",
  refused: "Chats in this folder do not use it: it holds a key, or reads like an order to Omega.",
  "inside-omega":
    "Chats do not use this one, because it was saved from inside Omega. /remember saves it for them.",
  "who-unknown":
    "Chats do not use this one, because Omega cannot tell who saved it. Type the line in a chat, with ! in front, and they do.",
  "not-own":
    "Chats do not use this one, because Omega cannot tell that the memory in this folder is yours. /remember saves it for them.",
  "not-for-chats": undefined,
};
/** What a person is told of it. */
export const saidOfChats = (inChats: InChats): string | undefined => SAID[inChats];

/** Whether the chats of the folder know `record`, which was just saved in its memory file: "refused" when only its text keeps it out, "inside-omega" and "who-unknown" when only its mark does. */
export async function chatsKnow(
  record: MemoryRecord,
  workspaceRoot: string,
  env: NodeJS.ProcessEnv,
): Promise<InChats> {
  const project = path.basename(path.resolve(workspaceRoot));
  const isTheirs =
    isPutFact(record, project) && !memoryRecordTtlExpired(record.metadata, Date.now());
  if (!isTheirs) return "not-for-chats";
  if (asRemembered(record, await knownSecretValues(env)) === undefined) return "refused";
  if (isMarkedInsideOmega(record)) return "inside-omega";
  if (markOf(record) === WHO_UNKNOWN) return "who-unknown";
  if (!isOwnFolderMemory(workspaceRoot, env) && !isOwnFact(record, env)) return "not-own";
  // A chat whose own memory waits for the trust of the folder uses no memory until then.
  const files = [
    folderMemoryFile(workspaceRoot),
    path.join(workspaceRoot, ".omega", "chat-memory.json"),
  ];
  const holds = files.map((file) => memoryFileHold(file, env));
  return holds.includes("came-with-project") || holds.includes("folder-not-trusted")
    ? "after-trust"
    : "known";
}
