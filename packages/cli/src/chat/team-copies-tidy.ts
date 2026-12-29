/**
 * Removes what a chat that was closed hard has left of the copies of its teams in a folder below home (copies-noted.ts). A copy
 * with files that agents have finished stays: the person can still have them, "bring them in" (files-for-later.ts).
 */
import { existsSync } from "node:fs";
import { removeRunDirectory } from "../society/member-copies.js";
import { forget, notes } from "./copies-noted.js";
import { filesMade, isAlive, isKept } from "./files-for-later.js";

/** Never throws; `env` names Omega's folder. */
export async function tidyCopies(env: NodeJS.ProcessEnv = process.env): Promise<void> {
  for (const note of notes(env)) {
    try {
      const { runDirectory, pid } = note;
      if (existsSync(runDirectory)) {
        if (isAlive(pid) || isKept(runDirectory) || filesMade(runDirectory).length > 0) continue;
        await removeRunDirectory(runDirectory);
      }
      forget(note);
    } catch {
      // The next start tries it again.
    }
  }
}
