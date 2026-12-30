import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { foreignMemoryNotice } from "../project-data-gate.js";
import {
  heldFromFolderLine,
  isMemoryHeldNotice,
  memoryNoticeForPerson,
} from "./project-instructions.js";
import { neededAtStart } from "./tui/plain-screen.js";

const NOTHING = { instructionFiles: [], memory: false, skills: 0 };

describe("the one line about what a folder that is not trusted brings", () => {
  const all = { instructionFiles: ["AGENTS.md"], memory: true, skills: 9 };

  it("names all of it, says that it is not used, and what lets it in", () => {
    expect(heldFromFolderLine(all, "/trust")).toBe(
      "AGENTS.md, 9 skills and a memory that may not be yours are not used until you trust this folder: /trust",
    );
    expect(heldFromFolderLine(all, "omega", true)).toBe(
      "AGENTS.md, 9 skills and a memory that may not be yours are not used until you trust this folder, and Omega stops where it would run a command. To trust it, type: omega",
    );
  });

  it.each([
    [{ ...NOTHING, instructionFiles: ["AGENTS.md"] }, "AGENTS.md is not used"],
    [
      { ...NOTHING, instructionFiles: ["AGENTS.md", "CLAUDE.md"] },
      "AGENTS.md and 1 more instruction file are not used",
    ],
    [
      { ...NOTHING, instructionFiles: ["a.md", "b.md", "c.md"], skills: 1 },
      "a.md and 2 more instruction files and 1 skill are not used",
    ],
    [{ ...NOTHING, skills: 1 }, "1 skill is not used"],
    [{ ...NOTHING, skills: 2 }, "2 skills are not used"],
    [{ ...NOTHING, storedSkills: true }, "Stored skills are not used"],
    [{ ...NOTHING, memory: true }, "A memory that may not be yours is not used"],
    [
      { ...NOTHING, skills: 3, storedSkills: true, memory: true },
      "3 skills, stored skills and a memory that may not be yours are not used",
    ],
  ])("reads well with fewer things: %j", (held, start) => {
    expect(heldFromFolderLine(held, "/trust")).toBe(`${start} until you trust this folder: /trust`);
  });

  it("says nothing where nothing is held, but never keeps silent about a run that will stop", () => {
    expect(heldFromFolderLine(NOTHING, "/trust")).toBeUndefined();
    expect(heldFromFolderLine(NOTHING, "omega", true)).toBe(
      "This folder is not trusted yet, so Omega stops where it would run a command. To trust it, type: omega",
    );
  });

  it("stays on the first screen of the full-screen chat, which leaves out what nobody must act on", () => {
    const line = heldFromFolderLine(all, "/trust")!;
    expect(neededAtStart(line)).toBe(line);
  });
});

describe("the notice about a memory that waits for the trust", () => {
  const made: string[] = [];
  afterEach(() => {
    for (const one of made.splice(0)) rmSync(one, { recursive: true, force: true });
  });
  /** The notice as Omega really words it, for a folder whose name has a space too. */
  const notice = (
    use: "not-used" | "used-as-asked",
  ): { readonly text: string; readonly file: string } => {
    const root = realpathSync(mkdtempSync(path.join(tmpdir(), "omega held-")));
    made.push(root);
    const file = path.join(root, "my game", ".omega", "chat-memory.json");
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, "{}");
    const home = path.join(root, "home");
    mkdirSync(home);
    return {
      text: foreignMemoryNotice(file, use, { HOME: home, OMEGA_HOME: path.join(home, ".omega") }),
      file,
    };
  };

  it("is one short line that still says whose, what happens, and what changes it", () => {
    const { text, file } = notice("not-used");
    expect(isMemoryHeldNotice(text), text).toBe(true);
    const short = memoryNoticeForPerson(text, "/trust");
    expect(short).toBe(
      `${file} may not be yours: not used, and nothing is saved in it. /trust changes that.`,
    );
    expect(short.length - file.length).toBeLessThan(90);
    expect(memoryNoticeForPerson(text.replace("[omega] ", ""), "/trust")).toBe(short);
  });

  it("leaves every other notice about a memory as it is", () => {
    const used = notice("used-as-asked").text;
    for (const text of [
      used,
      "[omega] Upgraded local memory store to encrypted v1.16.1 format (backup: /b).",
      "This memory file is read-only here.",
    ]) {
      expect(isMemoryHeldNotice(text), text).toBe(false);
      expect(memoryNoticeForPerson(text, "/trust")).toBe(text);
    }
  });
});
