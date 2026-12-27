/** Where unsent messages lie. It loads nothing, so the first screen of the chat can have it. */
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import path from "node:path";

function omegaHome(env: NodeJS.ProcessEnv): string {
  const override = env.OMEGA_HOME?.trim();
  const base =
    override === undefined || override.length === 0
      ? path.join(env.HOME?.trim() || homedir(), ".omega")
      : path.resolve(override);
  const profile = env.OMEGA_PROFILE?.trim().toLowerCase();
  return profile !== undefined && /^(?!default$)[a-z0-9][a-z0-9_-]{0,63}$/.test(profile)
    ? path.join(base, "profiles", profile)
    : base;
}

export const digestOf = (name: string): string => createHash("sha256").update(name).digest("hex");

export const draftsFolder = (env: NodeJS.ProcessEnv): string =>
  path.join(omegaHome(env), "composer-drafts");

/** Drafts are keyed by a digest, so a name can never become a part of a path. */
export function draftFilePath(name: string, env: NodeJS.ProcessEnv = process.env): string {
  return path.join(draftsFolder(env), `${digestOf(name)}.json`);
}
