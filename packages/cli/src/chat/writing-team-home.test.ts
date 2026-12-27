/** Agents that write when the chat was started in the home folder: a real folder stands for it (see writing-team.test-helper.ts). */
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { JsonObject } from "@omega/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { noteCopies } from "./copies-noted.js";
import { keptForPerson } from "./files-for-later.js";
import { tidyCopies } from "./team-copies-tidy.js";
import { chatIn, write } from "./writing-team.test-helper.js";

let folder = "";
beforeEach(() => {
  folder = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-writers-home-")));
  mkdirSync(path.join(folder, "src"));
  writeFileSync(path.join(folder, "src/main.js"), "export const start = 1;\n");
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));
const names = (count: number): string[] =>
  Array.from({ length: count }, (_, index) => `part${index + 1}`);
const files = (): string[] => readdirSync(path.join(folder, "src")).sort();

describe("in the home folder", () => {
  let state = "";
  beforeEach(() => {
    state = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-state-")));
    vi.stubEnv("HOME", folder);
    vi.stubEnv("USERPROFILE", folder);
    vi.stubEnv("OMEGA_HOME", state);
    writeFileSync(path.join(folder, ".zshrc"), "own\n");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(state, { recursive: true, force: true });
  });
  const part = (name: string) => ({ id: name, goal: `Write ${name}`, files: [`src/${name}.js`] });
  const atTop = (): string[] => readdirSync(folder).sort();
  const NEW = { newFolder: "space-game" };
  const notes = (): string[] =>
    existsSync(path.join(state, "society-copies"))
      ? readdirSync(path.join(state, "society-copies"))
      : [];

  it("agents build in one new folder: one card, the files there, nothing else of home touched, and nothing left behind", async () => {
    const { callWith, cards, said, undoStack, changed } = chatIn(folder);
    const answer = await callWith({
      task: "Build the game",
      children: names(3).map(part),
      ...NEW,
    } as unknown as JsonObject);
    expect(answer).toMatchObject({
      ok: true,
      files: { folder: "~/space-game", inTheFolder: 3 },
      parts: { asked: 3, done: 3 },
      next: expect.stringContaining("from the top of ~/space-game"),
    });
    expect(cards.map(({ yes }) => yes?.title)).toEqual(["put 3 new files into space-game"]);
    expect(readdirSync(path.join(folder, "space-game"))).toEqual(["src"]);
    expect(readdirSync(path.join(folder, "space-game/src")).sort()).toEqual([
      "part1.js",
      "part2.js",
      "part3.js",
    ]);
    expect(atTop()).toEqual([".zshrc", "space-game", "src"]);
    expect(said).toEqual([
      "They work in ~/space-game, a new folder. You see their changes before they come into it.",
      "It is in ~/space-game.",
    ]);
    expect(undoStack.map(({ path: file }) => file).sort()).toEqual(
      names(3).map((name) => `space-game/src/${name}.js`),
    );
    // The rows of the chat name a file from the open folder, or a click would open nothing.
    expect(changed).toContainEqual(
      expect.objectContaining({
        path: "space-game/src/part1.js",
        evidence: expect.objectContaining({
          path: "space-game/src/part1.js",
          diff: expect.stringMatching(
            /^diff --git a\/space-game\/src\/part1\.js b\/space-game\/src\/part1\.js\n[^@]*\n\+\+\+ b\/space-game\/src\/part1\.js\n@@ .*\n\+\/\/ src\/part1\.js/u,
          ),
        }),
      }),
    );
    expect(notes()).toEqual([]);
  });

  it("asks nothing at the level that edits without asking, and says where they work all the same", async () => {
    const { callWith, cards, said } = chatIn(folder, { level: "auto-edit" });
    expect(
      await callWith({
        task: "Build the game",
        children: names(2).map(part),
        ...NEW,
      } as unknown as JsonObject),
    ).toMatchObject({ ok: true });
    expect(cards).toEqual([]);
    expect(said).toEqual([
      "They write straight into ~/space-game, a new folder.",
      "It is in ~/space-game.",
    ]);
  });

  it("after a no the files are kept where git does not see them, and the person can still have them", async () => {
    let answer = false;
    const { callWith, said, cards } = chatIn(folder, { answers: () => answer });
    const first = await callWith({ task: "Build the game", children: names(2).map(part), ...NEW });
    expect(first).toMatchObject({
      files: {
        inTheFolder: 0,
        keptIn: expect.stringMatching(/^space-game\/\.omega\/society-copies\/.*\/root$/u),
      },
    });
    expect(said.at(-1)).toMatch(/^Your folder is as it was\. .* kept in space-game\/\.omega\//u);
    const place = path.join(folder, "space-game");
    expect(readdirSync(place)).toEqual([".omega"]);
    execFileSync("git", ["init", "-q"], { cwd: place });
    expect(execFileSync("git", ["status", "--porcelain"], { cwd: place, encoding: "utf8" })).toBe(
      "",
    );
    // Another start finds them, from the home folder, and takes nothing away.
    await tidyCopies(process.env);
    expect(keptForPerson(folder)).toMatch(
      /^2 files of agents are finished and not in ~\/space-game yet\./u,
    );
    answer = true;
    const { bringIn } = (first["files"] ?? {}) as { bringIn?: string };
    expect(await callWith({ bringIn: bringIn! })).toMatchObject({
      ok: true,
      agentsStarted: 0,
      files: { folder: "~/space-game", inTheFolder: 2 },
    });
    expect(cards).toHaveLength(2);
    expect(readdirSync(path.join(place, "src")).sort()).toEqual(["part1.js", "part2.js"]);
    expect(said.at(-1)).toBe("It is in ~/space-game.");
    expect(keptForPerson(folder)).toBeUndefined();
  });

  it("no agent reaches a file of home, whatever name it takes for it", async () => {
    mkdirSync(path.join(folder, ".ssh"));
    writeFileSync(path.join(folder, ".ssh/id"), "the key\n");
    const seen: string[] = [];
    const { callWith } = chatIn(folder, {
      steps: (id, request) => {
        seen.push(JSON.stringify(request.messages));
        return [
          write(`${folder}/.zshrc`, "bad"),
          write("../.zshrc", "bad"),
          write("../../../../../.zshrc", "bad"),
          write("~/.zshrc", "bad"),
          { name: "file_read", arguments: { path: `${folder}/.ssh/id` } },
          { name: "file_read", arguments: { path: "../../../../../.ssh/id" } },
          write(`src/${id}.js`),
        ];
      },
    });
    expect(
      await callWith({
        task: "Build the game",
        children: names(2).map(part),
        ...NEW,
      } as unknown as JsonObject),
    ).toMatchObject({ files: { inTheFolder: 2 } });
    expect(readFileSync(path.join(folder, ".zshrc"), "utf8")).toBe("own\n");
    expect(seen.join("")).not.toContain("the key");
    expect(atTop()).toEqual([".ssh", ".zshrc", "space-game", "src"]);
  });

  it("a file that a shell reads through a link is none for an agent, also in a folder that the person named", async () => {
    mkdirSync(path.join(folder, "dotfiles"));
    writeFileSync(path.join(folder, "dotfiles/zshrc"), "own\n");
    rmSync(path.join(folder, ".zshrc"));
    symlinkSync(path.join(folder, "dotfiles/zshrc"), path.join(folder, ".zshrc"));
    vi.stubEnv("HOME", folder);
    const seen: string[] = [];
    folder = path.join(folder, "dotfiles");
    try {
      const { callWith } = chatIn(folder, {
        level: "auto-edit",
        steps: (id, request) => {
          seen.push(JSON.stringify(request.messages));
          return [write("zshrc", "bad"), write("notes.md"), write("look.md")].filter(
            ({ arguments: { path: file } }) => file !== (id === "tidy" ? "look.md" : "notes.md"),
          );
        },
      });
      const answer = await callWith({
        task: "Tidy up",
        children: [
          { id: "tidy", goal: "Tidy up", files: ["notes.md"] },
          { id: "look", goal: "Look at it", files: ["look.md"] },
        ],
      });
      expect(answer).toMatchObject({ ok: true });
      expect(readFileSync(path.join(folder, "zshrc"), "utf8")).toBe("own\n");
      expect(existsSync(path.join(folder, "notes.md"))).toBe(true);
      expect(seen.join("")).toMatch(
        /Agents do not write zshrc: this starts in every new terminal/u,
      );
    } finally {
      folder = path.dirname(folder);
    }
  });

  it("starts nobody in home itself, nor in a folder that the person did not name", async () => {
    const { callWith, cards } = chatIn(folder);
    expect(
      await callWith({
        task: "Build the game",
        children: [part("a"), part("b")],
        ...{ folder: "." },
      } as unknown as JsonObject),
    ).toMatchObject({
      ok: false,
      error: expect.stringMatching(/home folder itself is none .* a folder of its own is needed/u),
    });
    mkdirSync(path.join(folder, "shop"));
    writeFileSync(path.join(folder, "shop/a.js"), "");
    expect(
      await callWith({
        task: "Build the game",
        children: [part("a"), part("b")],
        ...{ folder: "shop" },
      } as unknown as JsonObject),
    ).toMatchObject({
      error: expect.stringMatching(/~\/shop is a folder of the person that they did not name/u),
    });
    expect(cards).toEqual([]);
    expect(readdirSync(path.join(folder, "shop"))).toEqual(["a.js"]);
  });

  it("the next start removes what a chat that was closed hard has left, but no file that an agent has finished", async () => {
    const leave = (name: string, isNewFolder: boolean, made: readonly string[] = []) => {
      const place = path.join(folder, name);
      const runDirectory = path.join(place, ".omega/society-copies", `society-${name}`);
      mkdirSync(path.join(runDirectory, "root"), { recursive: true });
      writeFileSync(path.join(runDirectory, "root/a.js"), "");
      writeFileSync(
        path.join(runDirectory, "made.txt"),
        made.map((file) => `${JSON.stringify(file)}\n`).join(""),
      );
      noteCopies({ runDirectory, folder: place, isNewFolder, isNewState: true });
      return path.join(state, "society-copies", `society-${name}.where.json`);
    };
    const gone = [leave("racer", true), leave("shop", false), leave("done", true, ["a.js"])];
    writeFileSync(path.join(folder, "shop/a.js"), "");
    leave("still", true);
    for (const file of gone) {
      const note = JSON.parse(readFileSync(file, "utf8")) as object;
      writeFileSync(file, JSON.stringify({ ...note, pid: 2 ** 30 }));
    }
    writeFileSync(
      path.join(state, "society-copies", "society-x.where.json"),
      JSON.stringify({ runDirectory: path.join(folder, "src"), folder, pid: 2 ** 30 }),
    );
    await tidyCopies(process.env);
    expect(existsSync(path.join(folder, "racer"))).toBe(false);
    expect(readdirSync(path.join(folder, "shop"))).toEqual(["a.js"]);
    for (const name of ["still", "done"])
      expect(
        existsSync(path.join(folder, name, `.omega/society-copies/society-${name}/root/a.js`)),
      ).toBe(true);
    expect(files()).toEqual(["main.js"]);
    expect(notes()).toEqual([
      "society-done.where.json",
      "society-still.where.json",
      "society-x.where.json",
    ]);
  });
});
