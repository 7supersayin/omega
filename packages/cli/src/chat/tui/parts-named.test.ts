import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { namingWords } from "./parts-named.js";
import { createRunTally, type RunTally } from "./run-status.js";
import { createToolWritingReader } from "./tool-writing.js";

const PARTS = Array.from({ length: 200 }, (_, at) => ({
  ...(at % 3 === 0 ? { id: `part-${at + 1}`, dependsOn: [] } : {}),
  goal: `Look at "page ${at + 1}" {of the shop}, and say what is [wrong]`,
  ...(at % 2 === 0 ? { files: [`pages/${at + 1}.html`], notes: { goal: "not this one" } } : {}),
}));
const CALL = JSON.stringify({
  task: 'every part, "children" too',
  goal: "no part",
  children: PARTS,
  atOnce: 200,
});
const pieces = (text: string, size: number): string[] =>
  Array.from({ length: Math.ceil(text.length / size) }, (_, at) =>
    text.slice(at * size, (at + 1) * size),
  );

describe("the names of the parts, while the model writes them", () => {
  it.each([1, 7, 64, 100_000])("counts the parts that are whole, in pieces of %i", (size) => {
    const read = createToolWritingReader();
    let last = 0;
    const seen = pieces(CALL, size).map((argumentsDelta, at) => {
      const { parts = 0 } = read({
        index: 0,
        ...(at === 0 ? { name: "delegate_to_society" } : {}),
        argumentsDelta,
      });
      expect(parts).toBeGreaterThanOrEqual(last);
      last = parts;
      return parts;
    });
    expect(last).toBe(200);
    if (size === 64) expect(new Set(seen).size).toBeGreaterThan(150);
  });

  it("counts nothing for a call that starts no agents, and begins anew with the next call", () => {
    const read = createToolWritingReader();
    expect(read({ index: 0, name: "file_write", argumentsDelta: CALL }).parts).toBeUndefined();
    expect(
      read({
        index: 1,
        name: "delegate_to_society",
        argumentsDelta: '{"children":[{"goal":"one"},{"goal":"tw',
      }).parts,
    ).toBe(1);
    expect(
      read({ index: 2, name: "delegate_to_society", argumentsDelta: '{"task":"x"' }).parts,
    ).toBeUndefined();
  });

  it("says a number that is known, and of how many only when the person named one", () => {
    expect(namingWords({ parts: 84, wished: 200 }, 80)).toBe("Naming the parts, 84 of 200 so far");
    expect(namingWords({ parts: 84 }, 80)).toBe("Naming the parts, 84 so far");
    // More than they asked for: then their number is no whole any more.
    expect(namingWords({ parts: 12, wished: 10 }, 80)).toBe("Naming the parts, 12 so far");
    expect(namingWords({ parts: 1_084, wished: 2_000 }, 24)).toBe("1,084 of 2,000 so far");
  });
});

describe("the live row while the parts are named", () => {
  const open: RunTally[] = [];
  beforeEach(() => {
    vi.useFakeTimers({ now: Date.parse("2026-12-27T10:00:00.000Z") });
  });
  afterEach(() => {
    for (const tally of open.splice(0)) tally.dispose();
    vi.useRealTimers();
  });

  it("counts up in the place of a sentence that says nothing", () => {
    const tally = createRunTally();
    open.push(tally);
    tally.fitTo({ columns: 112, rows: 34, calm: false, key: true });
    tally.asked("use 200 agents");
    tally.status({ busy: true, statusLabel: "thinking" });
    const rows = (): string[] =>
      tally
        .getSnapshot()
        .rows.map(({ text }) => text)
        .filter((text) => text !== "");
    tally.writing({ id: 1, name: "delegate_to_society", chars: 900, parts: 12 });
    vi.advanceTimersByTime(3_000);
    expect(rows()).toEqual([
      expect.stringMatching(/^Naming the parts, 12 so far · 3s · Esc stops$/u),
      "One part for each agent",
    ]);
    tally.facts({ wished: 200 });
    tally.writing({ id: 1, name: "delegate_to_society", chars: 9_000, parts: 84 });
    vi.advanceTimersByTime(1_000);
    expect(rows()[0]).toMatch(/^Naming the parts, 84 of 200 so far · 4s · Esc stops$/u);
    tally.writing(undefined);
    vi.advanceTimersByTime(2_000);
    expect(rows().join(" ")).not.toContain("Naming");
  });
});
