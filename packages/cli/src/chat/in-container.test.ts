import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const DISK = "29 1 259:1 / / rw,relatime shared:1 - ext4 /dev/root rw,discard";
const overlay = (store: string) =>
  `612 540 0:51 / / rw,relatime - overlay overlay rw,lowerdir=${store}/12/fs,upperdir=${store}/13/fs`;
const CONTAINERD = "/var/lib/containerd/io.containerd.snapshotter.v1.overlayfs/snapshots";

describe("whether Omega runs in a container", () => {
  let files: Readonly<Record<string, string>>;
  beforeEach(() => {
    files = { "/proc/self/mountinfo": DISK };
    vi.resetModules();
    vi.doMock("node:fs", async (original) => ({
      ...(await original<typeof import("node:fs")>()),
      existsSync: (file: string) => file in files,
      readFileSync: (file: string) => {
        if (files[file] === undefined) throw new Error("no such file");
        return files[file];
      },
    }));
    vi.spyOn(process, "platform", "get").mockReturnValue("linux");
  });
  afterEach(() => {
    vi.doUnmock("node:fs");
    vi.restoreAllMocks();
    vi.resetModules();
  });
  const ask = async (env: NodeJS.ProcessEnv = {}) =>
    (await import("./in-container.js")).isInContainer(env);

  it.each([
    ["Docker", { "/.dockerenv": "" }, {}],
    ["Podman", { "/run/.containerenv": "" }, {}],
    ["Kubernetes", {}, { KUBERNETES_SERVICE_HOST: "10.0.0.1" }],
    [
      "containerd",
      { "/proc/self/mountinfo": `${overlay(CONTAINERD)}\n613 612 0:5 / /proc rw - proc proc rw` },
      {},
    ],
    ["a later mount of /", { "/proc/self/mountinfo": `${DISK}\n${overlay(CONTAINERD)}` }, {}],
  ])("%s says yes", async (_name, more, env) => {
    files = { ...files, ...more };
    expect(await ask(env)).toBe(true);
  });

  it.each([
    ["a disk of the computer", {}],
    ["no answer about the mounts", { "/proc/self/mountinfo": undefined }],
    [
      "a container's folder that is mounted elsewhere",
      {
        "/proc/self/mountinfo": `${DISK}\n${overlay(CONTAINERD).replace("/ / rw", "/ /mnt/image rw")}`,
      },
    ],
    // Such a one runs as a user of the computer, among all the others.
    [
      "the overlay of a program for shared computers",
      { "/proc/self/mountinfo": overlay("/var/singularity/mnt/session") },
    ],
  ])("%s says no", async (_name, more) => {
    files = { ...files, ...more } as Record<string, string>;
    expect(await ask({ KUBERNETES_SERVICE_HOST: " " })).toBe(false);
  });

  it("says no on other systems", async () => {
    files = { "/.dockerenv": "" };
    vi.spyOn(process, "platform", "get").mockReturnValue("darwin");
    expect(await ask()).toBe(false);
  });
});
