/** A name in a paste must not make the window wait for a folder of the network that is gone. */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type IsThere } from "./dropped-names.js";
import { pasteOf } from "./image-input.js";
import { farFolders, isAtHand } from "./place-at-hand.js";

const isPosix = process.platform !== "win32";
let root: string;
beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-at-hand-")));
  mkdirSync(path.join(root, "nas"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));
const at = (...names: readonly string[]): string => path.join(root, ...names);

describe.runIf(isPosix)("a place", () => {
  it("on a disk of this computer is at hand, also one where nothing lies", () => {
    writeFileSync(at("a.txt"), "x");
    for (const place of [at("a.txt"), at("gone", "b.txt"), at("a.txt", "below")])
      expect(isAtHand(place, [at("nas")])).toBe(true);
  });

  it("on a disk of the network is not, itself or behind a link", () => {
    symlinkSync(at("nas"), at("share"));
    symlinkSync("share/plans", at("plans"));
    for (const place of [at("nas"), at("nas", "plan.txt"), at("share", "a"), at("plans", "b", "c")])
      expect(isAtHand(place, [at("nas")])).toBe(false);
    expect(isAtHand(at("nas-2"), [at("nas")])).toBe(true);
  });

  it("whose links lead in a circle is not either", () => {
    symlinkSync(at("two"), at("one"));
    symlinkSync(at("one"), at("two"));
    expect(isAtHand(at("one", "a"), [])).toBe(false);
  });
});

it.runIf(isPosix)(
  "on a Mac, which has no such table, only the folders where Omega works are asked",
  () => {
    vi.spyOn(process, "platform", "get").mockReturnValue("darwin");
    symlinkSync("/Volumes/our nas", at("share"));
    try {
      expect(isAtHand(at("a.txt"))).toBe(true);
      for (const place of ["/Volumes/our nas/plan.txt", "/net/far/a", at("share", "plan.txt")])
        expect(isAtHand(place)).toBe(false);
    } finally {
      vi.restoreAllMocks();
    }
  },
);

it("the table of the disks says which of them lie elsewhere", () => {
  const table = [
    "22 1 8:1 / / rw,relatime shared:1 - ext4 /dev/sda1 rw",
    "90 22 0:51 / /mnt/our\\040nas rw shared:44 - nfs4 nas:/srv rw,vers=4.2",
    "91 22 0:52 / /home/me/box rw - fuse.sshfs me@far:/ rw",
    "92 22 0:53 / /media/stick rw - fuseblk /dev/sdb1 rw",
    "93 22 0:54 / /tmp rw - tmpfs tmpfs rw",
    "",
  ].join("\n");
  expect(farFolders(table)).toEqual(["/mnt/our nas", "/home/me/box"]);
});

it("in a paste nobody asks for a name that cannot go along where the answer may never come", () => {
  const asked: string[] = [];
  const isThere: IsThere = ({ value }) => asked.push(path.basename(value)) > 0;
  const far = isPosix ? "/net/far" : "Q:\\far";
  // On Linux the table decides, and there is no such disk here: the folder below stands for one that is at hand.
  const isHere = process.platform === "linux";
  expect(pasteOf(path.join(far, "plan.txt"), isThere).names === undefined).toBe(!isHere);
  expect(asked).toEqual(isHere ? ["plan.txt"] : []);
  asked.length = 0;
  // One that can go along is asked for, as in every version before, and then its neighbour as well.
  const drop = ["plan.txt", "a.png"].map((name) => path.join(far, name)).join("\n");
  expect(pasteOf(drop, isThere).names).toHaveLength(2);
  expect([...asked].sort()).toEqual(["a.png", "plan.txt"]);
});

it("a long list of names that are not there is a text after a few looks", () => {
  let looks = 0;
  const isThere: IsThere = () => {
    looks += 1;
    return false;
  };
  const names = Array.from({ length: 3_000 }, (_, nth) => at(`file${nth}.ts`));
  for (const paste of [
    names.join(" "),
    names.join("\n"),
    names.join(" ").replaceAll(".ts", ".png"),
  ])
    expect(pasteOf(paste, isThere).names).toBeUndefined();
  expect(looks).toBeLessThan(10);
});
