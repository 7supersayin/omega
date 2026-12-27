import { spawnSync } from "node:child_process";
import { expect, it } from "vitest";
import { commandTooLongToStart, tooLongToStartOn } from "./command-length.js";

const small = (): number => 4_096;
const line = (length: number): readonly string[] => ["bash", "-lc", "x".repeat(length)];

it("Linux starts a program when no argument fills 32 memory pages", () => {
  expect(tooLongToStartOn("linux", line(131_071), small)).toBeUndefined();
  expect(tooLongToStartOn("linux", line(131_072), small)).toContain(
    "one argument of it has 131,072 bytes, and this system takes fewer than 131,072 for one argument.",
  );
  // all arguments together may be longer
  const many = ["echo", ...Array<string>(8).fill("x".repeat(100_000))];
  expect(tooLongToStartOn("linux", many, small)).toBeUndefined();
  // bytes count, not characters
  expect(tooLongToStartOn("linux", ["bash", "-lc", "é".repeat(65_536)], small)).toContain(
    "131,072 bytes",
  );
});

it("reads any number of arguments", () => {
  const args = ["cat", ...Array<string>(200_000).fill("a")];
  for (const platform of ["linux", "darwin", "win32"] as const)
    expect(() => tooLongToStartOn(platform, args, small)).not.toThrow();
  expect(tooLongToStartOn("linux", args, small)).toBeUndefined();
});

it("a Linux system with larger memory pages takes more", () => {
  expect(tooLongToStartOn("linux", line(2_000_000), () => 65_536)).toBeUndefined();
  expect(tooLongToStartOn("linux", line(2_097_152), () => 65_536)).toContain(
    "fewer than 2,097,152",
  );
});

it("macOS counts the bytes of all arguments, Windows the characters of the whole line", () => {
  expect(tooLongToStartOn("darwin", line(1_000_000))).toBeUndefined();
  expect(tooLongToStartOn("darwin", line(1_048_567))).toContain(
    "fewer than 1,048,576 for all arguments and the environment",
  );
  expect(tooLongToStartOn("win32", line(32_757))).toBeUndefined();
  expect(tooLongToStartOn("win32", line(32_758))).toContain(
    "32,767 characters, and this system takes fewer than 32,767.",
  );
});

it("nothing is said to be too long where the limit is not known", () => {
  expect(tooLongToStartOn("freebsd", line(3_000_000))).toBeUndefined();
});

it("it says that nothing ran and what to do, and does not repeat the text", () => {
  const said = tooLongToStartOn(
    "linux",
    ["bash", "-lc", `echo secret-word ${"x".repeat(200_000)}`],
    small,
  );
  expect(said).toContain("nothing of it ran");
  expect(said).toContain("Write the long text to a file first");
  expect(said).not.toContain("secret-word");
});

it.runIf(process.platform === "linux")("this system agrees", () => {
  for (const length of [131_071, 131_072, 524_287, 524_288, 2_097_151, 2_097_152]) {
    const error = spawnSync("true", ["x".repeat(length)]).error as
      | NodeJS.ErrnoException
      | undefined;
    const said = commandTooLongToStart(["true", "x".repeat(length)]);
    if (said !== undefined) expect(error?.code, `${length}`).toBe("E2BIG");
    if (error === undefined) expect(said, `${length}`).toBeUndefined();
    // a memory page of 4 KiB, as on every x64 system
    if (process.arch === "x64") expect(said !== undefined, `${length}`).toBe(length >= 131_072);
  }
});
