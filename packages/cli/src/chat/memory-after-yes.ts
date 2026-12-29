/**
 * The chats' memory of a folder where it waits for the person's yes, for every place that asks for that yes or takes it. From then on chats use its facts.
 * One that this person's Omega made does not wait: chats use it without a yes too. The question of the full screen has a list of its own
 * (trust-answer-kept.ts), and the other memory of a folder is used only where it is the person's own (put-fact.ts).
 */
import { existsSync } from "node:fs";
import path from "node:path";
import { memoryFileHold } from "../project-memory-store.js";
import { holdsOmegaHome } from "./trust-answer-kept.js";

const NAME = ".omega/chat-memory.json";
function waits(directory: string, env: NodeJS.ProcessEnv): boolean {
  const file = path.join(directory, ".omega", "chat-memory.json");
  if (holdsOmegaHome(directory, env) || !existsSync(file)) return false;
  const hold = memoryFileHold(file, env);
  return hold === "came-with-project" || hold === "folder-not-trusted";
}

/** For a question. */
export function memoryAfterYes(directory: string, env: NodeJS.ProcessEnv): string | undefined {
  return waits(directory, env) ? `It has a memory that chats use after a yes: ${NAME}.` : undefined;
}

/** For a flag that is the yes, asked before the yes is kept. */
export function memoryFromNowOn(directory: string, env: NodeJS.ProcessEnv): string | undefined {
  return waits(directory, env) ? `chats use the memory that is in this folder: ${NAME}` : undefined;
}
