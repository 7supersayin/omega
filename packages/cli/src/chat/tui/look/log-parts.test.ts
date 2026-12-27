/** Which file is a log, which of its lines say that something went wrong, and equal ones put together. */
import { describe, expect, it } from "vitest";
import { isLog, LogErrors, logWords } from "./log-parts.js";

describe("a log", () => {
  it.each([
    ["logs/app.log", "", true],
    ["app.log.1", "", true],
    ["nohup.out", "", true],
    ["/var/log/syslog", "", true],
    [
      "output.txt",
      "2026-12-27T14:02:11Z start\n2026-12-27T14:02:12Z go\n2026-12-27T14:02:13Z end\n",
      true,
    ],
    ["events.jsonl", '{"level":"info","m":1}\n{"level":"info","m":2}\n{"level":"error"}\n', true],
    [
      "README.md",
      "2026-12-27T14:02:11Z a\n2026-12-27T14:02:12Z b\n2026-12-27T14:02:13Z c\n",
      false,
    ],
    ["notes.txt", "Milk\nBread\nEggs\nButter\n", false],
    // A table that begins with a day is one that is read from its beginning.
    ["orders.csv", "2026-12-27 14:02:11,1\n2026-12-27 14:02:12,2\n2026-12-27 14:02:13,3\n", false],
    ["src/log.ts", "", false],
  ])("%s", (file, sample, is) => expect(isLog(file, sample)).toBe(is));
});

const errorsIn = (text: string): LogErrors => {
  const errors = new LogErrors();
  errors.lookThrough(Buffer.from(text), 0);
  return errors;
};

describe("what went wrong", () => {
  it.each([
    "2026-12-27T14:02:11Z ERROR card was refused",
    "[14:02:11] [error] 12#0: connect() failed",
    'level=error msg="no route"',
    '{"level":"error","msg":"no route"}',
    '{"level":50,"msg":"no route"}',
    "npm ERR! code ELIFECYCLE",
    "TypeError: x is not a function",
    "Error: no such file",
    "java.lang.IllegalStateException: closed",
    "Traceback (most recent call last):",
    "14:02:11 FATAL: the database is gone",
    "error: could not compile",
    "PANIC: out of memory",
  ])("%s", (line) => expect(errorsIn(`fine\n${line}\nfine\n`).count).toBe(1));

  it.each([
    "0 errors, 3 warnings",
    "errorCount=0",
    "GET /ERROR/page.html 200",
    '{"level":30,"error":null}',
    "14:50:50 INFO took 50ms",
    "onError was set",
    "no errors: all is fine",
    "ERROR_CODE=0",
    "criteria: 3",
  ])("not %s", (line) => expect(errorsIn(`${line}\n`).count).toBe(0));

  it("puts equal ones together, the newest first, with their number and the last time", () => {
    const errors = errorsIn(
      [
        "2026-12-27 14:00:01 ERROR order 17: card was refused",
        "2026-12-27 14:01:01 INFO fine",
        "2026-12-27 14:02:01 ERROR no route to db-1",
        "2026-12-27 14:03:01 ERROR order 18: card was refused",
        "",
      ].join("\n"),
    );
    expect(errors.count).toBe(3);
    expect(errors.all().map(({ text, times, last }) => [text, times, last])).toEqual([
      ["order 18: card was refused", 2, "14:03"],
      ["no route to db-1", 1, "14:02"],
    ]);
  });

  it("knows the newest one also when the file is looked through from its end", () => {
    const errors = new LogErrors();
    errors.lookThrough(Buffer.from("ERROR order 2 failed\n"), 100);
    errors.lookThrough(Buffer.from("ERROR order 1 failed\n"), 0);
    expect(errors.all()).toMatchObject([{ text: "order 2 failed", times: 2, at: 100 }]);
  });
});

it("takes long numbers for equal, and no time for a word of the same letters", () => {
  const number = (at: number): string => `${"abcdef".repeat(4)}${at}`;
  expect(errorsIn(`ERROR in ${number(1)}\nERROR in ${number(2)}\n`).all()).toHaveLength(1);
  expect(errorsIn("ERROR in deadbeefcafe\nERROR in feedfacecafe\n").all()).toHaveLength(2);
  const begin = performance.now();
  errorsIn(`ERROR ${"abcdef".repeat(65)}\n`.repeat(10_000));
  expect(performance.now() - begin).toBeLessThan(1_000);
});

it("takes no time for a line of nothing but blanks", () => {
  const begin = performance.now();
  logWords(" ".repeat(200_000));
  errorsIn(`${"\t".repeat(200_000)}\n`);
  expect(performance.now() - begin).toBeLessThan(500);
});

describe("the colours of a log", () => {
  it.each([
    ["2026-12-27T14:02:11.123Z ERROR shop refused", ["time", "plain", "error", "plain"]],
    ["14:02:11 WARN  slow", ["time", "plain", "warning", "plain"]],
    ["[27/Dec/2026:14:02:11 +0000] GET /", ["time", "plain"]],
    ["TypeError: x", ["error", "plain"]],
    ["plain words", ["plain"]],
    ["", []],
  ])("%s", (line, kinds) => {
    const words = logWords(line);
    expect(words.map(({ kind }) => kind)).toEqual(kinds);
    expect(words.map(({ text }) => text).join("")).toBe(line);
  });
});
