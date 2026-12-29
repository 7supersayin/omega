import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { rememberPasted } from "../hidden-keys.js";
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
