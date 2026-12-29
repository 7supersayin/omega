import { redactFindings } from "@omega/memory";
import { SECRET_AND_PII_DETECTORS } from "@omega/memory/guards";
import { describe, expect, it } from "vitest";
import { redactingKeepingLines, redactSecretSpans } from "./runtime-tool-result-screen.js";

/** A long command output is read in parts, so that a chat takes keys meanwhile. What is masked, and its name, is the same as in one go. */
const inOneGo = (text: string): string =>
  redactFindings(
    text,
    SECRET_AND_PII_DETECTORS.filter((one) => one.class === "secret").flatMap((one) => [
      ...one.scan(text),
    ]),
  );

/** Made up, and put together here so that no scanner takes them for real. */
const github = `gh${"p_"}${"Q7mZr2VxK9pLw4TnH8sBe3YcJ6uDf5RgN1kW"}`;
const base64 = (value: object): string => Buffer.from(JSON.stringify(value)).toString("base64url");
const jwt = `${base64({ alg: "HS256" })}.${base64({ sub: "x".repeat(300) })}.${"aB3dE6gH9jK2mN5pQ8rS1tU4vW7xY0z"}`;
const generated = "q7Zr2VxK9pLw4TnH8sBe3";
const block = ["-----BEGIN RSA ", "PRIVATE KEY-----"].join("");
const line = "2026-12-27T01:02:03Z GET /api/items 200 12ms user 17 a line of a log\n";
const lines = (chars: number): string => line.repeat(Math.ceil(chars / line.length));

describe("a long output", () => {
  it.each([
    [
      "keys all over it",
      () =>
        Array.from(
          { length: 60 },
          (_, n) => `${lines(57_000)}${n} token=${generated}${n} and ${github}\n`,
        ).join(""),
    ],
    [
      "a name and its value on two lines at every place",
      () =>
        Array.from(
          { length: 4_000 },
          (_, n) => `${"-".repeat(n % 700)}\npassword:\n  ${generated}${n}!\n`,
        ).join("") + lines(1_500_000),
    ],
    [
      "a key behind a written line break, and others far behind it",
      () => `text \\n${github} text\n${lines(1_800_000)}${github}\n${lines(1_200_000)}${github}\n`,
    ],
    [
      "a token over many lines",
      () => `${lines(1_300_000)}${jwt.match(/.{1,60}/gu)!.join("\n")}\n${lines(1_300_000)}`,
    ],
    [
      "nothing but letters behind a token",
      () => `${lines(900_000)}${jwt}\n${"y\n".repeat(700_000)}`,
    ],
    [
      "a private key without an end",
      () => `${lines(1_100_000)}${block}\n${"MIIEow\n".repeat(200_000)}`,
    ],
    [
      "one line of a megabyte",
      () => `${lines(1_500_000)}${"word ".repeat(200_000)}${github}\n${lines(500_000)}`,
    ],
    [
      "ends of lines as Windows writes them",
      () => lines(2_600_000).replaceAll("\n", "\r\n") + github,
    ],
  ])("hides the same as in one go: %s", (_what, make) => {
    const text = make();
    expect(text.length).toBeGreaterThan(2_000_000);
    const hidden = redactSecretSpans(text);
    expect(hidden === inOneGo(text)).toBe(true);
    expect(hidden).not.toContain(github);
  });

  it("has many places to pause, and keeps its lines", () => {
    const text = `${lines(3_000_000)}${github}\n${lines(3_000_000)}`;
    const steps = redactingKeepingLines(text);
    let pauses = 0;
    let step = steps.next();
    for (; step.done !== true; step = steps.next()) pauses += 1;
    expect(pauses).toBeGreaterThan(80);
    expect((step.value as string).split("\n")).toHaveLength(text.split("\n").length);
  });
});
