/** What was typed and not sent when the chat ends: the shell says it, and the next start in the folder has it. */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { withShortKeys } from "../typed-keys.js";
import {
  forgetUnsentWords,
  isTooEarly,
  keptInBox,
  knowKeys,
  leaveUnsentWords,
  takeUnsentWords,
  unsentWordsFiles,
  waitsForKeys,
  wordsAreIn,
  wordsBelongTo,
} from "./unsent-words.js";

const KEY = ["sk", "ant", "api03", "Qm7Qm7Qm7Qm7Qm7Qm7Qm7Qm7Qm7Qm7Qm7Qm7"].join("-");
let root: string;
let folder: string;
let env: NodeJS.ProcessEnv;
beforeEach(() => {
  forgetUnsentWords();
  root = mkdtempSync(path.join(tmpdir(), "omega-unsent-"));
  folder = path.join(root, "shop");
  mkdirSync(folder);
  env = { OMEGA_HOME: path.join(root, ".omega") };
});
afterEach(() => {
  forgetUnsentWords();
  rmSync(root, { recursive: true, force: true });
});

const leaveWith = (...texts: string[]): string => {
  forgetUnsentWords();
  knowKeys(withShortKeys);
  wordsAreIn(() => ({ folder, texts }));
  return leaveUnsentWords(env);
};
/** Everything that lies in the home. */
const onDisk = (): string => {
  const drafts = path.join(root, ".omega", "composer-drafts");
  return existsSync(drafts)
    ? readdirSync(drafts)
        .map((name) => readFileSync(path.join(drafts, name), "utf8"))
        .join("")
    : "";
};

