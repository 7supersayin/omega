import { createHook } from "node:async_hooks";
import { lstat, mkdir, mkdtemp, readdir, readlink, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { metadataTreeRecords } from "./changed-files.js";

const everything = { isExempt: () => false, hasExemptBelow: () => false };
let root = "";

beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), "metadata-tree-"));
  for (let folder = 0; folder < 12; folder += 1) {
    await mkdir(path.join(root, `f${folder}`, "below"), { recursive: true });
    for (let file = 0; file < 40; file += 1)
      await writeFile(
        path.join(root, `f${folder}`, file % 2 ? "below" : ".", `n${file}.txt`),
        "x".repeat(file),
      );
  }
  await symlink("../f1", path.join(root, "f0", "link"));
  await symlink("nowhere", path.join(root, "f0", "broken"));
});
afterAll(() => rm(root, { recursive: true, force: true }));

/** The same look, one entry after the other, as plainly as it can be written. */
async function plainly(
  absolute: string,
  relative: string,
  skip: (absolute: string) => boolean,
): Promise<string[]> {
  const info = await lstat(absolute);
  const kind = info.isDirectory()
    ? "dir"
    : info.isFile()
      ? "file"
      : info.isSymbolicLink()
        ? "symlink"
        : "other";
  const own = [
    relative,
    kind,
    info.mode,
    info.size,
    info.mtimeMs,
    info.ctimeMs,
    kind === "symlink" ? await readlink(absolute) : "",
  ].join("\0");
  if (kind !== "dir") return [own];
  const below: string[] = [];
  for (const name of await readdir(absolute)) {
    const child = path.join(absolute, name);
    if (!skip(child))
      below.push(...(await plainly(child, relative === "." ? name : `${relative}/${name}`, skip)));
  }
  return [own, ...below];
}

describe("metadataTreeRecords", () => {
  it("says of every entry what a plain walk says, and tells the links", async () => {
    const links: [string, string][] = [];
    const records = await metadataTreeRecords(
      { absolute: root, relative: "." },
      {
        ...everything,
        onLink: (absolute, target) => links.push([path.basename(absolute), target]),
      },
    );
    expect(records.sort()).toEqual((await plainly(root, ".", () => false)).sort());
    expect(records.length).toBe(1 + 12 * 42 + 2);
    expect(links.sort()).toEqual([
      ["broken", "nowhere"],
      ["link", "../f1"],
    ]);
  });

  it("leaves out what is exempt, and the size and times of the folders above it", async () => {
    const exempt = path.join(root, "f3");
    const records = await metadataTreeRecords(
      { absolute: root, relative: "." },
      {
        isExempt: (absolute) => absolute === exempt,
        hasExemptBelow: (absolute) => absolute === root,
      },
    );
    expect(records.filter((record) => record.startsWith("f3"))).toEqual([]);
    expect(records.find((record) => record.startsWith(".\0"))).toContain(
      "exempt-dir-size\0exempt-dir-mtime\0exempt-dir-ctime",
    );
    expect(records.length).toBe(1 + 11 * 42 + 2);
  });

  it("notices a change of one file", async () => {
    const before = (
      await metadataTreeRecords({ absolute: root, relative: "." }, everything)
    ).sort();
    await writeFile(path.join(root, "f5", "n0.txt"), "changed");
    expect(
      (await metadataTreeRecords({ absolute: root, relative: "." }, everything)).sort(),
    ).not.toEqual(before);
  });

  it("says that a missing root is missing, and stops when it is aborted or a link is refused", async () => {
    expect(
      await metadataTreeRecords({ absolute: path.join(root, "gone"), relative: "." }, everything),
    ).toEqual([".\0missing"]);
    await expect(
      metadataTreeRecords(
        { absolute: root, relative: "." },
        { ...everything, signal: AbortSignal.abort(new Error("stopped")) },
      ),
    ).rejects.toThrow("stopped");
    await expect(
      metadataTreeRecords(
        { absolute: root, relative: "." },
        {
          ...everything,
          onLink: () => {
            throw new Error("not this link");
          },
        },
      ),
    ).rejects.toThrow("not this link");
  });

  it("makes no promise for each file: they cost more than the disk does", async () => {
    let promises = 0;
    const hook = createHook({
      init: (_id, type) => {
        if (type === "PROMISE") promises += 1;
      },
    });
    hook.enable();
    const records = await metadataTreeRecords({ absolute: root, relative: "." }, everything);
    hook.disable();
    expect(records.length).toBeGreaterThan(500);
    expect(promises).toBeLessThan(records.length / 2); // the 25 folders and the two links
  });
});
