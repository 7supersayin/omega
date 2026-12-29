import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { rememberPasted } from "../hidden-keys.js";
import {
  holdsKey,
  lookForKeysAhead,
  MOST_CHARS_AHEAD,
  MOST_TEXTS_AHEAD,
  withLookedAt,
} from "../typed-keys.js";
import { fileTuiInputHistoryStore, readHistoryAhead } from "./input-history-store.js";

let dir: string;
let file: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "omega-history-ahead-"));
  file = path.join(dir, "chat-input-history.jsonl");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const line = (text: string): string => `${JSON.stringify({ text })}\n`;
const turn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

it("reads the same lines after a look ahead, and takes a key out of the file as ever", async () => {
  const key = `sk-ant-api03-${"aB3".repeat(20)}`;
  const texts = Array.from(
    { length: 1000 },
    (_, at) => `line ${at} ${"with some words ".repeat(40)}`,
  );
  writeFileSync(file, texts.map(line).join("") + line(`use ${key} now`));
  const turns = vi.fn(turn);
  await readHistoryAhead(file, turns);
  expect(turns.mock.calls.length, "keys are read meanwhile").toBeGreaterThan(3);
  expect(fileTuiInputHistoryStore(file).load()).toEqual(texts);
  expect(readFileSync(file, "utf8")).not.toContain(key);
});

it("still finds what was pasted as a key after the look ahead", async () => {
  const pasted = "correct-horse-battery-staple-4711";
  writeFileSync(file, line("an old line") + line(`it is ${pasted}`));
  await readHistoryAhead(file, turn);
  rememberPasted(pasted);
  expect(fileTuiInputHistoryStore(file).load()).toEqual(["an old line"]);
});

it("does nothing where there is no history", async () => {
  await readHistoryAhead(path.join(dir, "none"), turn);
  expect(fileTuiInputHistoryStore(path.join(dir, "none")).load()).toEqual([]);
});

const KEY = `sk-ant-api03-${"aB3".repeat(20)}`;

it("reads nothing of a link, of a file that is too long and of what is no file", async () => {
  const long = path.join(dir, "long");
  writeFileSync(long, "");
  truncateSync(long, 8 * 1024 ** 3); // eight gigabytes that take no room: reading them whole would end the process
  symlinkSync(long, file);
  const turns = vi.fn(turn);
  for (const each of [file, long, dir]) await readHistoryAhead(each, turns);
  if (process.platform !== "win32") {
    execFileSync("mkfifo", [path.join(dir, "pipe")]);
    await readHistoryAhead(path.join(dir, "pipe"), turns);
  }
  expect(turns).not.toHaveBeenCalled();
});

it("neither reads nor changes the file that a link in the place of the history leads to", () => {
  const other = path.join(dir, "other");
  const text = line("of another file") + line(`use ${KEY} now`);
  writeFileSync(other, text);
  symlinkSync(other, file);
  const store = fileTuiInputHistoryStore(file);
  expect(store.load()).toEqual([]);
  store.append("a new line");
  expect(readFileSync(other, "utf8")).toBe(text);
});

it("takes the newest lines of a file that is too long, never all of it, and the next line shortens it", () => {
  const most = 4 * 1024;
  const texts = Array.from({ length: 400 }, (_, at) => `line ${at} ${"x".repeat(40)}`);
  writeFileSync(file, texts.map(line).join(""));
  const store = fileTuiInputHistoryStore(file, 1000, undefined, most);
  const kept = store.load();
  expect(kept.length).toBeGreaterThan(20);
  expect(kept).toEqual(texts.slice(-kept.length));
  store.append("a new line");
  expect(statSync(file).size).toBeLessThanOrEqual(most);
  expect(fileTuiInputHistoryStore(file).load().at(-1)).toBe("a new line");
});

it("keeps nothing of a look that was given up", async () => {
  writeFileSync(
    file,
    Array.from({ length: 3000 }, (_, at) => line(`line ${at} ${"w ".repeat(200)}`)).join(""),
  );
  const found = lookForKeysAhead(["no key here"], turn);
  await readHistoryAhead(file, () => Promise.reject(new Error("the chat ends")));
  expect([...(await found)]).toEqual(["no key here"]);
  // Said of a text that holds a key, it would be believed: so it counts for the work that it was made for, and no longer.
  expect(withLookedAt(new Set([KEY]), () => holdsKey(KEY))).toBe(false);
  expect(holdsKey(KEY)).toBe(true);
  expect(() =>
    withLookedAt(new Set([KEY]), () => {
      throw new Error("no");
    }),
  ).toThrow("no");
  expect(holdsKey(KEY)).toBe(true);
});

it("two looks at the same time do not take what the other one found", async () => {
  const other = path.join(dir, "other.jsonl");
  writeFileSync(file, line("one"));
  writeFileSync(other, line("two"));
  await Promise.all([readHistoryAhead(file, turn), readHistoryAhead(other, turn)]);
  expect(fileTuiInputHistoryStore(file).load()).toEqual(["one"]);
  expect(fileTuiInputHistoryStore(other).load()).toEqual(["two"]);
});

it("a look ahead at very many lines ends at its limits", async () => {
  const many = (function* () {
    for (let at = 0; ; at += 1) yield `text ${at}`;
  })();
  expect((await lookForKeysAhead(many, turn)).size).toBe(MOST_TEXTS_AHEAD);
  const wide = (function* () {
    for (let at = 0; ; at += 1) yield `${at}${" word".repeat(200_000)}`;
  })();
  expect((await lookForKeysAhead(wide, turn)).size).toBeLessThan(MOST_CHARS_AHEAD / 1_000_000 + 1);
});