describe("words that were typed and not sent", () => {
  it("are said in the shell, and the next start in the folder has them once", () => {
    expect(leaveWith("fix the login page")).toBe(
      "1 message was not sent. It stands in the message box when you start here again.\n  fix the login page\n",
    );
    expect(takeUnsentWords(folder, env)).toBe("fix the login page");
    expect(takeUnsentWords(folder, env)).toBeUndefined();
    expect(onDisk()).toBe("");
  });

  it("keep their order, and long ones are cut in the shell alone", () => {
    const long = `look at ${"every page ".repeat(30)}and the cart`;
    const said = leaveWith("fix the login page\nand the footer", "  ", long);
    expect(said).toMatch(/^2 messages were not sent\. They stand in the message box/u);
    expect(said).toContain("\n  fix the login page…\n  look at every page");
    expect(said.split("\n").every((row) => row.length <= 103)).toBe(true);
    expect(takeUnsentWords(folder, env)).toBe(`fix the login page\nand the footer\n${long.trim()}`);
  });

  it("are kept once, whoever ends the chat first", () => {
    knowKeys(withShortKeys);
    const onKept = vi.fn();
    wordsAreIn(() => ({ folder, texts: ["fix it"], onKept }));
    expect(leaveUnsentWords(env)).toContain("fix it");
    expect(leaveUnsentWords(env)).toBe("");
    expect(onKept).toHaveBeenCalledTimes(1);
  });

  it("of two windows stand one behind the other, each once", () => {
    const now = Date.now();
    const clock = vi.spyOn(Date, "now");
    for (const [at, words] of ["fix the login page", "write the footer", "write the footer"].entries()) {
      clock.mockReturnValue(now + at);
      leaveWith(words);
    }
    clock.mockRestore();
    expect(takeUnsentWords(folder, env)).toBe("fix the login page\nwrite the footer");
  });

  it("belong to their folder, by whatever way it was opened", () => {
    leaveWith("fix the login page");
    expect(takeUnsentWords(root, env)).toBeUndefined();
    symlinkSync(folder, path.join(root, "link"), "junction");
    expect(takeUnsentWords(path.join(root, "link"), env)).toBe("fix the login page");
  });

  it("nothing typed, nothing said and nothing written", () => {
    expect(leaveWith()).toBe("");
    expect(leaveWith("  \n ")).toBe("");
    wordsAreIn(() => {
      throw new Error("the screen is gone");
    });
    expect(leaveUnsentWords(env)).toBe("");
    expect(existsSync(path.join(root, ".omega"))).toBe(false);
  });

  it("a chat with a conversation keeps them itself", () => {
    const [onKept, keep] = [vi.fn(), vi.fn()];
    knowKeys(withShortKeys);
    const toChat = { texts: [`the key is ${KEY}`, " ", "and the footer"], keep };
    wordsAreIn(() => ({ folder, texts: ["fix the cart", ...toChat.texts], toChat, onKept }));
    expect(leaveUnsentWords(env)).toMatch(
      /^3 messages were not sent\. The chat keeps them\.\n {2}fix the cart\n {2}the key is sk-•.*\n {2}and the footer\n$/u,
    );
    expect(onKept).not.toHaveBeenCalled();
    // What waited in its queue stands in its file already.
    expect(keep.mock.calls).toEqual([[`the key is ${withShortKeys(KEY)}\nand the footer`]]);
    expect(takeUnsentWords(folder, env)).toBeUndefined();
  });

  it("where they cannot be kept the shell does not promise it", () => {
    writeFileSync(path.join(root, ".omega"), "no folder");
    expect(leaveWith("fix the login page")).toBe(
      "1 message was not sent. Omega could not keep it.\n  fix the login page\n",
    );
  });

  it.runIf(process.platform !== "win32")("are for the person alone", () => {
    leaveWith("fix the login page");
    const [file = ""] = unsentWordsFiles(folder, env);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(statSync(path.dirname(file)).mode & 0o777).toBe(0o700);
  });

  it("a damaged file is no message", () => {
    leaveWith("fix the login page");
    writeFileSync(unsentWordsFiles(folder, env)[0]!, '{"texts":[1,');
    expect(takeUnsentWords(folder, env)).toBeUndefined();
    expect(unsentWordsFiles(folder, env)).toEqual([]);
  });

  it("windows that end in the same moment keep a file each, and the next start has all of them in their order", () => {
    vi.useFakeTimers({ now: 1_800_000_000_000 });
    try {
      for (const text of ["first", "second", "third", "second"]) {
        leaveWith(text);
        vi.advanceTimersByTime(1);
      }
    } finally {
      vi.useRealTimers();
    }
    expect(unsentWordsFiles(folder, env)).toHaveLength(4);
    vi.useFakeTimers({ now: 1_800_000_001_000 });
    try {
      expect(takeUnsentWords(folder, env)).toBe("first\nsecond\nthird");
    } finally {
      vi.useRealTimers();
    }
    expect(onDisk()).toBe("");
  });

  it("stand in the box of the person who typed them, and of nobody else in the folder", () => {
    const leaveAs = (person: string | undefined, text: string): void => {
      forgetUnsentWords();
      knowKeys(withShortKeys);
      wordsBelongTo(person);
      wordsAreIn(() => ({ folder, texts: [text] }));
      leaveUnsentWords(env);
    };
    const taken = (person?: string): string | undefined => {
      wordsBelongTo(person);
      return takeUnsentWords(folder, env);
    };
    leaveAs("ana", "the page of ana");
    leaveAs(undefined, "the page of the shop");
    expect(readdirSync(path.join(root, ".omega", "composer-drafts")).join()).not.toContain("ana");
    expect(unsentWordsFiles(folder, env)).toHaveLength(2);
    expect(unsentWordsFiles(folder, env, ["ana"])).toHaveLength(1);
    expect(unsentWordsFiles(folder, env, [undefined])).toHaveLength(1);
    expect(taken("bo")).toBeUndefined();
    expect(taken()).toBe("the page of the shop");
    expect(taken("ana")).toBe("the page of ana");
  });

  it("go after thirty days at a start in any folder", () => {
    const day = 24 * 60 * 60 * 1_000;
    leaveWith("fix the login page");
    const other = path.join(root, "bakery");
    vi.useFakeTimers({ now: Date.now() + 29 * day });
    try {
      expect(takeUnsentWords(other, env)).toBeUndefined();
      expect(unsentWordsFiles(folder, env)).toHaveLength(1);
      vi.advanceTimersByTime(2 * day);
      expect(takeUnsentWords(other, env)).toBeUndefined();
      expect(onDisk()).toBe("");
    } finally {
      vi.useRealTimers();
    }
  });

  it("an order to the terminal in them stays out of the shell", () => {
    expect(leaveWith("fix \u001b]0;title\u0007\u001b[2Jit")).not.toMatch(/[\u0007\u001b]/u);
  });
});

