/** Where agents write when Omega was started in the home folder: a real folder stands for it. */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { JsonObject } from "@omega/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { folderName, isHomeFolder, TeamPlaces, whatTheyDo } from "./team-folder.js";

let home = "";
beforeEach(() => {
  home = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-home-")));
  vi.stubEnv("HOME", home);
  vi.stubEnv("USERPROFILE", home);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

const project = (name: string, file = "package.json"): void => {
  mkdirSync(path.join(home, name), { recursive: true });
  writeFileSync(path.join(home, name, file), "{}\n");
};
const places = (wish = ""): TeamPlaces => {
  const all = new TeamPlaces(() => wish);
  all.open = home;
  return all;
};
const call = (files: readonly string[], more: JsonObject = {}): JsonObject => ({
  children: files.map((file) => ({ goal: `Write ${file}`, files: [file] })),
  ...more,
});
const taken = (given: JsonObject, wish = "") => {
  const place = places(wish).of(given);
  if (place === undefined || "why" in place) throw new Error(place?.why ?? "no place");
  return place;
};
const refused = (given: JsonObject): string => {
  const place = places().of(given);
  return place !== undefined && "why" in place ? place.why : `taken: ${place?.name}`;
};

describe("the folder in which a team writes", () => {
  it("is the open one everywhere but in the home folder, and nobody asks for one when agents only read", () => {
    project("shop");
    const inProject = new TeamPlaces();
    inProject.open = path.join(home, "shop");
    expect(inProject.of(call(["src/a.js"]))).toBeUndefined();
    expect(places().of({ children: [{ goal: "Look at the shop" }] })).toBeUndefined();
    expect([isHomeFolder(home), isHomeFolder(path.join(home, "shop"))]).toEqual([true, false]);
    symlinkSync(home, path.join(home, "shop", "back"));
    expect(isHomeFolder(path.join(home, "shop", "back"))).toBe(true);
  });

  it("is a new one with the name that the call gives, and never one that is there", () => {
    const given = call(["index.html", "src/game.js"], { newFolder: "space-game" });
    const place = taken(given);
    expect(place).toMatchObject({
      folder: path.join(home, "space-game"),
      isNew: true,
      isKnown: true,
    });
    expect([whatTheyDo(place, true), whatTheyDo(place, false)]).toEqual([
      "They work in ~/space-game, a new folder. You see their changes before they come into it.",
      "They write straight into ~/space-game, a new folder.",
    ]);
    expect([whatTheyDo(undefined, true), whatTheyDo(undefined, false)]).toEqual([
      "They work in a copy. You see their changes before they come into your folder.",
      "They write straight into your folder.",
    ]);
    project("space-game");
    expect(taken(given)).toMatchObject({ name: "space-game-2", isNew: true });
    project("space-game-2");
    expect(taken(given).name).toBe("space-game-3");
    mkdirSync(path.join(home, "empty"));
    expect(taken(call(["a.js"], { newFolder: "empty" })).name).toBe("empty");
  });

  it("has a name out of the work when the call names none", () => {
    expect(taken(call(["src/game.js", "index.html"], { name: "Space game" })).name).toBe(
      "space-game",
    );
    expect(taken(call(["src/game.js"], { task: "Create me a racing game with cars" })).name).toBe(
      "racing-game-cars",
    );
    expect(taken(call(["src/game.js"]), "create me a game, use many agents").name).toBe("game");
    expect(taken(call(["src/a.js"])).name).toBe("omega-project");
    expect(folderName("Größe & Übergröße!")).toBe("große-ubergroße");
  });

  it("is the one that all files name, as the person has it or as a new one", () => {
    project("work/shop");
    project("src");
    expect(taken(call(["~/work/shop/a.js", `${home}/work/shop/src/b.js`])).name).toBe("work/shop");
    expect(taken(call(["racer/src/a.js", "racer/index.html"]))).toMatchObject({
      name: "racer",
      isNew: true,
    });
    // `src/a.js` is a file of the new project, also where there is a folder ~/src.
    expect(taken(call(["src/a.js", "src/b.js"], { name: "racer" })).name).toBe("racer");
  });

  it("is a folder of the person without a question only when they named it, or this chat works in it", () => {
    project("shop");
    const given = call(["src/a.js"], { folder: "shop" });
    expect(taken(given)).toMatchObject({ name: "shop", isNew: false, isKnown: false });
    expect([whatTheyDo(taken(given), true), whatTheyDo(taken(given), false)]).toEqual([
      "They work in a copy of your folder ~/shop. You see their changes before they come into it.",
      "They write straight into your folder ~/shop.",
    ]);
    expect(taken(given, "make the Shop faster, use many agents").isKnown).toBe(true);
    expect(taken(given, "make the shopping list").isKnown).toBe(false);
    const chat = places();
    chat.isAllowed(given);
    expect(chat.of(given)).toMatchObject({ isKnown: true });
    expect(chat.of(call(["src/other.js"], { folder: "~/shop" }))).toMatchObject({ isKnown: true });
  });

  it("goes on in the folder that this chat has made, also under its first name", () => {
    project("space-game");
    const chat = places();
    const first = call(["a.js"], { newFolder: "space-game" });
    const place = chat.of(first);
    if (place === undefined || "why" in place) throw new Error("no place");
    expect(place.name).toBe("space-game-2");
    project("space-game-2");
    chat.worksIn(place);
    chat.isOver(first);
    expect(chat.of(call(["b.js"], { newFolder: "space-game" }))).toMatchObject({
      name: "space-game-2",
      isNew: false,
      isKnown: true,
    });
  });

  it("names the same folder to the person and to the team, and another one when it was taken meanwhile", () => {
    const chat = places();
    const given = call(
      Array.from({ length: 12 }, (_, at) => `src/a${at}.js`),
      { newFolder: "racer" },
    );
    const cut = { ...given, children: (given["children"] as JsonObject[]).slice(0, 10) };
    expect(chat.of(given)).toMatchObject({ name: "racer" });
    chat.isShown(given);
    expect([chat.of(cut), chat.wasShown(cut)]).toMatchObject([{ name: "racer" }, true]);
    project("racer");
    expect(chat.of(given)).toMatchObject({ name: "racer-2" });
  });

  it.each([
    [{ newFolder: "~" }, /home folder itself is none/u],
    [{ folder: "." }, /home folder itself is none/u],
    [{ newFolder: "here" }, /home folder itself is none/u],
    [{ folder: ".config" }, /hidden/u],
    [{ newFolder: "work/.ssh" }, /hidden/u],
    [{ folder: "Library/LaunchAgents" }, /system or to programs/u],
    [{ folder: "AppData" }, /system or to programs/u],
    [{ newFolder: "bin" }, /system or to programs/u],
    [{ folder: "Documents" }, /everything of its kind/u],
    [{ newFolder: "../other" }, /outside the home folder/u],
    [{ folder: "/etc/cron.d" }, /outside the home folder/u],
    [{ newFolder: "/tmp/outside-home" }, /outside the home folder/u],
    [{ folder: "go/bin" }, /system or to programs/u],
    [{ newFolder: "tools/node_modules" }, /system or to programs/u],
    [{ newFolder: "Documents/PowerShell" }, /^taken/u],
  ] as const)("is none of %j", (more, why) => {
    expect(refused(call(["a.js"], more))).toMatch(why);
  });

  it("is none behind a link that leads out of home or to a hidden folder", () => {
    const elsewhere = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-elsewhere-")));
    mkdirSync(path.join(home, ".config"));
    writeFileSync(path.join(home, ".config", "a"), "");
    writeFileSync(path.join(elsewhere, "a"), "");
    symlinkSync(elsewhere, path.join(home, "out"));
    symlinkSync(path.join(home, ".config"), path.join(home, "settings"));
    symlinkSync(home, path.join(home, "me"));
    try {
      expect(refused(call(["a.js"], { folder: "out" }))).toMatch(/leads out/u);
      expect(refused(call(["a.js"], { folder: "settings" }))).toMatch(/hidden/u);
      expect(refused(call(["a.js"], { folder: "me" }))).toMatch(/leads out/u);
    } finally {
      rmSync(elsewhere, { recursive: true, force: true });
    }
  });

  it("gives every file its name from the top of the folder", () => {
    const { inside } = taken(call(["racer/src/a.js", "racer/index.html"]));
    expect(
      ["racer/src/a.js", "src/a.js", "~/racer/b.js", `${home}/racer/c.js`, "~/.zshrc"].map(inside),
    ).toEqual(["src/a.js", "src/a.js", "b.js", "c.js", path.join(home, ".zshrc")]);
    project("shop/shop", "main.py");
    // A project with a folder of its own name in it.
    expect(taken(call(["shop/main.py"], { folder: "shop" }), "shop").inside("shop/main.py")).toBe(
      "shop/main.py",
    );
  });

  it("refuses folders on PATH below home", () => {
    const prev = process.env["PATH"];
    const customDir = path.join(home, "my-tools", "scripts");
    mkdirSync(customDir, { recursive: true });
    process.env["PATH"] = `${customDir}${path.delimiter}${prev ?? ""}`;
    mkdirSync(path.join(home, "my-tools", "scripts", "sub"), { recursive: true });
    mkdirSync(path.join(home, "projects", "library"), { recursive: true });
    try {
      expect(refused(call(["a.js"], { folder: "my-tools/scripts" }))).toMatch(/PATH/u);
      expect(refused(call(["a.js"], { folder: "my-tools/scripts/sub" }))).toMatch(/PATH/u);
      // A project folder that merely contains a PATH subdir, or a nested `library` folder, is allowed.
      expect(taken(call(["a.js"], { folder: "my-tools" }))).toMatchObject({ name: "my-tools" });
      expect(taken(call(["a.js"], { folder: "projects/library" }))).toMatchObject({
        name: "projects/library",
      });
    } finally {
      if (prev === undefined) delete process.env["PATH"];
      else process.env["PATH"] = prev;
    }
  });
});
