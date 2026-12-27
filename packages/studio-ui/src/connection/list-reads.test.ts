import { afterEach, expect, it, vi } from "vitest";
import { readInTurn } from "./list-reads.js";

const settle = () => new Promise((done) => setTimeout(done, 0));
afterEach(() => void vi.useRealTimers());
const stays = new AbortController().signal;

/** Reads that end when the test says so, or when they are broken off. */
function reads() {
  const begun: string[] = [];
  const brokenOff: string[] = [];
  const ends = new Map<string, (error?: Error) => void>();
  const read = (id: string) => (signal: AbortSignal) => {
    begun.push(id);
    return new Promise<string>((done, fail) => {
      ends.set(id, (error) => (error === undefined ? done(id) : fail(error)));
      signal.addEventListener("abort", () => {
        brokenOff.push(id);
        fail(new DOMException("The read was broken off.", "AbortError"));
      });
    });
  };
  return { begun, brokenOff, read, end: (id: string, error?: Error) => ends.get(id)!(error) };
}

it("has two reads under way for all lists together, in the order they were asked for", async () => {
  const { begun, read, end } = reads();
  const connection = {};
  const all = ["a", "b", "c", "d"].map((id) => readInTurn(connection, stays, read(id)));
  const other = readInTurn({}, stays, read("another server"));
  await settle();
  expect(begun).toEqual(["a", "b", "another server"]);
  end("b");
  await settle();
  expect(begun.at(-1)).toBe("c");
  end("a", new Error("gone"));
  await expect(all[0]).rejects.toThrow("gone");
  await settle();
  expect(begun.at(-1)).toBe("d");
  for (const id of ["c", "d", "another server"]) end(id);
  expect(await Promise.all([...all.slice(1), other])).toEqual(["b", "c", "d", "another server"]);
  void readInTurn(connection, stays, read("later"));
  await settle();
  expect(begun.at(-1)).toBe("later");
});

it("breaks off what is under way once the list is left, drops the rest, and goes on for other lists", async () => {
  const { begun, brokenOff, read, end } = reads();
  const connection = {};
  const list = new AbortController();
  const all = ["a", "b", "c", "d", "e", "f"].map((id) =>
    readInTurn(connection, list.signal, read(id)),
  );
  const opened = readInTurn(connection, stays, read("another list"));
  await settle();
  list.abort();
  expect(await Promise.all(all)).toEqual(Array.from({ length: 6 }, () => undefined));
  expect(brokenOff).toEqual(["a", "b"]);
  expect(await readInTurn(connection, list.signal, read("too late"))).toBeUndefined();
  await settle();
  expect(begun).toEqual(["a", "b", "another list"]);
  end("another list");
  expect(await opened).toBe("another list");
});

it("breaks off a read that hangs, so that the others get their turn", async () => {
  vi.useFakeTimers();
  const { begun, brokenOff, read, end } = reads();
  const connection = {};
  const all = ["a", "b", "c"].map((id) => readInTurn(connection, stays, read(id)));
  const hangs = Promise.allSettled(all.slice(0, 2));
  await vi.advanceTimersByTimeAsync(29_000);
  expect(begun).toEqual(["a", "b"]);
  await vi.advanceTimersByTimeAsync(1_100);
  expect(brokenOff).toEqual(["a", "b"]);
  expect((await hangs).map(({ status }) => status)).toEqual(["rejected", "rejected"]);
  expect(begun.at(-1)).toBe("c");
  end("c");
  expect(await all[2]).toBe("c");
});
