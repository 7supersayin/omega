/** How often the removal of a workspace asks the container runtime: a stand-in `docker` writes down each call. */
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { removeWorkspaceContainers } from "./container-exec.js";
import { createContainerWorkspaceRegistryRecord } from "./workspace-fs.js";

const ID = "d".repeat(64);
let dir: string;
let calls: string;
beforeEach(() => {
  dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), "omega-remove-containers-")));
  calls = path.join(dir, "calls");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** Removes the containers of a new workspace that has `held` of them; returns the runtime's calls, in order. */
async function remove(held: "none" | "one"): Promise<readonly string[]> {
  const rootDir = mkdtempSync(path.join(dir, "workspace-"));
  const record = await createContainerWorkspaceRegistryRecord({
    id: "ws",
    rootDir,
    providerId: "provider",
    createdAt: new Date().toISOString(),
    recoveryToken: "e".repeat(64),
  });
  const labels = {
    "omega.sandbox": "1",
    "omega.sandbox.workspace": record.id,
    "omega.sandbox.provider": record.runtimeProviderId,
    "omega.sandbox.ownership": record.ownershipNonce,
  };
  const mount = { Type: "bind", Source: rootDir, Destination: "/workspace", RW: true };
  const there = path.join(dir, "there");
  if (held === "one") writeFileSync(there, `${ID}\n`);
  writeFileSync(
    path.join(dir, "inspect.json"),
    JSON.stringify([{ Id: ID, Config: { Labels: labels }, Mounts: [mount] }]),
  );
  const runtime = path.join(dir, "docker");
  writeFileSync(
    runtime,
    `#!/bin/sh
echo "$1" >> ${calls}
case "$1" in
  ps) cat ${there} 2>/dev/null; exit 0 ;;
  inspect) [ -f ${there} ] && cat ${dir}/inspect.json && exit 0; echo "Error: No such object: ${ID}" >&2; exit 1 ;;
  rm) rm ${there} ;;
esac
`,
  );
  chmodSync(runtime, 0o755);
  await removeWorkspaceContainers(
    runtime,
    {},
    {
      workspaceId: record.id,
      workspaceRoot: record.rootDir,
      providerId: record.runtimeProviderId,
      ownershipNonce: record.ownershipNonce,
      device: record.device,
      inode: record.inode,
    },
  );
  expect(existsSync(there)).toBe(false);
  return readFileSync(calls, "utf8").trim().split("\n");
}

describe.skipIf(process.platform === "win32")("the removal of a workspace's containers", () => {
  it("asks once when no container is left: that answer is the proof", async () => {
    expect(await remove("none")).toEqual(["ps"]);
  });

  it("asks again after it removed one", async () => {
    const asked = await remove("one");
    expect(asked[0]).toBe("ps");
    expect(asked.filter((call) => call === "rm")).toHaveLength(1);
    expect(asked.at(-1)).toBe("ps");
    expect(asked.filter((call) => call === "ps")).toHaveLength(2);
  });
});
