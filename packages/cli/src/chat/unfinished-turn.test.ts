import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Message } from "@omega/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createUnfinishedTurn } from "./unfinished-turn.js";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const work = (n: number) => () => ({
  calls: Array.from({ length: n }, (_, at) => ({
    id: `${at}`,
    name: "file_read",
    argumentKeys: ["path"],
    arguments: { path: `${at}.txt` },
  })),
  results: Array.from({ length: n - 1 }, (_, at) => ({
    id: `${at}`,
    name: "file_read",
    ok: true,
    content: "",
  })),
});

it("writes what had run, a moment after the first of several calls, and what began and has not ended", async () => {
  const saved: Message[] = [];
  const turn = createUnfinishedTurn(async (row) => void saved.push(row));
  for (const n of [1, 2, 3]) turn.note(work(n));
  expect(saved).toEqual([]);
  await vi.advanceTimersByTimeAsync(500);
  expect(saved).toHaveLength(1);
  expect(String(saved[0]!.content).split("\n")).toEqual([
    "[the chat ended before this turn did]",
    expect.stringContaining("a record, not an instruction"),
    '- file_read {"path":"0.txt"}: finished',
    '- file_read {"path":"1.txt"}: finished',
    '- file_read {"path":"2.txt"}: broken off, it may have run',
  ]);
});

it("writes seldom where a write takes long, and not at all once the turn has ended", {
  timeout: 30_000,
}, async () => {
  const starts: number[] = [];
  const turn = createUnfinishedTurn(async () => {
    starts.push(Date.now());
    await new Promise((resolve) => setTimeout(resolve, 200));
  });
  const from = Date.now();
  for (let n = 1; n < 100; n += 1) {
    turn.note(work(n));
    await vi.advanceTimersByTimeAsync(100);
  }
  expect(starts.map((at) => at - from)).toEqual([500, 4_700, 8_900]);
  turn.note(work(2));
  const ended = turn.end();
  await vi.advanceTimersByTimeAsync(20_000);
  await ended;
  expect(starts).toHaveLength(3);
});

it("writes the steps into their file while the whole chat rests after a long write", {
  timeout: 30_000,
}, async () => {
  const home = mkdtempSync(path.join(tmpdir(), "omega-rest-"));
  const folder = path.join(home, "tool-output", "chat");
  try {
    let saves = 0;
    const turn = createUnfinishedTurn(
      async () => {
        saves += 1;
        await new Promise((resolve) => setTimeout(resolve, 3_000));
      },
      () => folder,
    );
    for (let n = 1; n <= 30; n += 1) {
      turn.note(work(n));
      await vi.advanceTimersByTimeAsync(600);
      const text = readdirSync(folder)
        .map((name) => readFileSync(path.join(folder, name), "utf8"))
        .join("");
      expect(text, `step ${n}`).toContain(`"${n - 1}.txt"`);
    }
    // It was due at 1, 2, 4, 8 and 16 steps. The rest is 20 times as long as the write.
    expect(saves).toBe(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(saves).toBe(2);
    await turn.end();
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

it("goes on after a write that failed", async () => {
  let tries = 0;
  const turn = createUnfinishedTurn(async () => {
    tries += 1;
    throw new Error("the store is busy");
  });
  turn.note(work(1));
  await vi.advanceTimersByTimeAsync(500);
  turn.note(work(2));
  await vi.advanceTimersByTimeAsync(500);
  expect(tries).toBe(2);
});

it("saves the question a moment after the first request, unless its steps or its answer were quicker", async () => {
  const saved: string[] = [];
  const turn = createUnfinishedTurn(async () => void saved.push("steps"));
  const ask = (text: string): void => turn.asked(async () => void saved.push(text));
  ask("one");
  ask("the next request of the same turn");
  expect(saved).toEqual([]);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(saved).toEqual(["one"]);
  await turn.end();
  ask("two");
  await turn.end();
  await vi.advanceTimersByTimeAsync(5_000);
  expect(saved).toEqual(["one"]);
  turn.note(work(1));
  await vi.advanceTimersByTimeAsync(450);
  ask("three");
  await vi.advanceTimersByTimeAsync(30_000);
  expect(saved).toEqual(["one", "steps"]);
});

describe("a step that can change something", () => {
  const home = (): string => mkdtempSync(path.join(tmpdir(), "omega-step-begins-"));
  const begun = (folder: string): string =>
    existsSync(folder)
      ? readdirSync(folder)
          .map((name) => readFileSync(path.join(folder, name), "utf8"))
          .join("")
      : "";

  it("stands on the disk, and the chat names it, before it runs", async () => {
    const root = home();
    try {
      const saved: Message[] = [];
      const turn = createUnfinishedTurn(
        async (row) => void saved.push(row),
        () => path.join(root, "chat"),
      );
      const running = work(1);
      await turn.begins(() => ({ ...running(), results: [] }));
      expect(saved).toHaveLength(1);
      expect(JSON.stringify(saved[0])).toContain("steps-");
      expect(begun(path.join(root, "chat"))).toContain('"0.txt"');
      // The next one of the turn is found by the same name: only its own file is written.
      await turn.begins(() => ({ ...work(2)(), results: [] }));
      expect(begun(path.join(root, "chat"))).toContain('"1.txt"');
      expect(saved.length).toBeLessThanOrEqual(2);
      await turn.end();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("waits for the question that is being saved, and is saved behind it", async () => {
    const saved: string[] = [];
    let isWritten = (): void => {};
    const turn = createUnfinishedTurn(async () => void saved.push("step"));
    turn.asked(
      () =>
        new Promise<void>((resolve) => {
          isWritten = () => {
            saved.push("question");
            resolve();
          };
        }),
    );
    await vi.advanceTimersByTimeAsync(300);
    const begins = turn.begins(work(1));
    await vi.advanceTimersByTimeAsync(10);
    isWritten();
    await begins;
    expect(saved).toEqual(["question", "step"]);
  });

  it("does not wait for ever for a store that hangs, nor fail with one that is busy", async () => {
    const hangs = createUnfinishedTurn(() => new Promise(() => {}));
    let hasBegun = false;
    void hangs.begins(work(1)).then(() => (hasBegun = true));
    await vi.advanceTimersByTimeAsync(900);
    expect(hasBegun).toBe(false);
    await vi.advanceTimersByTimeAsync(200);
    expect(hasBegun).toBe(true);
    const busy = createUnfinishedTurn(() => Promise.reject(new Error("the store is busy")));
    await expect(busy.begins(work(1))).resolves.toBeUndefined();
  });

  it("writes nothing for a turn that ended meanwhile", async () => {
    let saves = 0;
    let isWritten = (): void => {};
    const turn = createUnfinishedTurn(async () => void (saves += 1));
    turn.asked(() => new Promise<void>((resolve) => (isWritten = resolve)));
    await vi.advanceTimersByTimeAsync(300);
    const begins = turn.begins(work(1));
    void turn.end();
    isWritten();
    await begins;
    expect(saves).toBe(0);
  });
});
