import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:net";
import { homedir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  linuxMountCommand,
  planLinuxMountConfinement,
  probeLinuxMountConfinement,
} from "./sandbox-linux-mount-confinement.js";

// A usual Linux computer has dozens of host sockets. Each one is hidden from a command, by one `mount` for all of them: a
// program or two for each made every command wait a tenth of a second.
const probe = probeLinuxMountConfinement();
const SOCKETS = 12;
let base: string, workspace: string, tmp: string, log: string, stub: string;
const sockets: string[] = [],
  servers: Server[] = [];

describe.runIf(process.platform === "linux" && probe.ok)("many host sockets", () => {
  beforeAll(async () => {
    base = realpathSync(mkdtempSync(path.join(homedir(), ".omega-many-sockets-")));
    [workspace, tmp, log, stub] = ["workspace", "tmp", "mounts.log", "mount"].map((name) =>
      path.join(base, name),
    ) as [string, string, string, string];
    mkdirSync(workspace);
    mkdirSync(tmp);
    for (let at = 0; at < SOCKETS; at += 1) {
      // One name has a space in it, and a file beside each socket keeps its folder from being hidden as a whole.
      const folder = path.join(base, at === 3 ? "place 3" : `place${at}`),
        socket = path.join(folder, "s.sock"),
        server = createServer((client) => client.end("pong"));
      mkdirSync(folder);
      writeFileSync(path.join(folder, "beside.txt"), "x");
      sockets.push(socket);
      servers.push(server);
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(socket, resolve);
      });
    }
    writeFileSync(
      stub,
      `#!/bin/sh\necho "$@" >> '${log}'\nexec ${probe.ok ? probe.mount : ""} "$@"\n`,
    );
    chmodSync(stub, 0o755);
  });
  afterAll(async () => {
    await Promise.all(
      servers.map(
        (server) =>
          new Promise<void>((resolve) => {
            server.close(() => resolve());
          }),
      ),
    );
    rmSync(base, { recursive: true, force: true });
  });

  const run = (tools: {
    readonly mount: string;
  }): {
    readonly status: number | null;
    readonly stdout: string;
    readonly stderr: string;
    readonly mounts: string[];
  } => {
    if (!probe.ok) throw new Error("no mount namespace");
    writeFileSync(log, "");
    const plan = planLinuxMountConfinement({
      root: workspace,
      hostSocketPaths: sockets,
      isolateTmp: true,
      tmpRoot: tmp,
      tmpKeep: [],
    });
    expect(plan.sockets).toHaveLength(SOCKETS);
    const ask = sockets.map((socket) => `[ -S '${socket}' ] && echo "seen ${socket}"`).join("; ");
    const wrapped = linuxMountCommand(
      undefined,
      plan,
      { ...probe, ...tools },
      "/bin/sh",
      ["-c", `${ask}; ls -A '${tmp}'; echo done`],
      {},
    );
    const { status, stdout, stderr } = spawnSync(wrapped.command, [...wrapped.args], {
      encoding: "utf8",
      cwd: workspace,
    });
    return {
      status,
      stdout,
      stderr,
      mounts: readFileSync(log, "utf8")
        .split("\n")
        .filter((line) => line !== ""),
    };
  };

  it("are hidden by one mount for all of them, which leaves nothing in the temp folder", () => {
    const { status, stdout, stderr, mounts } = run({ mount: stub });
    expect({ status, stdout, stderr }).toEqual({ status: 0, stdout: "done\n", stderr: "" });
    expect(mounts.filter((line) => line.includes("/dev/null"))).toEqual([]);
    expect(mounts.filter((line) => line.includes(" -T "))).toHaveLength(1);
  });

  it("are hidden one by one where a mount cannot take a list", () => {
    writeFileSync(
      `${stub}-old`,
      `#!/bin/sh\ncase " $* " in *" -T "*) exit 1;; esac\nexec '${stub}' "$@"\n`,
    );
    chmodSync(`${stub}-old`, 0o755);
    const { status, stdout, mounts } = run({ mount: `${stub}-old` });
    expect({ status, stdout }).toEqual({ status: 0, stdout: "done\n" });
    expect(mounts.filter((line) => line.includes("/dev/null"))).toHaveLength(SOCKETS);
  });
});
