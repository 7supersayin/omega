import { expect, it } from "vitest";
import { createSharedLook } from "./shared-look.js";

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

it("is one look for many who ask, and it begins after the last of them asked", async () => {
  const began: number[] = [];
  const ends: (() => void)[] = [];
  const ask = createSharedLook(async () => {
    const mine = began.push(performance.now());
    await new Promise<void>((resolve) => ends.push(resolve));
    return mine;
  }, 40);
  const first = ask();
  await pause(5);
  const askedAt = performance.now();
  const later = [ask(), ask(), ask()]; // the first look runs already: it is too old for these
  ends[0]!();
  expect(await first).toBe(1);
  await expect.poll(() => began.length).toBe(2);
  expect(began[1]).toBeGreaterThanOrEqual(askedAt);
  expect(began[1]! - began[0]!).toBeGreaterThanOrEqual(39);
  ends[1]!();
  expect(await Promise.all(later)).toEqual([2, 2, 2]);
});

it("goes on after a look that failed, and says so only to those who asked for it", async () => {
  let looks = 0;
  const ask = createSharedLook(async () => {
    looks += 1;
    if (looks === 1) throw new Error("no table");
    return looks;
  }, 5);
  await expect(ask()).rejects.toThrow("no table");
  expect(await ask()).toBe(2);
});

it("looks at once when nobody asked for a while", async () => {
  const ask = createSharedLook(async () => performance.now(), 30);
  await ask();
  await pause(40);
  const from = performance.now();
  expect((await ask()) - from).toBeLessThan(15);
});
