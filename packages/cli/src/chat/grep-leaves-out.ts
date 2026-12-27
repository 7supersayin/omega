/** Whether the `grep` of this computer knows how to leave files out. The small one of BusyBox does not, and an unknown option ends a search. */
import { devNull } from "node:os";
import path from "node:path";
import { regExpTest } from "../own-fields.js";
import { execFile } from "../own-programs.js";

const UNSUPPORTED_OPTION =
  /\b(?:unrecognized|unknown|invalid|illegal|unsupported|bad)\s+(?:long\s+)?option\b|\boption\b[^\n]{0,80}\b(?:not\s+(?:recognized|supported)|unrecognized|unknown|invalid|illegal|unsupported)\b|\b(?:unrecognized|unknown|invalid|illegal|unsupported)\s+flag\b/iu;

const known = new Map<string, Promise<boolean>>();

function confirmsUnsupported(
  error:
    | (Error & { code?: string | number | null; killed?: boolean; signal?: string | null })
    | null,
  stderr: string,
): boolean {
  if (error === null || error.killed === true || error.signal != null) return false;
  if (typeof error.code !== "number" || (error.code !== 1 && error.code !== 2)) return false;
  return regExpTest(UNSUPPORTED_OPTION, stderr);
}

/** Asked once for each PATH, with a search that finds nothing: no answer but "nothing found" is a yes. Only confirmed answers are cached; indeterminate failures ask again. */
export function grepLeavesOut(env: NodeJS.ProcessEnv = process.env): Promise<boolean> {
  const key = env.PATH ?? "";
  const before = known.get(key);
  if (before !== undefined) return before;
  let settle!: (value: boolean) => void;
  const asked = new Promise<boolean>((resolve) => {
    settle = resolve;
  });
  known.set(key, asked);
  execFile(
    "grep",
    ["-r", "--exclude=[aA]*", "--exclude-dir=[!a]", "a", devNull],
    // From the top of the disk, so that no program of an open folder is taken for it.
    { cwd: path.parse(process.cwd()).root, env, timeout: 5_000 },
    (error, _stdout, stderr) => {
      const stderrText = String(stderr);
      const supported =
        error?.killed !== true &&
        error?.signal == null &&
        error?.code === 1 &&
        stderrText.trim() === "";
      if (!supported && !confirmsUnsupported(error, stderrText) && known.get(key) === asked) {
        known.delete(key);
      }
      settle(supported);
    },
  );
  return asked;
}
