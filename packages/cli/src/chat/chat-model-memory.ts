import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { CHAT_MODEL_MEMORY_FILE } from "../connect/agreed-key.js";
import { DEFAULT_PROFILE_NAME, OMEGA_PROFILE_ENV } from "../connect/store.js";
import { profileHome } from "./profiles.js";

export { CHAT_MODEL_MEMORY_FILE };

/** What the last chats taught: the provider used last, and the key variables the person said yes to. Never a key. */
export interface ChatModelMemory {
  readonly lastVendor?: string;
  readonly envKeys: readonly string[];
  /** The key variables the person said no to: not asked about again, and not sent anywhere at a launch. */
  readonly refusedEnvKeys: readonly string[];
  /**
   * A variable whose key the provider refused in a chat, where the person then entered another one: a mark of the refused key, never the
   * key. It is no "no" to the variable: only a chat with a person uses the saved key in its place ({@link givenUpEnvKeys}), and with another
   * key in it the variable counts again.
   */
  readonly givenUp?: Readonly<Record<string, string>>;
  /** What has paid for an answer in a chat that the person started or moved there: a provider, or the variable of its key. */
  readonly paid?: readonly string[];
}

/** Reads the memory. A missing or broken file reads as empty. */
export function readChatModelMemory(env: NodeJS.ProcessEnv): ChatModelMemory {
  try {
    const raw = JSON.parse(
      readFileSync(path.join(profileHome(env), CHAT_MODEL_MEMORY_FILE), "utf8"),
    ) as Record<string, unknown>;
    const paid = names(raw["paid"]);
    const givenUp = keysOf(raw["givenUp"]).flatMap((name): [string, string][] => {
      const mark = markIn(raw["givenUp"], name);
      return mark === undefined ? [] : [[name, mark]];
    });
    const still = givenUp.filter(([name, mark]) => (env[name]?.trim() ?? "") === "" || markOfKey(name, env[name]!) === mark);
    return {
      ...(paid.length > 0 ? { paid } : {}),
      ...(typeof raw["lastVendor"] === "string" ? { lastVendor: raw["lastVendor"] } : {}),
      envKeys: names(raw["envKeys"]),
      refusedEnvKeys: names(raw["refusedEnvKeys"]),
      ...(still.length > 0 ? { givenUp: Object.assign(Object.create(null), Object.fromEntries(still)) as Record<string, string> } : {}),
    };
  } catch {
    return { envKeys: [], refusedEnvKeys: [] };
  }
}

/** Tells whether a variable still holds the key that was refused. It leads back to no key. */
export const markOfKey = (name: string, value: string): string =>
  createHash("sha256").update(`${name}\0${value.trim()}`).digest("hex").slice(0, 16);

function markIn(marks: unknown, name: string): string | undefined {
  if (typeof marks !== "object" || marks === null || !Object.hasOwn(marks, name)) return undefined;
  const mark = (marks as Record<string, unknown>)[name];
  return typeof mark === "string" ? mark : undefined;
}

const keysOf = (value: unknown): readonly string[] =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? Object.keys(value) : [];

/** The variables that give way in a chat with a person: a run without one, such as `omega -p`, keeps the order it always had. */
export const givenUpEnvKeys = (env: NodeJS.ProcessEnv): readonly string[] => Object.keys(readChatModelMemory(env).givenUp ?? {});

function names(value: unknown): readonly string[] {
  return Array.isArray(value)
    ? value.filter((name): name is string => typeof name === "string")
    : [];
}

/**
 * The key variables whose no counts in this home: its own, and those of the default home that this profile has no yes for. The
 * question itself (`env-key-question.ts`) reads its own home alone, or nobody could say yes in a profile.
 */
export function declinedEnvKeys(env: NodeJS.ProcessEnv): readonly string[] {
  const { envKeys, refusedEnvKeys } = readChatModelMemory(env);
  const everywhere = readChatModelMemory({ ...env, [OMEGA_PROFILE_ENV]: DEFAULT_PROFILE_NAME });
  const others = everywhere.refusedEnvKeys.filter((name) => !envKeys.includes(name));
  return [...new Set([...refusedEnvKeys, ...others])];
}

/** The environment without the key variables the person said no to, for setup and for the model list a launch fetches. */
export function withoutRefusedEnvKeys(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const refused = declinedEnvKeys(env);
  if (refused.length === 0) return env;
  return Object.fromEntries(Object.entries(env).filter(([name]) => !refused.includes(name)));
}
