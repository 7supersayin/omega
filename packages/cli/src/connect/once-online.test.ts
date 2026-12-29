import { expect, it } from "vitest";
import { onceOnline, reachedNobody } from "./once-online.js";

const offline = () =>
  Object.assign(new TypeError("fetch failed"), {
    cause: Object.assign(new Error("getaddrinfo ENOTFOUND example.invalid"), { code: "ENOTFOUND" }),
  });

function clock() {
  let at = 0;
  const pauses: number[] = [];
  const waits: (number | undefined)[] = [];
  return {
    pauses,
    waits,
    options: {
      now: () => at,
      sleep: async (ms: number) => {
        pauses.push(ms);
        at += ms;
      },
      waits: (next: number | undefined) => void waits.push(next),
    },
  };
}

it("asks again by itself until somebody is reached, and says when", async () => {
  const { pauses, waits, options } = clock();
  let asked = 0;
  const answer = await onceOnline(async () => {
    asked += 1;
    if (asked < 4) throw offline();
    return "signed in";
  }, options);
  expect([answer, asked]).toEqual(["signed in", 4]);
  expect(pauses).toEqual([2_000, 4_000, 8_000]);
  expect(waits).toEqual([2_000, 6_000, 14_000, undefined]);
});

it("does not send a request again that may have arrived", async () => {
  const { pauses, waits, options } = clock();
  const lost = Object.assign(new TypeError("fetch failed"), {
    cause: Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" }),
  });
  for (const error of [lost, new Error("401")]) {
    await expect(onceOnline(async () => Promise.reject(error), options)).rejects.toBe(error);
  }
  expect([pauses, waits]).toEqual([[], []]);
  expect(reachedNobody(lost)).toBe(false);
});

it("ends with the last error after five minutes, and at once when the person stops it", async () => {
  const { pauses, waits, options } = clock();
  await expect(onceOnline(async () => Promise.reject(offline()), options)).rejects.toThrow(
    "fetch failed",
  );
  expect(pauses.reduce((sum, ms) => sum + ms, 0)).toBeLessThanOrEqual(300_000);
  expect(waits.at(-1)).toBeUndefined();

  const stop = new AbortController();
  let asked = 0;
  const waiting = onceOnline(
    async () => {
      asked += 1;
      throw offline();
    },
    { waits: () => stop.abort(), signal: stop.signal, sleep: () => new Promise(() => undefined) },
  );
  await expect(waiting).rejects.toThrow("fetch failed");
  expect(asked).toBe(1);
});