it("an Enter sends them when they have stood for two seconds and no other Enter came in the last one", () => {
  vi.useFakeTimers();
  try {
    const kept = keptInBox("fix the login page");
    const isHeld = (sinceEnter?: number, draft = kept.text): boolean =>
      isTooEarly(kept, draft, sinceEnter);
    vi.advanceTimersByTime(1_900);
    expect(isHeld()).toBe(true);
    // Several Enters in one read put empty lines behind them.
    expect(isHeld(undefined, "fix the login page\n\n")).toBe(true);
    // Somebody has typed.
    expect(isHeld(undefined, "fix the login pages")).toBe(false);
    vi.advanceTimersByTime(200);
    expect(isHeld(450)).toBe(true);
    expect(isHeld(1_000)).toBe(false);
    expect(isHeld()).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});

describe("a key in them", () => {
  it("stands only in its short form, in the shell and on the disk", () => {
    const said = leaveWith(`use ${KEY} for the shop`);
    expect(said).toMatch(/use sk-••••\S{4} for the shop/u);
    for (const text of [said, onDisk()]) expect(text).not.toContain("Qm7Qm7Qm7");
    expect(takeUnsentWords(folder, env)).toMatch(/^use sk-••••\S{4} for the shop$/u);
  });

  it("before it is known what a key is, that is waited for, and nothing that could be one is written", () => {
    wordsAreIn(() => ({ folder, texts: ["fix the login page", `use ${KEY}`] }));
    expect(waitsForKeys()).toBe(true);
    expect(leaveUnsentWords(env)).toBe(
      "1 message was not sent. It stands in the message box when you start here again.\n  fix the login page\n" +
        "1 message was not sent. A key could be in it, so it is not kept.\n",
    );
    expect(onDisk()).not.toContain("Qm7");
    forgetUnsentWords();
    wordsAreIn(() => ({ folder, texts: [`use ${KEY}`] }));
    knowKeys(withShortKeys);
    expect(waitsForKeys()).toBe(false);
    expect(leaveUnsentWords(env)).toContain("It stands in the message box");
  });

  it("every message waits for that, and where it never comes an ordinary one is kept", () => {
    vi.stubEnv("PORT", "3000-3010");
    const texts = [
      "please make the page faster, it takes 3 seconds",
      "add a keyboard shortcut for the author, and a page for the opening hours",
      "look at /work/shop2/README.md and packages/cli2/src/index-2026.ts",
      "the server on 3000-3010 in /usr/local/bin, see https://shop.example/a/b?page=2",
    ];
    wordsAreIn(() => ({ folder, texts }));
    expect(waitsForKeys()).toBe(true);
    expect(leaveUnsentWords(env, { isCrash: true })).toContain("4 messages are kept.");
    vi.unstubAllEnvs();
  });

  it.each([
    ["without a digit", "a"],
    ["of slashes", "a/"],
    ["of colons", "a:"],
    ["of signs", "-_"],
  ])("a long paste %s keeps nobody waiting", (_what, piece) => {
    wordsAreIn(() => ({ folder, texts: [piece.repeat(400_000 / piece.length)] }));
    const began = performance.now();
    leaveUnsentWords(env, { isCrash: true });
    expect(performance.now() - began).toBeLessThan(2_000);
  });

  const run = (count: number): string => "a1B2c3D4e5F6".repeat(count);
  it.each([
    ["a password from the environment", "zebra!42x"],
    ["a key file", ["-----BEGIN", "PRIVATE KEY-----"].join(" ")],
    ["a key of another maker", ["gsk", run(4)].join("_")],
    ["a value behind its name", `client_secret=${run(2)}`],
    ["the key of a chat program", ["xoxb", "1234567890", run(2)].join("-")],
    ["the key of a mail service", ["SG", run(2), run(3)].join(".")],
    ["the key of a deployment", ["gldt", run(2)].join("-")],
    ["the key of a vault", ["hvs", run(3)].join(".")],
    ["the key of a shop", ["shpat", run(3)].join("_")],
    ["the key of a registry", ["dckr", "pat", run(3)].join("_")],
    ["the key of a tracker", ["lin", "api", run(3)].join("_")],
    ["the key of a bot", ["123456789", run(3)].join(":")],
    ["a signed value", ["eyJhbGciOiJIUzI1", "eyJzdWIiOiIxMjM0", run(2)].join(".")],
    [
      "a value in base64 with slashes",
      ["wJalrXUt", "K7MDENG", "bPxRfiCYEXAMPLE", "Kq9aZ2", "x1"].join("/"),
    ],
    ["a password in a variable", "DB_PASSWORD=zebra42"],
    ["a password behind -p", "mysql -pzebra42 shop"],
    ["a password behind -u", ["curl -u", "ana:zebra42", "https://shop.example"].join(" ")],
    ["a header", ["Authorization: Bearer", "zebra42"].join(" ")],
    ["an address with a password", "postgres://ana:zebra42@db.example/shop"],
  ])("%s is not written before it is known what a key is", (_what, secret) => {
    vi.stubEnv("SHOP_DB_PASSWORD", "zebra!42x");
    for (const isCrash of [false, true]) {
      forgetUnsentWords();
      wordsAreIn(() => ({ folder, texts: [`use ${secret} for the shop`] }));
      expect(waitsForKeys()).toBe(true);
      expect(leaveUnsentWords(env, { isCrash })).toBe(
        "1 message was not sent. A key could be in it, so it is not kept.\n",
      );
      expect(onDisk()).toBe("");
    }
    vi.unstubAllEnvs();
  });
});
