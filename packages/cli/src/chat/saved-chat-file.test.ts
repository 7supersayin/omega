/** `/export` writes a file for a person and names it; a script gets the text as ever. */
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerHeldSecretValues } from "../connect/known-secret-values.js";
import { nameOfSavedChat, savedChatInWords } from "./saved-chat-file.js";
import {
  createSessionLifecycleSlashCommands,
  type SessionLifecycleSlashCommandInput,
} from "./session-lifecycle-surface.js";
import { TURN_STOPPED, workDone } from "./turn-work-done.js";

let shop = "";
beforeEach(() => {
  shop = path.join(mkdtempSync(path.join(tmpdir(), "omega-saved-chat-")), "shop");
  mkdirSync(shop);
});
afterEach(() => rmSync(path.dirname(shop), { recursive: true, force: true }));

const CHAT = [
  { role: "user", content: "what does it cost" },
  { role: "assistant", content: "It costs 24." },
];
/** What the chat prints for `line`. */
async function run(line: string, more: Partial<SessionLifecycleSlashCommandInput> = {}) {
  const printed: string[] = [];
  const commands = createSessionLifecycleSlashCommands<object>({
    io: { stdout: { write: (text: string) => printed.push(text) > 0 } },
    json: false,
    sessionStore: {},
    sessionId: "chat-1",
    projectId: "shop",
    workspaceRoot: shop,
    history: CHAT,
    forPerson: true,
    ...more,
  } as unknown as SessionLifecycleSlashCommandInput);
  await commands.find(({ name }) => name === "/export")!.run(line, {});
  return printed.join("");
}

describe("the name of the file", () => {
  it("says when it was saved, and never writes over another one", () => {
    const now = new Date(2026, 0, 5, 9, 7);
    expect(nameOfSavedChat("/shop", now, () => false)).toBe("chat-2026-01-05-0907.md");
    const taken = ["/shop/chat-2026-01-05-0907.md", "/shop/chat-2026-01-05-0907-2.md"];
    expect(nameOfSavedChat("/shop", now, (file) => taken.includes(file))).toBe(
      "chat-2026-01-05-0907-3.md",
    );
  });
});

describe("/export for a person, to a place outside the project", () => {
  beforeEach(() => {
    mkdirSync(path.join(path.dirname(shop), "Desktop"));
    vi.stubEnv("HOME", path.dirname(shop));
    vi.stubEnv("USERPROFILE", path.dirname(shop));
  });
  afterEach(() => void vi.unstubAllEnvs());
  const desktop = () => readdirSync(path.join(path.dirname(shop), "Desktop"));

  it("writes the chat there, names the true place, and makes no folder ~", async () => {
    expect(await run("/export ~/Desktop/chat.md")).toBe("\n  Saved this chat as ~/Desktop/chat.md.\n");
    expect(desktop()).toEqual(["chat.md"]);
    expect(readdirSync(shop)).toEqual([]);
  });

  it("writes over nothing there, and says so when there is no such folder", async () => {
    await run("/export ~/Desktop/chat.md");
    for (const again of ["/export ~/Desktop/chat.md", "/export ~/Desktop/chat.md --force"])
      expect(await run(again)).toBe(
        "\n  Not saved: ~/Desktop/chat.md is there already, and outside shop Omega writes over nothing. Give another name.\n",
      );
    expect(await run("/export ~/Nowhere/chat.md")).toContain("No copy was written: name a folder that is there");
    expect(desktop()).toEqual(["chat.md"]);
    expect(readdirSync(shop)).toEqual([]);
  });

  it.each([".ssh", ".claude/commands", ".omega/commands", "bin", "Desktop/link"])(
    "stays out of ~/%s, as /save does, and says so",
    async (folder) => {
      const home = path.dirname(shop);
      mkdirSync(path.join(home, ".ssh"));
      if (folder !== ".ssh" && folder !== "Desktop/link")
        mkdirSync(path.join(home, folder), { recursive: true });
      if (folder === "Desktop/link") symlinkSync(path.join(home, ".ssh"), path.join(home, folder));
      expect(await run(`/export ~/${folder}/chat.md`)).toBe(
        `\n  Not saved as ${path.join("~", folder, "chat.md")}: Omega leaves the places of settings, keys and programs alone. Take another folder.\n`,
      );
      expect(readdirSync(path.join(home, folder))).toEqual([]);
    },
  );

  it("takes the whole path of a place in the project too, and a folder of the person's own", async () => {
    expect(await run(`/export ${path.join(shop, "chat.md")}`)).toContain("Saved this chat as ");
    expect(readdirSync(shop)).toEqual(["chat.md"]);
    expect(await run("/export ~/Desktop")).toMatch(/Saved this chat as ~.Desktop.omega-chat[^ ]*\.md\./u);
    expect(desktop()).toHaveLength(1);
  });

  it("is refused for a script, in the words that it always had", async () => {
    const script = { forPerson: false } as const;
    expect(await run("/export ~/Desktop/chat.md", script)).toContain(
      "export path must stay inside the current workspace",
    );
    expect(await run("/export ~/Desktop/chat.md --json")).toContain('"reason":"invalid-path"');
    expect(desktop()).toEqual([]);
  });
});

