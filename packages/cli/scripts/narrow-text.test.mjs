import ts from "typescript";
import { describe, expect, it } from "vitest";
import { hasWideLetter, narrowText } from "./narrow-text.mjs";

/** What the module exports as `out`, before and after. */
async function run(code) {
  const load = async (text) =>
    (await import(`data:text/javascript,${encodeURIComponent(text)}`)).out;
  const narrow = narrowText(code, ts);
  return { narrow, before: await load(code), after: await load(narrow) };
}

describe("a bundled file in one byte for each letter", () => {
  it.each([
    ["a comment", "// first → then\n/* 😀 — */ export const out = 1; // ↑"],
    ["a string", "export const out = ['→', \"a\\→b\", 'é ü'];"],
    ["a template", "export const out = `a → ${`— ${1 + 1} 😀`} \\→ …`;"],
    ["String.raw", "export const out = [String.raw`\\d → ${'…'} 😀`, String.raw`\\n`];"],
    [
      "a name",
      "const naïveŁ = 1, o = { ключ: 2, '→': 3 }; export const out = [naïveŁ, o.ключ, o['→']];",
    ],
    ["white space", "\ufeffexport\u3000const out =\u2028 1; // a\u2028/* b\u2029 */"],
    [
      "a blank that does not break, and an accent",
      "const a = 1;\u00a0/* é © */ export const out = [a, /[é·]+/u.exec('aé·')[0]];",
    ],
    ["a comment beside a division", "const a = 8 /* → */ / 2 / 1; export const out = a; // …/"],
  ])("means the same: %s", async (_name, code) => {
    const { narrow, before, after } = await run(code);
    expect(hasWideLetter(narrow)).toBe(false);
    expect(after).toEqual(before);
  });

  it("finds the same with every regular expression", async () => {
    const code = `
      const all = [/[→—]/g, /\\→/, /[а-яё]+/iu, /[^\\u0000-…]/, /😀/, /[😀-😂]/gu, /(?<имя>к)/u, /\\p{L}→/v];
      const words = ["a → b — c", "Пароль ёж", "😀😁😂", "ключ", "é→", "…", "–", "plain"];
      export const out = all.map((one) => words.map((word) => [...word.matchAll(new RegExp(one, one.flags.includes("g") ? one.flags : one.flags + "g"))].map((found) => [found.index, found[0], { ...found.groups }])));`;
    const { narrow, before, after } = await run(code);
    expect(hasWideLetter(narrow)).toBe(false);
    expect(before.flat(2).length).toBeGreaterThan(8);
    expect(after).toEqual(before);
  });

  it("leaves a template alone whose tag can see how it is written", () => {
    const code = "export const out = tag`a → b`; // →";
    expect(narrowText(code, ts)).toBe("export const out = tag`a → b`; // \\u2192");
  });

  it("does not touch a text that is narrow already, and refuses one that it cannot read", () => {
    const code = "export const out = 'e' // (c)";
    expect(narrowText(code, ts)).toBe(code);
    expect(narrowText("export const out = 'é' // ©", ts)).toBe(
      "export const out = '\\u00e9' // \\u00a9",
    );
    expect(() => narrowText("const = '→'", ts)).toThrow("cannot read the bundled text");
  });
});
