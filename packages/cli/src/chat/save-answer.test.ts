/** `/save` for a person: `~` is their home folder, the sentence names the true place, and nothing that is there is lost. A script gets what it always got. */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { LocalSandbox } from "@omega/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handleSaveLatestAssistant } from "./context-files.js";

const ANSWER = "Bread costs 2.40.\n";
let home: string;
let shop: string;
beforeEach(() => {
  home = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-save-answer-")));
  shop = path.join(home, "work", "shop");
  mkdirSync(shop, { recursive: true });
  mkdirSync(path.join(home, "Desktop"));
  vi.stubEnv("HOME", home);
  vi.stubEnv("USERPROFILE", home);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

type Undone = Parameters<
  NonNullable<NonNullable<Parameters<typeof handleSaveLatestAssistant>[5]>["recordUndo"]>
>[0];

/** What `/save <typed>` says, for somebody who types in the chat or for a script. */
async function save(typed: string, { person = true, force = false, json = false } = {}) {
  const said: string[] = [];
  const undone: Undone[] = [];
  const io = {
    stdout: { write: (text: string) => said.push(text) > 0 },
    ...(person ? { personTyped: true } : { isTty: false, stdin: (async function* () {})() }),
  } as unknown as Parameters<typeof handleSaveLatestAssistant>[3];
  await handleSaveLatestAssistant(typed, ANSWER, new LocalSandbox(shop), io, json, {
    force,
    recordUndo: (delta) => undone.push(delta),
  });
  return { said: said.join("").trim(), undone };
}
const read = (...parts: string[]) => readFileSync(path.join(home, ...parts), "utf8");

describe("/save of a person", () => {
  it("~/Desktop is the Desktop: the file lies there, only for its owner, and no folder ~ is made", async () => {
    const { said } = await save("~/Desktop/prices.md");
    expect(said).toBe("Saved the answer as ~/Desktop/prices.md.");
    expect(read("Desktop", "prices.md")).toBe(ANSWER);
    expect(readdirSync(shop)).toEqual([]);
    if (process.platform !== "win32")
      expect(statSync(path.join(home, "Desktop", "prices.md")).mode & 0o777).toBe(0o600);
  });

  it("means the home folder also in a project that has a folder ~ from an earlier version", async () => {
    mkdirSync(path.join(shop, "~", "Desktop"), { recursive: true });
    await save("~/Desktop/prices.md");
    expect(read("Desktop", "prices.md")).toBe(ANSWER);
    expect(readdirSync(path.join(shop, "~", "Desktop"))).toEqual([]);
  });

  it.each([
    ["~/work/shop/a.md", "a.md"],
    ["notes/a.md", path.join("notes", "a.md")],
    ['"my answer.md"', "my answer.md"],
    ["my answer.md", "my answer.md"],
  ])("%s is a file of the project", async (typed, file) => {
    expect((await save(typed)).said).toBe(`Saved the answer as ${file}, in shop.`);
    expect(read("work", "shop", file)).toBe(ANSWER);
  });

  it("the whole path and ../ are places too, and so is a name with an escaped blank", async () => {
    expect((await save(path.join(home, "Desktop", "one.md"))).said).toBe(
      "Saved the answer as ~/Desktop/one.md.",
    );
    expect((await save("../two.md")).said).toBe("Saved the answer as ~/work/two.md.");
    if (process.platform !== "win32") {
      await save("~/Desktop/my\\ prices.md");
      expect(read("Desktop", "my prices.md")).toBe(ANSWER);
    }
  });

  it("writes over nothing outside the project, not even with --force", async () => {
    writeFileSync(path.join(home, "Desktop", "prices.md"), "mine");
    for (const force of [false, true]) {
      expect((await save("~/Desktop/prices.md", { force })).said).toBe(
        "Not saved: ~/Desktop/prices.md is there already, and outside shop Omega writes over nothing. Give another name.",
      );
      expect(read("Desktop", "prices.md")).toBe("mine");
    }
  });

  it("says that a link leads nowhere, and makes nothing behind it", async () => {
    symlinkSync(path.join(home, "nowhere"), path.join(home, "Desktop", "dead.md"));
    expect((await save("~/Desktop/dead.md")).said).toBe(
      `Not saved as ${path.join("~", "Desktop", "dead.md")}: a link of that name is there, and it leads nowhere.`,
    );
    expect(existsSync(path.join(home, "nowhere"))).toBe(false);
  });

  it("asks for --force inside the project, and /undo knows the old file", async () => {
    writeFileSync(path.join(shop, "a.md"), "old");
    expect((await save("a.md")).said).toBe(
      "Not saved: a.md is there already. Give another name, or write over it: /save a.md --force",
    );
    expect(read("work", "shop", "a.md")).toBe("old");
    const { said, undone } = await save("a.md", { force: true });
    expect(said).toBe("Saved the answer as a.md, in shop. /undo brings the old one back.");
    expect(undone).toEqual([{ path: "a.md", before: "old", after: ANSWER }]);
  });

  it.each([
    ["~/Nowhere/prices.md", "Not saved: there is no folder ~/Nowhere."],
    [
      "~/Desktop",
      "Not saved: ~/Desktop is a folder. Give the file a name too: /save ~/Desktop/answer.md",
    ],
    ["~", "Not saved: ~ is a folder. Give the file a name too: /save ~/answer.md"],
  ])("%s: says why, and makes nothing", async (typed, words) => {
    expect((await save(typed)).said).toBe(words);
    expect(readdirSync(home).sort()).toEqual(["Desktop", "work"]);
    expect(readdirSync(shop)).toEqual([]);
  });

  it.skipIf(process.platform === "win32")(
    "stays out of the places of settings, keys and programs, also through a link",
    async () => {
      for (const name of [".ssh", ".config"]) mkdirSync(path.join(home, name));
      mkdirSync(path.join(home, "Library", "LaunchAgents"), { recursive: true });
      symlinkSync(path.join(home, ".ssh"), path.join(home, "Desktop", "keys"));
      for (const typed of [
        "~/.zshenv",
        "~/.ssh/authorized_keys",
        "~/.config/start.md",
        "~/Library/LaunchAgents/a.plist",
        "~/Desktop/keys/authorized_keys",
      ])
        expect((await save(typed)).said, typed).toMatch(
          /^Not saved as .*settings, keys and programs/u,
        );
      expect(existsSync(path.join(home, ".zshenv"))).toBe(false);
      expect(readdirSync(path.join(home, ".ssh"))).toEqual([]);
    },
  );
});

describe("/save of a script", () => {
  it("prints and does what it always did", async () => {
    expect((await save("out/a.md", { person: false })).said).toBe(
      `Saved latest assistant reply to out/a.md (${ANSWER.length} chars).`,
    );
    expect((await save("../a.md", { person: false })).said).toMatch(
      /^⚠ could not save \.\.\/a\.md: /u,
    );
    expect(JSON.parse((await save("b.md", { json: true })).said)).toEqual({
      save: { ok: true, path: "b.md", chars: ANSWER.length },
    });
    expect((await save("out/a.md", { person: false })).said).toBe(
      "Refused to overwrite existing file out/a.md. Pass `/save out/a.md --force` to replace it.",
    );
  });
});
