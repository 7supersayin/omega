import { isInContainer } from "../chat/in-container.js";
import { keepsUsersApart } from "../chat/omega-dir.js";
import { connectBaseHomeDir } from "../connect/store.js";
import type { DoctorCheckResult } from "./checks.js";

/** A row only where the drive of Omega's home gives every file one owner or the same rights. A start says that once, the doctor always. */
export function checkHomeDrive(env: NodeJS.ProcessEnv): DoctorCheckResult | undefined {
  if (process.platform === "win32" || isInContainer(env)) return undefined;
  if (keepsUsersApart(connectBaseHomeDir(env))) return undefined;
  const home = (env["OMEGA_HOME"]?.trim() ?? "") === "" ? "~/.omega" : "$OMEGA_HOME";
  return {
    id: "home-drive",
    group: "core",
    label: "home folder",
    status: "warn",
    measured: `${home} is on a drive that does not keep users apart: other users of this computer can read and change what Omega saves there`,
    expected: "a drive that keeps an owner and rights for each file",
    fixHint: "set OMEGA_HOME to a folder on another drive",
  };
}
