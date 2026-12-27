/** What a command printed stands on the screen when the chat goes on beside it: the newest lines, and never a part of a key. */
import { expect, it } from "vitest";
import { KeptOutput } from "./kept-output.js";

const BODY = ["Ab3dEf6hIj9k", "Lm2nOp5qRs8t", "Uv1wXy4z"].join("");
const PART = /Ab3dEf|Xy4z/u;
const KEY = ["sk", "ant", "api03", BODY + BODY].join("-");
const mark = (which: string, kind = "RSA "): string => `-----${which} ${kind}PRIVATE KEY-----`;
const BLOCK = [mark("BEGIN"), ...Array<string>(49).fill(BODY + BODY), mark("END")].join("\n");

/** Everything that was on the screen while `parts` came, one behind the other. */
function shows(...parts: readonly string[]): string {
  const output = new KeptOutput();
  const seen = parts.map((part) => {
    output.add(part);
    return `${output.newest() ?? ""}\n${output.shown().join("\n")}`;
  });
  return seen.join("\n");
}
const inPieces = (text: string, size: number): readonly string[] =>
  Array.from({ length: Math.ceil(text.length / size) }, (_, at) =>
    text.slice(at * size, (at + 1) * size),
  );

it("shows the newest line, and the first address once its line is whole", () => {
  const output = new KeptOutput();
  expect(output.add("ready at http://loc")).toBe(true);
  expect(output.newest()).toBe("ready at http://loc");
  expect(output.add("alhost:3000\nwatching\n")).toBe(true);
  expect(output.add("again\n")).toBe(false);
  expect(output.newest()).toBe("ready at http://localhost:3000");
  expect(output.shown()).toEqual(["ready at http://localhost:3000", "watching", "again"]);
});

it("leaves no rest of a key when the older output goes", () => {
  const line = `${"x".repeat(39)}\n`;
  for (let after = 3_900; after <= 4_020; after += 3) {
    const text = `token ${KEY}\n${line.repeat(110).slice(-after)}up\n`;
    for (const said of [shows(text), shows(...inPieces(text, 700))]) {
      expect(said).toContain("up");
      expect(said).not.toMatch(PART);
    }
  }
});

it("shows nothing of a line that is longer than what is kept", () => {
  const long = `${KEY} ${"y".repeat(4_050)}`;
  const said = shows(long, `${"y".repeat(20)} ${KEY}`, " end\nready\n");
  expect(said).toContain("ready");
  expect(said).not.toMatch(/Ab3dEf|Xy4z|yyyy/u);
});

it("leaves no line of a private key, wherever the older output is cut", () => {
  const line = `${"z".repeat(299)}\n`;
  for (let after = 0; after <= 4_300; after += 60) {
    const text = `before\n${BLOCK}\n${line.repeat(15).slice(-after - 1)}up\n`;
    for (const said of [shows(text), shows(...inPieces(text, 333))]) {
      expect(said).toContain("up");
      expect(said).not.toMatch(PART);
    }
  }
});

it("shows nothing of a private key that is still being printed", () => {
  const said = shows("before\n", ...inPieces(`${BLOCK}\n`, 41), "after\n");
  expect(said).toContain("[redacted private key]");
  expect(said).toContain("after");
  expect(said).not.toMatch(PART);
  // In one line, as a file of settings has it, also when that line is too long or not whole yet.
  const inLine = `{"key":"${BLOCK.replaceAll("\n", "\\n")}"}`;
  for (const more of ["", "w".repeat(5_000)])
    expect(shows(...inPieces(`${more}${inLine}`, 333), "\nafter\n")).not.toMatch(PART);
  for (const kind of ["", "OPENSSH ", "ENCRYPTED "])
    expect(shows(`${mark("BEGIN", kind)}\n${BODY}\n`)).not.toMatch(PART);
});

it("goes on after a line that only names the beginning of a private key", () => {
  const line = `${"n".repeat(79)}\n`;
  expect(shows(`no ${mark("BEGIN")} found\n`, line.repeat(420), "still here\n")).toContain(
    "still here",
  );
});

it("finds a private key and an address also where very much comes at once", () => {
  const much = "y\n".repeat(12_000);
  const tail = `${"z\n".repeat(9_000)}up at http://localhost:4000\n${"z\n".repeat(9_000)}`;
  const text = `${much}${BLOCK}\n${"after\n".repeat(40)}${much}${BLOCK}\n${tail}`;
  for (const size of [17_000, 24_050, 24_990, 27_137]) {
    const output = new KeptOutput();
    const seen = inPieces(text, size).map((part) => {
      output.add(part);
      return output.shown().join("\n");
    });
    expect(seen.join("\n")).not.toMatch(PART);
    expect(output.newest()).toBe("up at http://localhost:4000");
    expect(output.shown().at(-1)).toBe("z");
  }
});

it("keeps up with a command that prints without a pause", () => {
  const output = new KeptOutput();
  const much = "y\n".repeat(32_000);
  const begun = performance.now();
  for (let chunk = 0; chunk < 1_000; chunk += 1) output.add(much);
  output.add("the end\n");
  expect(output.newest()).toBe("the end");
  expect(performance.now() - begun).toBeLessThan(5_000); // 64 MB
});
