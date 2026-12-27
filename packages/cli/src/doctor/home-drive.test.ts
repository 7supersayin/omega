import { mkdtempSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** These tests may run in a container themselves. */
const place = vi.hoisted(() => ({ isContainer: false, given: {} }));
vi.mock("../chat/in-container.js", () => ({ isInContainer: () => place.isContainer }));
vi.mock("node:fs", async (original) => {
  const real = await original<typeof import("node:fs")>();
  return {
    ...real,
    fstatSync: (opened: number) => Object.assign(real.fstatSync(opened), place.given),
  };
});

describe.skipIf(process.platform === "win32")(
  "omega doctor and the drive of the home",
  { timeout: 60_000 },
  () => {
    let home: string;
    beforeEach(() => {
      home = mkdtempSync(path.join(realpathSync(tmpdir()), "omega-doctor-home-drive-"));
      place.isContainer = false;
      place.given = {};
    });
    afterEach(() => rmSync(home, { recursive: true, force: true }));

    async function row(): Promise<string | undefined> {
      const { runDoctorCommand } = await import("./doctor-command.js");
      let out = "";
      await runDoctorCommand([], {
        env: { OMEGA_HOME: home, PATH: "", OMEGA_DOCTOR_BROWSER_PROBE: "off" },
        workspace: home,
        stdout: { write: (text: string) => ((out += text), true) },
      });
      return out
        .split("\n")
        .find((line) => line.includes("home folder ·"))
        ?.trim();
    }

    it("says nothing about a drive that keeps users apart, or in a container", async () => {
      expect(await row()).toBeUndefined();
      place.isContainer = true;
      place.given = { mode: 0o100777 };
      expect(await row()).toBeUndefined();
    });

    it.each([
      ["one owner", { uid: (process.getuid?.() ?? 0) + 7 }],
      ["the same rights", { mode: 0o100777 }],
    ])("always says it about a drive that gives every file %s", async (_what, given) => {
      place.given = given;
      for (let time = 0; time < 2; time += 1)
        expect(await row()).toBe(
          "▲ home folder · $OMEGA_HOME is on a drive that does not keep users apart: other users of this computer can read and change what Omega saves there · fix: set OMEGA_HOME to a folder on another drive",
        );
      expect(readdirSync(home).filter((name) => name.includes("owner"))).toEqual([]);
    });
  },
);
