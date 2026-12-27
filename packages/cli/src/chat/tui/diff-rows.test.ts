import { describe, expect, it } from "vitest";
import { changedFiles, diffRows, isWholeFile } from "./diff-rows.js";

const NEW = [
  "diff --git a/a.css b/a.css",
  "new file mode 100644",
  "--- /dev/null",
  "+++ b/a.css",
  "@@ -0,0 +1,2 @@",
  "+a {",
  "+}",
];
const GONE = [
  "diff --git a/b.js b/b.js",
  "deleted file mode 100644",
  "--- a/b.js",
  "+++ /dev/null",
  "@@ -1,1 +0,0 @@",
  "-let b;",
];
const CHANGED = [
  "diff --git a/c.js b/c.js",
  "--- a/c.js",
  "+++ b/c.js",
  "@@ -1,2 +1,2 @@",
  " let a;",
  "-let b;",
  "+let c;",
];

describe("the rows of a comparison", () => {
  it("say which lines belong to a file that comes or goes as a whole, also the rest of a long one", () => {
    const long = `+${"word ".repeat(12)}`;
    const files = changedFiles([...NEW, long, ...GONE, ...CHANGED].join("\n"));
    expect(files.map(({ state }) => isWholeFile(state))).toEqual([true, true, false]);
    const rows = diffRows(files, 40).filter(({ kind }) => kind === "add" || kind === "del");
    const whole = rows.filter(({ isWholeFile: is }) => is === true).map(({ text }) => text);
    expect(whole.slice(0, 2)).toEqual(["+a {", "+}"]);
    expect(whole).toContain("-let b;");
    expect(rows.some(({ goesOn, isWholeFile: is }) => goesOn === true && is === true)).toBe(true);
    expect(rows.filter(({ isWholeFile: is }) => is !== true).map(({ text }) => text)).toEqual([
      "-let b;",
      "+let c;",
    ]);
  });
});
