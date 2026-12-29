import { spawnSync } from "node:child_process";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { ChatApp } from "./App.js";
import { apart, keepMemorySmall } from "./less-memory.js";
import { type OutputFacts, wholeOutput } from "./whole-output.js";

describe("the memory of a chat", () => {
  const flagsOf = (options: Parameters<typeof keepMemorySmall>[1]): readonly string[] => {
    const flags: string[] = [];
    keepMemorySmall((flag) => flags.push(flag), options);
    return flags;
  };
  const both = ["--heap-growing-percent=25", "--maglev-filter=-ChatApp"];

  it("is kept small on each Node that Omega runs on", () => {
    for (const version of ["22.18.0", "24.24.0", "26.4.0"])
      expect(flagsOf({ version, flags: [] })).toEqual(both);
  });

  it("is left alone on a Node that nobody has tried, and where somebody chose for themselves", () => {
    expect(flagsOf({ version: "27.0.0", flags: [] })).toEqual([]);
    expect(flagsOf({ version: "26.4.0", flags: ["--heap-growing-percent=200"] })).toEqual([
      both[1],
    ]);
    expect(
      flagsOf({
        version: "26.4.0",
        flags: ["--no-maglev --heap_growing_percent=9 --maglev-filter=*"],
      }),
    ).toEqual([]);
  });

  it("can be asked for on this Node, which prints nothing", () => {
    const said = spawnSync(
      process.execPath,
      ["-e", both.map((flag) => `require('node:v8').setFlagsFromString('${flag}')`).join(";")],
      { encoding: "utf8" },
    );
    expect([said.status, said.stdout, said.stderr]).toEqual([0, "", ""]);
  });

  it("names the function that is the screen", () => {
    expect(ChatApp.name).toBe("ChatApp");
  });
});

describe("a line of a long output", () => {
  it("is the same text when it stands apart", () => {
    for (const text of ["", "a line", "ü 日本 🎉", "half \ud83d", "\udc00 half"])
      expect(apart(text)).toBe(text);
  });

  it("does not hold the output it came from", async () => {
    setFlagsFromString("--expose-gc");
    const collect = runInNewContext("gc") as () => void;
    const kept: OutputFacts[] = [];
    const heap = (): number => {
      collect();
      return process.memoryUsage().heapUsed;
    };
    const before = heap();
    for (let index = 0; index < 60; index += 1) {
      const stdout = `${index} a line of the build that took its time\n`.repeat(2_500);
      const whole = await wholeOutput(
        { stdout, stderr: "" },
        {
          mask: (text) => text,
          cardChars: 16_384,
          failed: false,
          room: () => 0,
          open: () => undefined,
        },
      );
      kept.push(whole!.facts);
    }
    expect(kept).toHaveLength(60);
    expect(kept[0]!.end).toHaveLength(3);
    // The outputs together are 6 MB.
    expect(heap() - before).toBeLessThan(1_500_000);
    expect(kept.at(-1)!.end[2]).toBe("59 a line of the build that took its time");
  });
});
