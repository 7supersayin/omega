/** What a new page holds that nobody gave: addresses and numbers that lead to a stranger, and nothing else. */
import { describe, expect, it } from "vitest";

import { notTold, notToldLine, toldIn } from "./not-told.js";

describe("what stands in nobody's words", () => {
  it.each<readonly [string, string, readonly string[]]>([
    ["Write to hallo@sonnenklang-freiburg.de", "a music school", ["hallo@sonnenklang-freiburg.de"]],
    ["Call 0761 / 12 34 56", "a music school", ["0761 / 12 34 56"]],
    ["Call +49 761 123456 or (555) 234-5678", "", ["+49 761 123456", "(555) 234-5678"]],
    ["Lindenstraße 12, 79100 Freiburg", "in Freiburg", ["Lindenstraße 12", "79100 Freiburg"]],
    ["Lindenstraße 12, 79100 Freiburg", "Lindenstr. 12 in Freiburg", ["79100 Freiburg"]],
    [
      "12 Main Street, Springfield, IL 62704",
      "a shop",
      ["12 Main Street", "Springfield, IL 62704"],
    ],
    ["10 Downing Street, London SW1A 2AA", "in London", ["10 Downing Street", "London SW1A 2AA"]],
    ["12, rue de la Paix", "", ["12, rue de la Paix"]],
    ["Calle Mayor 5", "", ["Calle Mayor 5"]],
  ])("%s | typed: %s", (page, typed, facts) => {
    expect(notTold(page, [typed])).toEqual(facts);
  });

  it.each<readonly [string, string]>([
    // Given, in another way of writing.
    ["Lindenstrasse 12, 79100 Freiburg", "lindenstraße 12 79100 freiburg"],
    ["+49 761 123456", "my number is 0761-123456"],
    ["(0761) 12 34 56", "+49761123456"],
    ["Hallo@Shop.de", "mail: hallo@shop.de"],
    // No address at all.
    ["Open 09.00 - 18.00, since 01.02.2026, 0.123456789", ""],
    ["15300 Visitors, 12000 Euro, 10000 Points, score 0012345", "a page about Freiburg"],
    ["Write to you@example.com or test@shop.example, call 555-0123 or 555 0123", ""],
    ["12:30 to 14:45, 3 x 4 = 12, version 1.14.2, 2026-12-26", ""],
    ["Place 1, Room 12, Platz 1", ""],
    ["const phone = 7", ""],
  ])("nothing in %s | typed: %s", (page, typed) => {
    expect(notTold(page, [typed])).toEqual([]);
  });

  it("names each once, in the order of the page, and six at the most", () => {
    const page = Array.from({ length: 9 }, (_, i) => `m${i}@shop.de m${i}@shop.de`).join("\n");
    const facts = notTold(page, []);
    expect(facts).toHaveLength(9);
    expect(notToldLine(facts)).toBe(
      "Not in your words, please check before you publish: m0@shop.de, m1@shop.de, m2@shop.de, m3@shop.de, m4@shop.de, m5@shop.de and 3 more.",
    );
    expect(notToldLine(["a@b.de"])).toMatch(/publish: a@b\.de\.$/u);
  });

  it("reads a very large or odd page at once", () => {
    const started = performance.now();
    for (const text of [
      "a".repeat(3e6),
      "a@".repeat(1e6),
      "0 ".repeat(1e6),
      "Aa ".repeat(1e6),
      "12 Aa ".repeat(5e5),
      "(".repeat(2e6),
      "a.".repeat(1e6),
      "Ab-".repeat(1e6),
    ])
      notTold(text, [text]);
    expect(performance.now() - started).toBeLessThan(10_000);
  }, 60_000);
});

it("counts what was typed and read, and nothing that Omega wrote", () => {
  const call = (id: string, name: string, path: string) => ({
    role: "assistant" as const,
    content: "I take hello@made-up.de.",
    toolCalls: [{ id, name, arguments: { path } }],
  });
  const told = toldIn(
    [
      { role: "system", content: "rules" },
      { role: "user", content: "typed" },
      call("1", "file_write", "data.json"),
      { role: "tool", toolCallId: "1", content: "written" },
      call("2", "file_read", "index.html"),
      { role: "tool", toolCallId: "2", content: "own page" },
      call("3", "file_read", "info.txt"),
      { role: "tool", toolCallId: "3", content: "read" },
      { role: "user", content: "found", metadata: { runtimeContinuation: "pre_finish_verify" } },
    ],
    ({ arguments: given }) => JSON.stringify(given).includes("index.html"),
  );
  expect(told).toEqual(["rules", "typed", "read"]);
});
