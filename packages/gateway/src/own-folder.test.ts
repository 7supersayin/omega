import {
  chmodSync,
  chownSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { gatewayPairingSalt, saveGatewayPlatform } from "./fs-stores.js";

/** One table for every copy of this rule: packages cli, core, gateway and agent-server. */
const FOLDERS = [
  // what it is, its name, its rights before (none: not there), its rights after Omega saved in it
  ["a folder that others use too", "shared", 0o755, 0o755],
  ["a folder that a group writes in", "shared", 0o2775, 0o2775],
  ["a folder that everybody writes in", "shared", 0o1777, 0o1777],
  ["a folder whose name only begins like Omega's", ".omega-team", 0o755, 0o755],
  ["a .omega that others can open", ".omega", 0o755, 0o700],
  ["a folder in a .omega", ".omega/profiles", 0o755, 0o700],
  ["a folder that is not there yet", "new", undefined, 0o700],
] as const;

const writers: Record<string, (folder: string) => unknown> = {
  "saving a platform": (folder) =>
    saveGatewayPlatform("slack", { botToken: "example" }, { OMEGA_HOME: folder }),
  "making the salt": (folder) => gatewayPairingSalt({ OMEGA_HOME: folder }),
};

describe.skipIf(process.platform === "win32")(
  "which folders the gateway closes to other users",
  () => {
    let root: string;
    beforeEach(() => {
      root = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-own-folder-")));
    });
    afterEach(() => rmSync(root, { recursive: true, force: true }));
    const rights = (place: string): number => statSync(place).mode & 0o7777;

    function make(name: string, mode: number): string {
      const folder = path.join(root, name);
      mkdirSync(folder, { recursive: true });
      chmodSync(folder, mode);
      return folder;
    }

    describe.each(Object.entries(writers))("%s", (_name, save) => {
      it.each(FOLDERS)("%s: %s", async (_what, name, before, after) => {
        const folder = before === undefined ? path.join(root, name) : make(name, before);
        for (const round of ["first", "second"]) {
          await save(folder);
          expect(rights(folder), round).toBe(after);
        }
        for (const entry of readdirSync(folder, { withFileTypes: true })) {
          if (entry.isFile()) expect(rights(path.join(folder, entry.name)), entry.name).toBe(0o600);
          if (entry.isDirectory())
            expect(rights(path.join(folder, entry.name)) & 0o777, entry.name).toBe(0o700);
        }
      });

      it.each([
        [".omega", "shared"],
        ["home", "elsewhere/.omega"],
      ])("a link named %s: %s, to which it leads, keeps its rights", async (name, to) => {
        const target = make(to, 0o755);
        const link = path.join(root, name);
        symlinkSync(target, link);
        try {
          await save(link);
        } catch {
          // Some of them refuse a folder behind a link.
        }
        expect(rights(target)).toBe(0o755);
      });

      it.runIf(process.getuid?.() === 0)("the .omega of another user, for root", async () => {
        const folder = make(".omega", 0o755);
        chownSync(folder, 1001, 1001);
        try {
          await save(folder);
        } catch {
          // Some of them refuse a folder of another user.
        }
        expect(rights(folder)).toBe(0o755);
      });
    });
  },
);
