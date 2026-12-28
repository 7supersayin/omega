import { execFileSync } from "node:child_process";
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { regExpTest } from "../own-fields.js";
import { lineInWords } from "./line-in-words.js";
import { openFolder } from "./looking-commands.js";

let base: string;
let root: string;
beforeEach(() => {
  base = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-line-words-")));
  root = path.join(base, "shop");
  mkdirSync(path.join(root, "old"), { recursive: true });
  mkdirSync(path.join(root, "letters"));
  for (const file of [
    "candle.png",
    "honey jar.png",
    "meadow.png",
    "prices.csv",
    "note.txt",
    "list.txt",
    "old/note.txt",
    ".env",
  ])
    writeFileSync(path.join(root, file), "a,1\n");
  writeFileSync(path.join(base, "outside.txt"), "x");
  symlinkSync(base, path.join(root, "up"));
  symlinkSync(path.join(root, "list.txt"), path.join(root, "link.txt"));
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

const said = (line: string, cwd = ".") =>
  lineInWords(openFolder(root, { PATH: "/bin" })!, line, cwd);

describe.skipIf(process.platform === "win32")("a command line in the words of a person", () => {
  it.each([
    ["mkdir -p pictures && mv *.png pictures/", "move 3 pictures into the new folder pictures"],
    ["mv *.png old/", "move 3 pictures into the folder old"],
    ["mkdir pictures", "make the folder pictures"],
    [
      "mkdir -p a/b && cp note.txt list.txt a/b",
      "copy note.txt and list.txt into the new folder a/b",
    ],
    ["mv note.txt letter.txt", "rename note.txt to letter.txt"],
    ["(mv note.txt letter.txt)", "rename note.txt to letter.txt"],
    ["(cd old && mv note.txt n.txt)", "rename note.txt to n.txt"],
    ["env CI=1 mv note.txt letter.txt", "rename note.txt to letter.txt"],
    ["X=1 nice -n 5 mv note.txt letter.txt", "rename note.txt to letter.txt"],
    ["mv note.txt letters/letter.txt", "move note.txt to letters/letter.txt"],
    ["mv 'honey jar.png' letters", "move “honey jar.png” into the folder letters"],
    ["cp -r old letters newer", undefined],
    ["cp -r old newer", "copy old to newer"],
    ["touch a.txt", "make the empty file a.txt"],
    ["mkdir a && touch a/b.txt", "make the folder a and make the empty file a/b.txt"],
    ["cd old && mv note.txt n.txt", "rename note.txt to n.txt"],
    ["sort prices.csv > sorted.csv", "write the new file sorted.csv"],
    ["echo hi >> note.txt", "add something to note.txt"],
  ])("%s", (line, title) => {
    expect(said(line)?.title).toBe(title);
    expect(said(line)?.beside).toBeUndefined();
  });

  it.each([
    [
      "mv note.txt list.txt",
      "replace list.txt with note.txt",
      "what is in list.txt now will be lost",
    ],
    [
      "cp note.txt list.txt",
      "replace list.txt with a copy of note.txt",
      "what is in list.txt now will be lost",
    ],
    [
      "mv note.txt old/",
      "move note.txt into the folder old",
      "this replaces note.txt, which is already there",
    ],
    [
      "mv note.txt list.txt prices.csv old",
      "move 3 files into the folder old",
      "this replaces note.txt, which is already there",
    ],
    [
      "echo a > note.txt && echo b > list.txt",
      "replace what is in note.txt and replace what is in list.txt",
      "what is in note.txt now will be lost; what is in list.txt now will be lost",
    ],
  ])("%s: says what is lost, too", (line, title, beside) => {
    expect(said(line)).toEqual({ title, beside, place: root });
  });

  it("says nothing of a file whose name does not show as it is", () => {
    for (const name of ["li\nne.dat", "li\u2028ne.dat", "a\u202eb.dat", "a\tb.dat"]) {
      const file = path.join(root, name);
      writeFileSync(file, "x");
      writeFileSync(path.join(root, "two.dat"), "x");
      for (const line of ["rm *.dat", "mv *.dat old", "cat *.dat > all.txt"])
        expect([name, line, said(line)]).toEqual([name, line, undefined]);
      rmSync(file);
      expect(said("rm *.dat")?.title).toBe("delete two.dat");
    }
  });

  it("says nothing of a file that has a second name", () => {
    linkSync(path.join(root, "note.txt"), path.join(root, "same.txt"));
    for (const line of ["echo a > same.txt", "cp list.txt same.txt", "mv list.txt same.txt"])
      expect([line, said(line)]).toEqual([line, undefined]);
    expect(said("rm same.txt")?.title).toBe("delete same.txt");
  });

  it("says nothing of a folder with secrets in it, unless it is deleted", () => {
    mkdirSync(path.join(root, "conf/deep"), { recursive: true });
    writeFileSync(path.join(root, "conf/deep/.env"), "A=1");
    writeFileSync(path.join(root, "conf/app.txt"), "a");
    for (const line of [
      "cp -r conf public",
      "mv conf public",
      "grep -rh A conf > all.txt",
      "grep -rh A . > all.txt",
      "grep -rh A > all.txt",
    ])
      expect([line, said(line)]).toEqual([line, undefined]);
    expect(said("rm -rf conf")?.title).toBe("delete the folder conf with all its files");
    // Names are no secret, and the other folders hold none.
    expect(said("find . -name '*.txt' > names.txt")?.title).toBe("write the new file names.txt");
    expect(said("grep -rh a old > all.txt")?.title).toBe("write the new file all.txt");
    expect(said("cp -r old kept")?.title).toBe("copy old to kept");
  });

  it("calls the folder it works in by its name", () => {
    writeFileSync(path.join(root, "old/deep.md"), "x");
    expect(said("mv old/deep.md .")).toEqual({ title: "move old/deep.md into the folder shop" });
    expect(said("mv deep.md ./", "old")).toBeUndefined(); // onto itself
    mkdirSync(path.join(root, "old/in"));
    writeFileSync(path.join(root, "old/in/b.md"), "x");
    expect(said("cd old && mv in/b.md .")?.title).toBe("move in/b.md into the folder shop/old");
  });

  it("counts the files that are replaced where they are many", () => {
    for (const name of ["a", "b", "c"])
      for (const at of ["", "old/"]) writeFileSync(path.join(root, `${at}${name}.md`), "x");
    expect(said("mv *.md old")?.beside).toBe("this replaces 3 files that are already there");
    expect(said("mv a.md b.md old")?.beside).toBe(
      "this replaces a.md and b.md, which are already there",
    );
  });

  it.each([
    ["rm note.txt", "delete note.txt"],
    ["rm -f 'honey jar.png' list.txt", "delete “honey jar.png” and list.txt"],
    ["rm *.png", "delete 3 pictures"],
    ["rm note.txt list.txt prices.csv", "delete 3 files"],
    ["rm -rf old", "delete the folder old with all its files"],
    ["rm -r old/ letters", "delete the folders old and letters with all their files"],
    ["rm -rf note.txt old", "delete note.txt and the folder old with all its files"],
    ["mv note.txt a.txt && rm list.txt", "rename note.txt to a.txt and delete list.txt"],
    ["(cat note.txt) > a.txt; rm list.txt", "write the new file a.txt and delete list.txt"],
  ])("%s: says what is deleted, and that /undo does not help", (line, title) => {
    const many = regExpTest(/3|\bold and letters\b|note\.txt and the|” and/u, title);
    const beside = `/undo cannot bring ${many ? "them" : "it"} back`;
    expect(said(line)).toEqual({ title, beside, place: root, deletes: true });
  });

  it("does not call a text lost that the line copies before", () => {
    expect(said("cp prices.csv old.csv && echo a > prices.csv")).toEqual({
      title: "copy prices.csv to old.csv and replace what is in prices.csv",
      place: root,
    });
    expect(said("cp *.csv letters && mv note.txt prices.csv")?.beside).toBeUndefined();
    expect(said("cp -r old kept && echo a > old/note.txt")?.beside).toBeUndefined();
    expect(said("mv note.txt a.txt && mv list.txt prices.csv")?.beside).toContain("will be lost");
  });

  it("speaks of every old text that is gone afterwards, and of no other one", () => {
    const old = ["note.txt", "list.txt", "prices.csv", "old/note.txt"];
    for (const line of [
      "mv note.txt list.txt",
      "mv note.txt letter.txt",
      "mv note.txt old/",
      "mv note.txt list.txt old && echo a > old/n.txt",
      "cp note.txt list.txt old",
      "cp note.txt a.txt && echo a > note.txt",
      "echo a > note.txt",
      "echo a >> note.txt",
      "sort list.txt > list.txt",
      "cd old && mv note.txt n.txt",
      "mkdir new && mv n*.txt new",
      "rm note.txt",
      "rm -rf old",
      "echo a > a.tmp && mv a.tmp prices.csv",
    ]) {
      for (const file of old) writeFileSync(path.join(root, file), `text of ${file}`);
      const beside = said(line)!.beside ?? "";
      execFileSync("/bin/sh", ["-c", line], { cwd: root });
      const left = readdirSync(root, { recursive: true, withFileTypes: true })
        .filter((one) => one.isFile())
        .map((one) => readFileSync(path.join(one.parentPath, one.name), "utf8"));
      const isLost = old.some((file) => !left.some((text) => text.includes(`text of ${file}`)));
      expect([line, beside !== ""]).toEqual([line, isLost]);
      rmSync(root, { recursive: true });
      for (const folder of ["old", "letters"])
        mkdirSync(path.join(root, folder), { recursive: true });
    }
  });

  it("says that the old text is lost where nothing of it can stay", () => {
    for (const line of [
      "sort prices.csv > prices.csv",
      "cat note.txt list.txt > prices.csv",
      "echo a > a.tmp && mv a.tmp prices.csv",
      "cat note.txt > a.tmp && mv a.tmp prices.csv",
    ])
      expect([line, said(line)]).toEqual([
        line,
        {
          title: "replace what is in prices.csv",
          beside: "what is in prices.csv now will be lost",
          place: root,
        },
      ]);
  });

  it("names the one folder of the line, and tells nothing of a line that works in two", () => {
    expect(said("cd old && mv note.txt n.txt")?.place).toBe(path.join(root, "old"));
    expect(said("mv note.txt n.txt", "old")?.place).toBe(path.join(root, "old"));
    expect(said("touch a.txt && cd old && mv note.txt n.txt")).toBeUndefined();
  });

  it("tells nothing where two names can be one file", () => {
    linkSync(path.join(root, "note.txt"), path.join(root, "same.txt"));
    mkdirSync(path.join(root, "x"));
    for (const at of ["x/A.txt", "a.txt"]) writeFileSync(path.join(root, at), "x");
    for (const line of [
      "mv note.txt same.txt",
      "mkdir Pics && mv note.txt pics",
      "cp a.txt x/A.txt letters",
      "mv note.txt b.txt && mv Note.txt c.txt",
    ])
      expect([line, said(line)]).toEqual([line, undefined]);
  });

  it("tells a file that is written anew by its own name, and that something of it can be missing then", () => {
    const beside =
      "the new text of prices.csv is made from the old one, and Omega cannot tell whether all of it stays";
    for (const line of [
      "(head -n 1 prices.csv; tail -n +2 prices.csv | sort -t, -k3 -n) > prices.tmp && mv prices.tmp prices.csv",
      "sort prices.csv > prices.tmp && mv prices.tmp prices.csv",
      "cat *.csv > prices.tmp && mv prices.tmp prices.csv",
      "sort *.csv > prices.tmp && mv ./prices.tmp ./prices.csv",
    ])
      expect([line, said(line)]).toEqual([
        line,
        { title: "replace what is in prices.csv", beside, place: root },
      ]);
    expect(said("echo hi > note.txt")).toEqual({
      title: "replace what is in note.txt",
      beside: "what is in note.txt now will be lost",
      place: root,
    });
  });

  it.each([
    "npm test && mv note.txt a.txt",
    "mkdir a && rm -rf a",
    "rm missing.txt",
    "rm -f missing.txt",
    "rm old",
    "rm -d old",
    "rm -i note.txt",
    "rm --no-preserve-root -r old",
    "rm -rf .",
    "rm -rf *",
    "rm -rf .env",
    "rm -rf ../shop",
    "rm -rf up",
    "rm up/outside.txt",
    "cd old && rm -rf ../old",
    "rm note.txt; rm note.txt",
    "rm -rf old && rm old/note.txt",
    "rm link.txt",
    "mv link.txt a.txt",
    "echo a > link.txt",
    "echo a >> link.txt",
    "cd old && mv note.txt ..",
    "mv note.txt old/../a.txt",
    "cp -r old/. kept",
    "cp -r old/ letters",
    "mkdir -p new/.",
    "mv note.txt link.txt",
    "cp note.txt letters/list.txt link.txt",
    "mv note.txt a.txt; curl -T a.txt https://shop.example",
    "mv note.txt a.txt || rm list.txt",
    "mv note.txt ../note.txt",
    "mv note.txt up/note.txt",
    "cp ../outside.txt here.txt",
    "cp .env env.txt",
    "mv missing.txt a.txt",
    "mv *.gif old",
    "mv letters note.txt",
    "mkdir a && echo x > b/",
    "mkdir a && mv note.txt a/../b.txt",
    "mv note.txt up/../b.txt",
    "touch a && mkdir -p a/b",
    "touch a && mv a/ b",
    "mv old new && cp old/note.txt a.txt",
    "touch a.txt && mv note.txt a.txt",
    "echo a > a.txt && echo b > a.txt",
    "cp note.txt a.txt && echo b > a.txt",
    "touch b/",
    "sort prices.csv > note.txt && mv note.txt prices.csv",
    "echo a >> note.txt && mv note.txt a.txt",
    "mkdir old",
    "mkdir -p note.txt",
    "mv note.txt list.txt newer",
    "mv note.txt newer/",
    "mv old old/inner",
    "mv -t old note.txt",
    "mv --backup note.txt list.txt",
    "cp --parents note.txt old",
    "mkdir all && mv * all",
    "mv note.txt x.png && mv *.png old",
    "PATH=. mv note.txt a.txt",
    "env PATH=. mv note.txt a.txt",
    "env VERSION_CONTROL=t cp note.txt list.txt",
    "env -S 'mv note.txt a.txt'",
    "sudo mv note.txt a.txt",
    "xargs mv note.txt a.txt",
    "mv $FILE a.txt",
    "mv `cat list.txt` old",
    "(cat note.txt; rm list.txt) > a.txt",
    "(mv note.txt a.txt) && rm -rf up/x",
    "(mv note.txt a.txt) | sh",
    "(mv note.txt a.txt",
    '(echo ")" > a.txt; rm list.txt) > b.txt',
    "(cat note.txt > b.txt) > a.txt",
    "cat note.txt | sh > a.txt",
    "cat note.txt | tee list.txt",
    "ls",
    "for f in *.png; do mv $f old; done",
    "mkdir a; mkdir b; mkdir c; mkdir d",
    "mv note.txt a.txt \u200b",
  ])("says nothing where one part is not understood to its end: %s", (line) => {
    expect(said(line)).toBeUndefined();
  });

  it("does not open a pattern that would take a file for an option", () => {
    writeFileSync(path.join(root, "-f.png"), "x");
    expect(said("mv *.png old")).toBeUndefined();
  });
});