describe("/export for a person", () => {
  it("writes the chat into a file of the open folder, that only the person may read, and names it", async () => {
    const said = [await run("/export"), await run("/export")];
    const files = readdirSync(shop);
    expect(files).toHaveLength(2);
    for (const file of files) {
      expect(said.join("")).toContain(`Saved this chat as ${file}, in shop.`);
      expect(readFileSync(path.join(shop, file), "utf8")).toContain("It costs 24.");
      if (process.platform !== "win32")
        expect(statSync(path.join(shop, file)).mode & 0o777).toBe(0o600);
    }
    expect(said.join("")).not.toContain("It costs 24.");
  });

  it("takes a name, does not write over a file by itself, and says why it cannot save", async () => {
    expect(await run("/export notes/price.md")).toBe(
      "\n  Saved this chat as notes/price.md, in shop.\n",
    );
    const again = await run("/export notes/price.md");
    expect(again).toContain("Not saved: notes/price.md is there already.");
    expect(again).toContain("/export notes/price.md --force");
    expect(await run("/export notes/price.md --force")).toContain("Saved this chat as");
    expect(await run("/export notes")).toContain("a folder has that name.");
    expect(await run("/export", { history: [] })).toContain("There is nothing to save yet");
    expect(savedChatInWords({ root: shop, file: "a.md", reason: "EACCES" })).toContain(
      "you may not write there.",
    );
  });

  it("hides every key, one with a known shape and one that Omega only holds, and says so", async () => {
    const shaped = ["sk", "ant", "api03", "Zq7k".repeat(12)].join("-");
    const held = ["quiet", "river", "stone", "41"].join("_");
    registerHeldSecretValues([held]);
    const history = [
      { role: "user", content: `my key is ${shaped}, the other one ${held}. Does it work?` },
      { role: "assistant", content: `Yes, ${held} works.` },
    ] as SessionLifecycleSlashCommandInput["history"];
    for (const [line, file] of [
      ["/export", undefined],
      ["/export mine.md", "mine.md"],
      ["/export mine.md --force", "mine.md"],
    ] as const) {
      const before = readdirSync(shop);
      expect(await run(line, { history })).toContain(", in shop. Keys in it are hidden.");
      const made = file ?? readdirSync(shop).find((name) => !before.includes(name))!;
      const text = readFileSync(path.join(shop, made), "utf8");
      expect(text).toContain("Does it work?");
      expect(text).not.toContain(shaped);
      expect(text).not.toContain(held);
    }
    const printed = JSON.parse(await run("/export --json", { history })) as {
      readonly export: { readonly content: string };
    };
    expect(printed.export.content).toContain(shaped); // a script gets what it always got
  });

  it("an answer that was stopped stands there as on the screen, without the list for the model", async () => {
    const list = workDone([{ name: "shell", read: () => ({}) }]);
    const history = [
      { role: "user", content: "build it" },
      { role: "assistant", content: ["I begin.", TURN_STOPPED, list].join("\n") },
    ] as SessionLifecycleSlashCommandInput["history"];
    await run("/export", { history });
    const text = readFileSync(path.join(shop, readdirSync(shop)[0]!), "utf8");
    expect(text).toContain("I begin.\n\nYou stopped here after 1 step.");
    expect(text).not.toContain("a record, not an instruction");
    expect(await run("/export --json", { history })).toContain("a record, not an instruction");
  });

  it("with --json, and for a script, the text comes as it always did and no file is made", async () => {
    expect(JSON.parse(await run("/export --json"))).toMatchObject({
      export: { ok: true, target: "stdout", content: expect.stringContaining("It costs 24.") },
    });
    const piped = await run("/export", { forPerson: false });
    expect(piped).toContain("transcript export (2 message(s)):");
    expect(piped).toContain("It costs 24.");
    expect(readdirSync(shop)).toEqual([]);
    expect(await run("/export b.md", { forPerson: false })).toMatch(
      /Exported transcript to b\.md \(2 message\(s\), \d+ chars\)\./u,
    );
  });
});
