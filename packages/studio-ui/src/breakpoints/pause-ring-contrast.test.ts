// The empty pause ring on the map's cards is a control, so its edge is 3:1 or more against the map and the card (WCAG 1.4.11), in light
// and in dark. Read from the stylesheets as written; what a browser draws is e2e/p14-density.spec.ts's.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (file: string) =>
  readFileSync(new URL(`../${file}`, import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

interface Rule {
  readonly media: string;
  readonly selector: string;
  readonly body: string;
}
/** The style rules in source order, one per selector, each with the @media it sits in ("" at the top level). */
function rulesOf(css: string, media = ""): Rule[] {
  const found: Rule[] = [];
  for (let at = 0; ; ) {
    const open = css.indexOf("{", at);
    if (open < 0) return found;
    let end = open + 1;
    for (let depth = 1; depth > 0 && end < css.length; end += 1)
      depth += css[end] === "{" ? 1 : css[end] === "}" ? -1 : 0;
    const head = css.slice(at, open).replace(/\s+/g, " ").trim(),
      body = css.slice(open + 1, end - 1);
    if (head.startsWith("@media")) found.push(...rulesOf(body, head));
    else if (!head.startsWith("@"))
      for (const selector of head.split(/,(?![^(]*\))/))
        found.push({ media, selector: selector.trim(), body });
    at = end;
  }
}
const declared = (rules: readonly Rule[], media: string, selector: string, property: string) =>
  rules
    .filter(
      (rule) =>
        rule.media.includes(media) &&
        (media !== "" || rule.media === "") &&
        rule.selector === selector,
    )
    .flatMap((rule) => [...rule.body.matchAll(/([\w-]+)\s*:\s*([^;]+)/g)])
    .filter(([, name]) => name === property)
    .at(-1)?.[2]
    ?.trim();

const studio = rulesOf(read("theme/studio.css"));

describe("the rest pause ring", () => {
  const luminance = (hex: string) => {
    const [r, g, b] = [1, 3, 5]
      .map((at) => Number.parseInt(hex.slice(at, at + 2), 16) / 255)
      .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  };
  const contrast = (a: string, b: string) => {
    const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (light! + 0.05) / (dark! + 0.05);
  };
  it.each([
    ["light", ":root"],
    ["dark", ':root[data-theme="dark"]'],
  ] as const)("is 3:1 or more against the map and the card in %s", (_theme, root) => {
    const colour = (name: string): string => {
      const value = declared(studio, "", root, name) ?? declared(studio, "", ":root", name);
      const inner = /^var\((--[\w-]+)\)$/.exec(value ?? "")?.[1];
      return inner === undefined ? value! : colour(inner);
    };
    const edge = /border:[^;]*var\((--[\w-]+)\)/.exec(
      rulesOf(read("breakpoints/breakpoints.css")).find(
        (rule) => rule.selector === ".bp-dot::before",
      )!.body,
    )![1]!;
    for (const ground of ["--bg", "--surface"]) {
      expect(colour(edge), edge).toMatch(/^#[0-9a-f]{6}$/i);
      expect(contrast(colour(edge), colour(ground)), `${edge} on ${ground}`).toBeGreaterThanOrEqual(
        3,
      );
    }
  });
});
