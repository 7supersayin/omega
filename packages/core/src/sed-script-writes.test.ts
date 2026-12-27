import { describe, expect, it } from "vitest";
import { sedScriptOf, sedScriptWrites } from "./sed-script-writes.js";
import { shellCommandWriteTargets } from "./shell-file-writes.js";

describe("a script of sed", () => {
  it.each([
    "w out.txt",
    "W out.txt",
    "1,2w out.txt",
    "$w out.txt",
    "/a/w out.txt",
    "/a/!w out.txt",
    "\\,a,w out.txt",
    "/a/I,+1w out.txt",
    "{w out.txt\n}",
    "/a/{p;w out.txt\n}",
    "s/a/b/w out.txt",
    "s/a/b/wout.txt",
    "s/a/b/gpw  out.txt",
    "s/a/b/2w out.txt",
    "s|a|b|w out.txt",
    "s#a#b#Iw out.txt",
    "s/a\\/b/c/w out.txt",
    "s/[/]/c/w out.txt",
    "s/[^]/]/c/w out.txt",
    "1!s/a/b/w out.txt",
    "1~2s/a/b/w out.txt",
    "p;s/a/b/w out.txt",
    "s/x/y/;s/a/b/w out.txt",
    "a text\ns/a/b/w out.txt",
    ":x\ns/a/b/w out.txt\nt x",
    "y/a/b/;w out.txt",
  ])("names the file that it writes: %j", (script) => {
    expect(sedScriptWrites(script)).toContain("out.txt");
  });

  it.each([
    "",
    "p",
    "1,20p",
    "$d",
    "s/a/b/g",
    "s/new file/w out/",
    "s/a/w b/",
    "s/w /x/",
    "s/a/b/;s/w x/y/",
    "s|a|b w c|",
    "s,/w ,/x ,",
    "s/x/\\/w y/",
    "/now w /p",
    "/w x/d",
    "/W x/p",
    "a w x",
    "1i W x",
    "c\\\nw x",
    "5q;p",
    "# w out.txt",
    "r w.txt",
    "bw;:w",
    "y/w/W/",
    "s/^[ \\t]*//;s/[ \\t]*$//;/^$/d;s/w  */w /g",
    "$!N;s/\\n/ w /;P;D",
  ])("writes none: %j", (script) => {
    expect(sedScriptWrites(script)).toEqual([]);
  });

  it.each([
    "$(grep -n 'a w b' x.ts | cut -d: -f1),+14p",
    "$(git show a:b | grep -n '^w c' | head -1 | cut -d: -f1),$ p",
    "$FROM,$TO p;/now w/d",
    "${from},${to}{/w x/p}",
    "/'gateway', 'w x'/,$p",
    "s/`now w x`/$(cat w y)/",
  ])("may hold what the shell puts there: %j", (script) => {
    expect(sedScriptWrites(script)).toEqual([]);
  });

  it("stands behind -e, or is the first word that is no option", () => {
    expect(sedScriptOf(["-n", "p", "a.txt"])).toBe("p");
    expect(
      sedScriptOf(["-e", "p", "-ne", "d", "--expression=x", "--expression", "=", "a.txt"]),
    ).toBe("p\nd\nx\n=");
    expect(sedScriptOf(["-l", "5", "--line-length", "5", "--follow-symlinks", "-Ei", "p"])).toBe(
      "p",
    );
    expect(sedScriptOf(["-f", "x.sed", "a.txt"])).toBe("");
    expect(sedScriptOf(["-ep", "a.txt"])).toBe("p");
    expect(sedScriptOf(["--", "p", "-e", "d"])).toBe("p");
  });
});

describe("a line with sed", () => {
  it("is read as the shell reads it", () => {
    const script = ["s/a/b/w", "out.txt"];
    for (const line of [
      `sed '${script.join(" ")}' a.txt`,
      `sed "${script.join(" ")}" a.txt`,
      `sed ${script.join("\\ ")} a.txt`,
      `ls | sed -n '${script.join(" ")}'`,
    ])
      expect(shellCommandWriteTargets(line), line).toEqual(["out.txt"]);
    expect(
      shellCommandWriteTargets("sed", { args: [script.join(" "), "a.txt"], shellEvaluated: false }),
    ).toEqual(["out.txt"]);
  });

  it.each([
    "sed 's/a/b/' a.txt",
    "sed 's/a;b/w c/' a.txt",
    "sed -n '/now w /p' a.txt | sort",
    "sed 's/a/b/w /dev/stdout' a.txt",
    "sed 's/x/y/;s/w x/y/' a.txt",
    `sed -n "$(grep -n 'function w a' x.ts | cut -d: -f1),+14p" x.ts`,
    `git show a:b | sed -n "$(git show "$N:$F" | grep -n 'w x' | cut -d: -f1),+28p"`,
    "echo used w out.txt",
    "grep 'sed w out.txt' a.txt",
  ])("writes none: %s", (line) => {
    expect(shellCommandWriteTargets(line)).toEqual([]);
  });

  it("names the same file as before where it changes one in place", () => {
    expect(shellCommandWriteTargets("sed -i.bak -e 's/a; w b/c/' a.txt")).not.toContain(
      "s/a; w b/c/",
    );
  });

  it("does not take long", () => {
    for (const line of [
      `sed '${"s/a/b/;".repeat(4_000)}' a`,
      `sed '${"[".repeat(20_000)}w x' a`,
      `sed '${"/w".repeat(10_000)}' a`,
      `${"sed 'w ".repeat(4_000)}`,
      `sed "${"$(".repeat(10_000)}w x" a`,
    ]) {
      const began = performance.now();
      shellCommandWriteTargets(line);
      expect(performance.now() - began).toBeLessThan(2_000);
    }
  });
});
