/**
 * The confined file helpers pin the parent directory: a parent swapped for a link while a write is in
 * progress cannot carry the file out of the root.
 */
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import {
  mkdirInside,
  readFileInside,
  removeDirectoryInside,
  replaceFileInside,
  unlinkInside,
} from "./confined-file-io.js";

let base = "";
let root = "";
let outside = "";

beforeEach(async () => {
  base = await realpath(await mkdtemp(path.join(tmpdir(), "omega-confined-io-")));
  root = path.join(base, "root");
  outside = path.join(base, "outside");
  await mkdir(root);
  await mkdir(outside);
  await writeFile(path.join(outside, "f"), "OUTSIDE");
});

afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

describe("replaceFileInside", () => {
  it("a parent swapped for a link while the bytes are written does not carry the file out of the root", async () => {
    await mkdir(path.join(root, "sub"));
    await replaceFileInside(root, path.join(root, "sub", "f"), async (handle) => {
      await handle.writeFile("NEW");
      await rename(path.join(root, "sub"), path.join(root, "moved"));
      await symlink(outside, path.join(root, "sub"));
    }).catch(() => undefined);
    expect(await readFile(path.join(outside, "f"), "utf8")).toBe("OUTSIDE");
    // Pinned by descriptor (Linux), the rename lands in the directory that was checked.
    if (process.platform === "linux")
      expect(await readFile(path.join(root, "moved", "f"), "utf8")).toBe("NEW");
  });

  it("names the file it was asked to write when the folder takes no new file", async () => {
    const target = path.join(root, "README.md");
    await chmod(root, 0o555);
    const error: unknown = await replaceFileInside(root, target, (handle) => handle.writeFile("NEW")).then(
      () => undefined,
      (caught: unknown) => caught,
    );
    await chmod(root, 0o755);
    expect(error).toMatchObject({
      code: "EACCES",
      path: target,
      message: `EACCES: permission denied, open '${target}'`,
    });
    expect((error as Error).stack).not.toMatch(/\.omega-|\/proc\/self\/fd/u);
  });

  it("names the file it was asked to write when the last step fails, once", async () => {
    const target = path.join(root, "README.md");
    const error: unknown = await replaceFileInside(root, target, async (handle) => {
      await handle.writeFile("NEW");
      await mkdir(target);
    }).then(
      () => undefined,
      (caught: unknown) => caught,
    );
    expect(error).toMatchObject({ syscall: "rename", path: target, dest: target });
    expect((error as Error).message).toMatch(/^[A-Z]+: [^']*, rename '[^']*'$/u);
    expect((error as Error).message).toContain(target);
  });

  it("keeps the error of the bytes' own source as it was thrown", async () => {
    const own = new TypeError("no more bytes");
    await expect(
      replaceFileInside(root, path.join(root, "f"), () => Promise.reject(own)),
    ).rejects.toBe(own);
  });

  it("refuses a target or a read that resolves out of the root", async () => {
    await symlink(path.join(outside, "f"), path.join(root, "link"));
    await expect(
      replaceFileInside(root, path.join(root, "link"), (handle) => handle.writeFile("NEW")),
    ).rejects.toMatchObject({ code: "EXDEV" });
    await expect(readFileInside(root, path.join(root, "link"))).rejects.toMatchObject({
      code: "EXDEV",
    });
    expect(await readFile(path.join(outside, "f"), "utf8")).toBe("OUTSIDE");
  });
});

describe("mkdirInside", () => {
  it("makes a root that does not exist yet, parents included", async () => {
    const fresh = path.join(base, "new", "root");
    await mkdirInside(fresh, path.join(fresh, "a", "b"));
    expect(existsSync(path.join(fresh, "a", "b"))).toBe(true);
    const flat = path.join(base, "flat");
    await mkdirInside(flat, flat);
    expect(existsSync(flat)).toBe(true);
  });

  it("does not follow a dangling link that stands where the root should be", async () => {
    const linked = path.join(base, "linked");
    await symlink(path.join(outside, "missing"), linked);
    await expect(mkdirInside(linked, path.join(linked, "a"))).rejects.toThrow();
    expect(existsSync(path.join(outside, "missing"))).toBe(false);
  });
});

describe("withPinnedParent", () => {
  it("refuses a target whose last component is . or ..", async () => {
    await writeFile(path.join(base, "canary"), "OUTSIDE");
    await mkdir(path.join(root, "sub"));
    await expect(removeDirectoryInside(root, `${root}${path.sep}..`, true)).rejects.toMatchObject({
      code: "EINVAL",
    });
    await expect(
      removeDirectoryInside(root, `${path.join(root, "sub")}${path.sep}.`, true),
    ).rejects.toMatchObject({ code: "EINVAL" });
    await expect(unlinkInside(root, `${root}${path.sep}..`)).rejects.toMatchObject({
      code: "EINVAL",
    });
    expect(await readFile(path.join(base, "canary"), "utf8")).toBe("OUTSIDE");
    expect(existsSync(path.join(root, "sub"))).toBe(true);
  });
});
