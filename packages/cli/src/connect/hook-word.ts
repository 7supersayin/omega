/**
 * How a hook of the person shows that Omega started it as one: Omega puts a word in its environment that it gives to nothing else. The
 * word is made from a key in Omega's own folder, which a tool's command is not given, and holds only below the Omega that started the hook.
 */
import { createHmac, randomBytes } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { regExpTest } from "../own-fields.js";
import { connectHomeDir } from "./store.js";

export const HOOK_WORD_ENV = "OMEGA_HOOK_WORD";

/** The word for the hooks of the Omega with this process id, made from the key in `home`; undefined without one. */
function hookWord(pid: number, home: string): string | undefined {
  try {
    const key = readFileSync(path.join(home, "hook.key"), "utf8").trim();
    if (!regExpTest(/^[0-9a-f]{64}$/iu, key)) return undefined;
    return createHmac("sha256", Buffer.from(key, "hex"))
      .update(`omega-hook/v1\n${pid}`)
      .digest("hex");
  } catch {
    return undefined;
  }
}

/** Whether this environment is the one of a hook that the Omega with this process id started. */
export function isHookOf(pid: number, env: NodeJS.ProcessEnv): boolean {
  const given = env[HOOK_WORD_ENV]?.split(" ") ?? [];
  const word = given.length > 0 ? hookWord(pid, connectHomeDir(env)) : undefined;
  return word !== undefined && given.includes(word);
}

/**
 * Marks the environment `hook` as one of a hook that this Omega starts. The hook may use the home folder that Omega uses now, or the
 * one that its own environment names, so there is a word for each. A key that is not there yet is made; not where Omega keeps nothing
 * yet, so nothing that a hook could use.
 */
export function markAsHook(hook: Record<string, string>, own: NodeJS.ProcessEnv): void {
  const words = [...new Set([connectHomeDir(own), connectHomeDir(hook)])].flatMap((home) => {
    const file = path.join(home, "hook.key");
    try {
      if (!existsSync(file) && readdirSync(home).length > 0) {
        writeFileSync(file, `${randomBytes(32).toString("hex")}\n`, { mode: 0o600, flag: "wx" });
      }
    } catch {
      // Another window made it, or it cannot be made here: then there is no word.
    }
    return hookWord(process.pid, home) ?? [];
  });
  if (words.length > 0) hook[HOOK_WORD_ENV] = words.join(" ");
}
