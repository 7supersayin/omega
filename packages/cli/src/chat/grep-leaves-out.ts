/** Whether the `grep` of this computer knows how to leave files out. The small one of BusyBox does not, and an unknown option ends a search. */
import { devNull } from "node:os";
import path from "node:path";
import { execFile } from "../own-programs.js";

const known = new Map<string, Promise<boolean>>();
/** Asked once for each PATH, with a search that finds nothing: no answer but "nothing found" is a yes. A timeout is not cached so a later search asks again. */
export function grepLeavesOut(env: NodeJS.ProcessEnv = process.env): Promise<boolean> {
  const key = env.PATH ?? "";
  const before = known.get(key);
  if (before !== undefined) return before;
  const asked = new Promise<boolean>((resolve) => {
    execFile(
      "grep",
      ["-r", "--exclude=[aA]*", "--exclude-dir=[!a]", "a", devNull],
      // From the top of the disk, so that no program of an open folder is taken for it.
      { cwd: path.parse(process.cwd()).root, env, timeout: 5_000 },
      (error, _stdout, stderr) => {
        if (error?.killed === true || error?.signal != null) known.delete(key);
        resolve(error?.code === 1 && String(stderr).trim() === "");
      },
    );
  });
  known.set(key, asked);
  return asked;
}
