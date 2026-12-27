import { existsSync, readFileSync } from "node:fs";
import { regExpTest } from "../own-fields.js";

/** Where the programs that run containers keep the images. The mount of `/` names it. */
const IMAGE_STORE = /\/(?:containerd|docker|containers\/storage)\//u;

/**
 * Whether Omega runs in a container. The other people of the computer are not in it, and a file there can carry the
 * number of whoever made the image or used the volume before. Kubernetes and containerd put no file there that says so.
 */
export function isInContainer(env: NodeJS.ProcessEnv = process.env): boolean {
  if (process.platform !== "linux") return false;
  if (existsSync("/.dockerenv") || existsSync("/run/.containerenv")) return true;
  if ((env["KUBERNETES_SERVICE_HOST"]?.trim() ?? "") !== "") return true;
  return regExpTest(IMAGE_STORE, mountOfRoot());
}

function mountOfRoot(): string {
  try {
    const mounts = readFileSync("/proc/self/mountinfo", "utf8").split("\n");
    return mounts.filter((mount) => mount.split(" ")[4] === "/").at(-1) ?? "";
  } catch {
    return "";
  }
}
