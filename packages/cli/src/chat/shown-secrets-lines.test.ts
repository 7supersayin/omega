import { expect, it } from "vitest";
import { withoutSecretsInText } from "./shown-secrets.js";

/** Lines without a sign that ends a value are passed over. The result is the one of each line by itself. */
it("masks a text of many lines like its lines", () => {
  const words = [
    "npm",
    "--token",
    "a;b",
    "https://a.test/?x=1&y=2",
    '"c|d"',
    "e>f",
    "$(id)",
    "g",
    "\\n",
    "<h>",
  ];
  let seed = 7;
  const next = (n: number): number => (seed = (seed * 48_271) % 2_147_483_647) % n;
  const line = (): string =>
    Array.from({ length: next(6) }, () => words[next(words.length)]).join(" ".repeat(1 + next(2)));
  for (let round = 0; round < 300; round += 1) {
    const lines = Array.from({ length: 1 + next(8) }, line);
    expect(withoutSecretsInText(lines.join("\n"))).toBe(
      lines.map((one) => withoutSecretsInText(one)).join("\n"),
    );
  }
});
