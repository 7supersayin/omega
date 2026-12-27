/**
 * Which records of `.omega/memory.json` are facts that a person saved for a folder with `omega memory put`, so that its chats know them
 * (put-facts.ts). That file has more: what `omega memory ingest` and programs wrote, and what a person saved for somebody or something else.
 */
import path from "node:path";
import type { MemoryRecord } from "@omega/core";
import { isQuarantinedMemoryRecord, screenMemoryRecordFactWrite } from "@omega/memory";
import { knownSecretValues } from "../connect/known-secret-values.js";
import { ownField } from "../own-fields.js";
import { memoryFileHold } from "../project-memory-store.js";
import { CHAT_MEMORY_STORE_OPTIONS } from "./chat-memory-policy.js";
import { containsKnownCredential } from "./known-credential-memory.js";

/** In the metadata of a record that a tool of Omega had `omega memory put` write. A model has `remember` for that, which asks when it has to. */
export const PUT_BY_A_TOOL = "putByATool";

const fieldOf = (value: unknown, key: string): unknown =>
  value !== null && typeof value === "object" ? ownField(value, key) : undefined;

/** The file that `omega memory` works on in a folder. */
export const folderMemoryFile = (workspaceRoot: string): string =>
  path.join(workspaceRoot, ".omega", "memory.json");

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
    fieldOf(metadata, PUT_BY_A_TOOL) === undefined &&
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

/** Whether the chats of the folder know `record`, which was just saved in its memory file: "refused" when only its text keeps it out. */
export async function chatsKnow(
  record: MemoryRecord,
  workspaceRoot: string,
  env: NodeJS.ProcessEnv,
): Promise<"known" | "refused" | "not-for-chats"> {
  const project = path.basename(path.resolve(workspaceRoot));
  const isTheirs =
    isPutFact(record, project) &&
    memoryFileHold(folderMemoryFile(workspaceRoot), env) === undefined;
  if (!isTheirs) return "not-for-chats";
  return asRemembered(record, await knownSecretValues(env)) === undefined ? "refused" : "known";
}
