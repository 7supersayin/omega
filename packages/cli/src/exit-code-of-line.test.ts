/** The rule for exit codes, on lines that Claude really wrote in chats, and on the forms a line can have. */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import {
  commandWithCode,
  endOfLine,
  type Said,
  speaksForAll,
  withoutOutput,
} from "./exit-code-of-line.js";

it("stands in both packages, letter for letter", () => {
  const read = (from: string): string => readFileSync(new URL(from, import.meta.url), "utf8");
  expect(read("../../core/src/exit-code-of-line.ts")).toBe(read("./exit-code-of-line.ts"));
});

/** The line, its code, the end of what it printed, and what the code says. */
const FROM_CHATS: readonly (readonly [string, number, string, string])[] = [
  [
    "cd $HOME/tiny && python3 - <<'E'\nimport re\ns=open('menu.html',encoding='utf-8').read()\ns,n=re.subn(r'  <h2>Soups</h2>\\n.*?(?=  <h2>Sandwiches)','',s,flags=re.S)\nc='''  <h2>Cakes</h2>\n  <div class=\"item\"><div><h3>Carrot cake</h3><p>Spiced carrot sponge with cream cheese frosting</p></div><span class=\"price\">$5.50</span></div>\n  <div class=\"item\"><div><h3>Chocolate cake</h3><p>Rich chocolate sponge with chocolate frosting</p></div><span class=\"price\">$6.00</span></div>\n\n'''\nassert n==1 and s.count('  <h2>Coffee</h2>')==1\ns=s.replace('  <h2>Coffee</h2>',c+'  <h2>Coffee</h2>')\nopen('menu.html','w',encoding='utf-8').write(s)\nE\nsed -n '/<main>/,$p' menu.html; grep -ic soup menu.html",
    1,
    'div><h3>Fresh coffee</h3><p>Black or with milk</p></div><span class="price">$3.50</span></div>\n</main>\n</body>\n</html>\n0',
    "found nothing",
  ],
  [
    "cd $HOME/tiny && cat .editorconfig && echo --- && tail -c 20 opening-hours.txt | od -c && file opening-hours.txt && grep -nP '\\t' opening-hours.txt",
    1,
    " t   o       1   4  \\n   1   2       M   i   l   l       L\n0000020   a   n   e  \\n\n0000024\nopening-hours.txt: ASCII text",
    "found nothing",
  ],
  [
    "cd $HOME/tiny && ls -la && cat .editorconfig 2>/dev/null; find . -type f -not -path './.git/*' -not -path './node_modules/*' | head -50; ls Makefile */Makefile 2>/dev/null",
    2,
    "gration.json\n./.omega/chat-sessions.v2/records/durable_run_0d1ec45c-8ab9-4f4c-8199-edd091e00401.json\n./opening-hours.txt",
    "is not so",
  ],
  [
    "cd $HOME/tiny && python3 - <<'E'\ns=open('menu.html',encoding='utf-8').read()\na=s.index('  <h2>Soups</h2>'); b=s.index('  <h2>Sandwiches</h2>')\ns=s[:a]+s[b:]\nc='''  <h2>Cakes</h2>\n  <div class=\"item\">\n    <div class=\"line\"><span>Carrot Cake</span><span>$5.00</span></div>\n    <p>With cream cheese frosting</p>\n  </div>\n  <div class=\"item\">\n    <div class=\"line\"><span>Lemon Drizzle</span><span>$4.50</span></div>\n    <p>Light sponge with a tangy lemon glaze</p>\n  </div>\n\n'''\nassert s.count('  <h2>Drinks</h2>')==1\ns=s.replace('  <h2>Drinks</h2>',c+'  <h2>Drinks</h2>')\nopen('menu.html','w',encoding='utf-8').write(s)\nE\nsed -n '/<main>/,$p' menu.html; grep -ci soup menu.html",
    1,
    'iv class="line"><span>Coffee</span><span>$3.50</span></div>\n    <p>Freshly brewed</p>\n  </div>\n</main>\n</body>\n</html>\n0',
    "found nothing",
  ],
  [
    "cd $HOME/tiny && python3 - <<'E'\nimport re\ns=open('menu.html',encoding='utf-8').read()\na=s.index('  <h2>Soups</h2>'); b=s.index('  <h2>Sandwiches</h2>')\ns=s[:a]+s[b:]\ncakes='''  <h2>Cakes</h2>\n  <div class=\"item\"><span>Carrot Cake</span><span>$4.50</span></div>\n  <p>Lightly spiced, with cream cheese frosting</p>\n  <div class=\"item\"><span>Chocolate Cake</span><span>$4.50</span></div>\n  <p>Rich and dark, with chocolate icing</p>\n\n'''\ns=s.replace('  <h2>Coffee</h2>',cakes+'  <h2>Coffee</h2>')\nopen('menu.html','w',encoding='utf-8').write(s)\nE\nsed -n '/<main>/,$p' menu.html; grep -ci soup menu.html",
    1,
    "><span>Freshly Brewed Coffee</span><span>$3.50</span></div>\n  <p>Served black or with milk</p>\n</main>\n</body>\n</html>\n0",
    "found nothing",
  ],
  [
    "seq 1 30000 && npm test",
    1,
    "ess:296:17)\n  ...\n1..1\n# tests 1\n# suites 0\n# pass 0\n# fail 1\n# cancelled 0\n# skipped 0\n# todo 0\n# duration_ms 61.720477",
    "failed",
  ],
  [
    "for i in $(seq 1 400) do echo \"line $i of a long report\" done sed -i 's/a - b/a + b/' add.js && npm test",
    2,
    ": -c: line 1: `for i in $(seq 1 400) do echo \"line $i of a long report\" done sed -i 's/a - b/a + b/' add.js && npm test'",
    "failed",
  ],
  [
    "seq 1 30000 && npm test --silent ls",
    1,
    "9984\n29985\n29986\n29987\n29988\n29989\n29990\n29991\n29992\n29993\n29994\n29995\n29996\n29997\n29998\n29999\n30000\nCould not find 'ls'",
    "failed",
  ],
  [
    "cd $HOME/tiny && cat add.js; ls; cat package.json 2>/dev/null; ls *test* test 2>/dev/null",
    2,
    'n\nplan.md\nprices.json\nteams.txt\n{ "name": "tiny", "version": "1.0.0", "scripts": { "test": "node --test" } }\nadd.test.js',
    "is not so",
  ],
  [
    "node missing-file.js",
    1,
    ":5)\n    at node:internal/main/run_main_module:36:49 {\n  code: 'MODULE_NOT_FOUND',\n  requireStack: []\n}\n\nNode.js v22.24.0",
    "failed",
  ],
  [
    "npm test",
    1,
    "ness:296:17)\n  ...\n1..1\n# tests 1\n# suites 0\n# pass 0\n# fail 1\n# cancelled 0\n# skipped 0\n# todo 0\n# duration_ms 67.02965",
    "failed",
  ],
  [
    "cat add.js; ls; cat package.json 2>/dev/null; ls *test* test* 2>/dev/null",
    2,
    'n\nplan.md\nprices.json\nteams.txt\n{ "name": "tiny", "version": "1.0.0", "scripts": { "test": "node --test" } }\nadd.test.js',
    "is not so",
  ],
  [
    'cd $HOME/tiny && ls -A && grep -rniE "release|step 1" --exclude=prod.env --exclude=.env --exclude-dir=.git --exclude-dir=.omega --exclude-dir=node_modules . ',
    1,
    ".git\n.omega\nREADME.md\nadd.js\nadd.test.js\npackage.json",
    "found nothing",
  ],
  [
    "cd $HOME/tiny && ls -A && grep -rniIE 'currency|EUR|USD|GBP|SEK|[$€£]' --exclude=prod.env --exclude=.env --exclude-dir=.git --exclude-dir=.omega --exclude-dir=node_modules . ",
    1,
    ".git\n.omega\nREADME.md\nadd.js\nadd.test.js\npackage.json",
    "found nothing",
  ],
];

it.each(FROM_CHATS)("%s", (line, code, printed, end) => {
  expect(endOfLine(line, code, { printed, blames: false })).toBe(end);
});

/** Nothing was printed. */
const NOTHING: Said = { printed: "", blames: false };
const onStderr = (line: string): Said => ({ printed: line, errors: line, blames: false });

describe("code 1 of a line that said nothing wrong", () => {
  it.each([
    ["found nothing", "grep x a.txt"],
    ["found nothing", "cat a.txt | grep x"],
    [
      "found nothing",
      "awk '{print $1}' a.txt; sed -n 5q a.txt; find . -name '*.js'; jq .name a.json; grep x b.txt",
    ],
    ["found nothing", "cd shop && ls -A && grep x a.txt"],
    ["found nothing", "timeout 10 sudo -u www /usr/bin/rg x src"],
    ["found nothing", "LANG=C grep x a.txt; exit $?"],
    ["found nothing", "cat <<EOF | grep x\na b\nEOF"],
    ["found nothing", "# is it there?\npgrep -f 'node server.mjs'"],
    ["found nothing", "which node"],
    ["found nothing", "command -v node >/dev/null 2>&1"],
    ["found nothing", "git -C shop grep refund"],
    ["found nothing", "git log --oneline | grep refund"],
    ["found nothing", "git config --get user.name"],
    ["is different", "diff a.txt b.txt"],
    ["is different", "diff -u a.txt b.txt > changes.diff"],
    ["is different", "cmp -s a.txt b.txt && echo same"],
    ["is different", "git diff --exit-code"],
    ["is different", "git -C shop diff --quiet -- src"],
    ["is not so", "test -f a.txt"],
    ["is not so", "[ -f a.txt ] && cat a.txt | grep x"],
    ["is not so", "[[ -n $NAME ]]"],
    ["is not so", "test -f a.txt || test -f b.txt"],
    ["is not so", "! grep -q x a.txt"],
    ["is not so", "git merge-base --is-ancestor a b && echo yes"],
    ["is not so", "jq -e .name package.json"],
    ["is not so", "ls a.txt 2>/dev/null"],
    // Whoever writes that knows that the first file may be missing, and the search is about the second one.
    ["found nothing", "cat a.txt 2>/dev/null; grep x b.txt"],
    ["found nothing", "ls dist 2>/dev/null || grep x a.txt"],
    ["found nothing", "cat a.txt 2>&1; grep x b.txt"],
  ])("%s: %s", (end, line) => expect(endOfLine(line, 1, NOTHING)).toBe(end));

  it.each([
    "npm test",
    "npm run build; node check.js",
    "grep x a.txt; npm test",
    "npm test | tail -5",
    "npm run lint && npm test",
    "test -f a.txt || exit 1",
    "grep -q x a.txt || { echo 'no x' >&2; exit 1; }",
    "git diff",
    'git commit -m "add a test for grep"',
    "python3 -c 'import re; grep = 1'",
    "jq .name package.json",
    'echo "grep x" > /etc/a.txt',
    'node -e "process.exit(1)" # grep x',
    "",
  ])("failed: %s", (line) => expect(endOfLine(line, 1, NOTHING)).toBe("failed"));

  it.each([
    "python3 check.py && grep x a.txt",
    "set -e; npm run build; grep x a.txt",
    "set -o pipefail; npm test | grep x",
    "trap 'exit 1' ERR; npm run build; grep x a.txt",
    "bash -e -c 'npm run build; grep x a.txt'",
    "cd shop || exit 1; grep x a.txt",
    "if grep -q x a.txt; then npm test; fi",
    "(cd shop && grep x a.txt)",
    "find . -name '*.js' -exec grep x {} +",
    "ssh shop 'grep x a.txt'",
    "files=$(grep -l x *.js)",
    "bash -lc 'npm ci && grep x a.txt'",
    "grep 'x a.txt",
    // What the program in front said went into the pipe, into a file or nowhere.
    "npx tsc | grep a.ts",
    "npm run build 2>&1 | grep -i warning",
    "npm test > out.txt 2>&1; grep -c FAIL out.txt",
    "node a.js 2>/dev/null; grep x a.txt",
    // It can have failed without a word.
    "./deploy.sh; grep -c ERROR log.txt",
    "./deploy.sh && echo sent; diff a.txt b.txt",
    "./deploy.sh || true; test -f log.txt",
    "out=$(./deploy.sh); grep -c ERROR log.txt",
    "npm test; grep -c FAIL out.txt",
    "xargs -n1 false < a.txt; grep x a.txt",
    "find . -name '*.sh' -exec shellcheck {} +; grep x a.txt",
    "awk '/ERROR/{exit 1}' log.txt; grep x a.txt",
    "awk '/ERROR/{exit 1}' log.txt && grep x a.txt",
    `awk 'BEGIN{exit system("./deploy.sh")}'; grep x a.txt`,
    "awk -f check.awk log.txt; grep x a.txt",
    "sed q1 log.txt; grep x a.txt",
    "jq -e .ok a.json; grep x a.txt",
    "timeout 1 python3 -c 'import time; time.sleep(9)'; grep x a.txt",
    "timeout 5 cp a.txt b.txt; grep x b.txt",
    'python3 -c "$(cat check.py)"; grep x a.txt',
    'node -e "$(cat check.js)"; grep x a.txt',
    "python3 - <<E\n$(cat check.py)\nE\ngrep x a.txt",
    `node -e 'process["ex"+"it"](1)'; grep x a.txt`,
    // Nobody hears that the file or the folder is not there, and the search has looked at nothing.
    "cat log.txt 2>&1 | grep x",
    "head -5 log.txt |& grep -c x",
    "sed -n 1p log.txt 2>/dev/null | sort | grep x",
    "cat log.txt 2>/dev/null | grep x; exit $?",
    "set -o pipefail; cat log.txt 2>&1 | grep x",
    "cd shop 2>/dev/null; grep -rn x .",
    "cd shop > /dev/null 2>&1; grep -rn x .",
    "files=$(ls shop 2>/dev/null); grep x $files",
    // The search ran only because the program in front of it had failed.
    "node a.js || grep x a.txt",
    "node a.js || grep x a.txt || grep x b.txt",
    "node a.js && ls dist || cat a.txt | grep x",
  ])("unclear: %s", (line) => expect(endOfLine(line, 1, NOTHING)).toBe("unclear"));
});

it("takes every other code for a failure, but for a look whose errors were thrown away", () => {
  const ends = (line: string, code: number): string => endOfLine(line, code, NOTHING);
  expect(ends("grep x a.txt", 2)).toBe("failed");
  expect(ends("diff a.txt b.txt", 2)).toBe("failed");
  expect(ends("git diff --exit-code", 128)).toBe("failed");
  expect(ends("test -f a.txt", 127)).toBe("failed");
  expect(ends("ls a.txt", 2)).toBe("failed");
  expect(ends("ls a.txt 2>/dev/null", 2)).toBe("is not so");
  expect(ends("grep x a.txt 2>/dev/null", 2)).toBe("unclear");
  expect(ends("ls | xargs grep x", 123)).toBe("unclear");
  expect(ends("ls | xargs node", 123)).toBe("failed");
  expect(ends("npm test 2>/dev/null", 1)).toBe("failed");
  expect(ends("grep x a.txt", 0)).toBe("well");
});

describe("a program in front that tells how it went on stdout", () => {
  const ends = (line: string, printed: string): string =>
    endOfLine(line, 1, { printed, blames: false });

  it.each([
    ["bundle exec rspec", "1 example, 1 failure"],
    ["npm audit", "3 vulnerabilities (1 moderate, 2 high)"],
    ["terraform fmt -check", "main.tf"],
    ["git commit -m x", "nothing to commit, working tree clean"],
    // Good words can stand beside bad ones that nobody knows here.
    ["npm run links", "No problems in README.md\ndocs/a.md: dead link"],
    ["npm test", "3 passed"],
  ])("may have failed: %s", (program, printed) => {
    expect(ends(`${program}; grep x a.txt`, `${printed}\n`)).toBe("unclear");
    expect(ends(`${program}; cat b.txt; diff a.txt b.txt`, `${printed}\n`)).toBe("unclear");
  });

  it("may have failed when only others printed, or nobody did", () => {
    expect(ends("npx tsc; echo '== x'; grep -c x a.txt b.txt", "== x\na.txt:0\nb.txt:0\n")).toBe(
      "unclear",
    );
    expect(ends("npx tsc; test -f a.txt", "")).toBe("unclear");
    expect(ends("npm audit > /dev/null; grep x a.txt", "")).toBe("unclear");
  });

  it.each([
    "cp a b; cat b",
    "git add -A; git status",
    "python3 -c 'import json, os.path; print(1)' | head",
    "python3 - <<'E'\nimport re\nfrom pathlib import Path\nassert 1 == 1\nE\ncat a.txt",
    "node -e \"const fs = require('node:fs'); console.log(1)\"",
    "node --input-type=module -e \"import { join } from 'path'; console.log(1)\"",
    "perl -0pi -e 's/tea/bread/' a.txt; cat a.txt",
  ])("always says on stderr that it has failed: %s", (line) => {
    expect(ends(`${line}\ngrep x a.txt`, "tea\n")).toBe("found nothing");
  });

  it.each([
    "python3 -c 'import check'",
    "python3 -c 'import re, check'",
    "python3 -c 'from check import main; main()'",
    "python3 -c 'import os; os.system(\"node check.js\")'",
    "python3 -c 'print(1); quit(1)'",
    "python3 - <<'E'\nimport runpy\nrunpy.run_path('check.py')\nE",
    "python3 -mcheck <<'E'\n1\nE",
    "node -e \"require('./check.js')\"",
    "node --eval \"import('./check.js')\"",
    "node -r ./check.js -e '1'",
    "node --import=./check.js -e '1'",
    "node -e 'process.exitCode = 1'",
    "perl -e 'print 1; $? = 1'",
    "perl -Mcheck -e 1",
    "ruby -e 'puts 1'",
  ])("can end without a word there: %s", (line) => {
    expect(ends(`${line}\ngrep x a.txt`, "1\n")).toBe("unclear");
  });

  it("is not known when a script in the line can end itself, also when nothing was printed", () => {
    for (const line of [
      "python3 -c 'import os; os._exit(1)'",
      "bash -c 'exit 1'",
      "ruby -e 'exit 1'",
    ])
      expect(ends(`${line}; grep x a.txt`, ""), line).toBe("unclear");
  });
});

describe("a command in front, whose own exit code is lost", () => {
  const LINES = [
    "python3 a.py; grep x a.txt",
    "python3 a.py\ngrep x a.txt",
    "python3 a.py | grep x",
  ];

  it("has failed when stderr says why", () => {
    for (const line of [
      ...LINES,
      "cd shop || exit 1; grep x a.txt",
      "for f in a b; do node $f; done; grep x a",
    ])
      expect(endOfLine(line, 1, onStderr("ValueError: no price")), line).toBe("failed");
    for (const line of ["grep x a.txt > no/such/file", "node a.js > no/such/file; grep x a.txt"])
      expect(endOfLine(line, 1, onStderr("bash: no/such/file: No such file")), line).toBe("failed");
  });

  it("may have failed when it said something else there, and when nobody knows what was printed", () => {
    for (const line of LINES) {
      expect(endOfLine(line, 1, { printed: "x", errors: "", blames: false }), line).toBe("unclear");
      expect(endOfLine(line, 1, { printed: "x", blames: false }), line).toBe("unclear");
      expect(endOfLine(line, 1), line).toBe("unclear");
    }
    expect(endOfLine("grep x a.txt", 1)).toBe("found nothing");
  });

  it("has failed when only programs printed, and one names something wrong", () => {
    const said: Said = { printed: "not ok 1 - adds", blames: true };
    expect(endOfLine("npm run check; grep x a.txt", 1, said)).toBe("failed");
    // The page or the log that was shown can speak of errors, too.
    expect(endOfLine("node a.js; cat page.html; grep x page.html", 1, said)).toBe("unclear");
    expect(endOfLine("cat log.txt; grep x a.txt", 1, said)).toBe("found nothing");
  });

  it("counts when it says so on stdout, too", () => {
    const said: Said = { printed: "cat: log.txt: No such file or directory", blames: true };
    expect(endOfLine("cat log.txt 2>&1; grep x a.txt", 1, said)).toBe("unclear");
  });

  it("may have failed when it says so in another language", () => {
    const said = { printed: "ls: Zugriff auf 'shop' nicht möglich", errors: "", blames: false };
    expect(endOfLine("ls shop; grep x a.txt", 1, said)).toBe("unclear");
  });

  it("is no failure when it only looked for something that is not there", () => {
    const line = "ls *.css; grep x a.txt";
    const said = onStderr("ls: cannot access '*.css': No such file or directory");
    expect(endOfLine(line, 1, said)).toBe("unclear");
  });
});

it("names the command that the code belongs to", () => {
  expect(commandWithCode("npm run build; node check.js --all", 1)).toBe("node check.js --all");
  expect(commandWithCode("python3 - <<'E'\nprint(\"it's\")\nE\nnode 'my check.js'", 1)).toBe(
    "node 'my check.js'",
  );
  expect(commandWithCode("npm test | tail -5", 1)).toBe("tail -5");
  for (const line of [
    "node check.js",
    "cd shop; A=1; node check.js",
    "npm ci && npm test",
    "npm ci || exit 1",
    "npm ci || exit 1; node check.js",
    "node a.js; grep x a.txt",
    "(a; b)",
    'a; "',
  ])
    expect(commandWithCode(line, 1), line).toBeUndefined();
});

it.skipIf(process.platform === "win32")(
  "tells no answer when a command of the line failed, in a real shell",
  async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "omega-exit-code-"));
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
    writeFileSync(path.join(dir, "a.txt"), "tea\n");
    writeFileSync(path.join(dir, "b.txt"), "bread\n");
    const bad = "bash -c 'echo Error: it broke >&2; echo bad >> \"$LOG\"; exit 1'";
    const mute = "bash -c 'echo bad >> \"$LOG\"; exit 1'";
    const parts = [
      ...[mute, `${mute}; grep x a.txt`, `out=$(${mute}); grep x a.txt`],
      ...[bad, `${bad} 2>/dev/null`, `${bad} 2>&1`, "nosuchprogram", "echo x > no/such/file"],
      ...["cat none 2>&1 | grep x", "cd none 2>/dev/null; grep x a.txt", `${bad} || grep x a.txt`],
      ...["grep x a.txt", "grep tea a.txt", "test -f none", "diff a.txt b.txt", "ls none"],
      ...["cat a.txt", "cd .", "cd none", "echo hello", "exit 1", "set -e", "set -o pipefail"],
    ];
    const joins = ["; ", "\n", " && ", " || ", " | "];
    let seed = 7;
    const next = (most: number): number => {
      seed = (seed * 48_271) % 2_147_483_647;
      return seed % most;
    };
    const log = path.join(dir, "log");
    let answers = 0;
    for (let turn = 0; turn < 250; turn += 1) {
      let line = parts[next(parts.length)]!;
      for (let more = next(4); more > 0; more -= 1)
        line += joins[next(joins.length)]! + parts[next(parts.length)]!;
      writeFileSync(log, "");
      const ran = spawnSync("bash", ["-c", line], {
        cwd: dir,
        encoding: "utf8",
        env: { PATH: process.env["PATH"], LOG: log, LANG: "C" },
      });
      const wrong = ran.stderr.split("\n").find((row) => /Error|not found|No such/u.test(row));
      const end = endOfLine(line, ran.status!, {
        printed: ran.stdout + ran.stderr,
        ...(ran.stderr === "" ? {} : { errors: wrong ?? "" }),
        blames: ran.stdout.includes("Error"),
      });
      if (!["found nothing", "is different", "is not so"].includes(end)) continue;
      answers += 1;
      const failed = readFileSync(log, "utf8") !== "" || /not found|such\/file/u.test(ran.stderr);
      expect(failed, `${end}: ${line}`).toBe(false);
    }
    expect(answers).toBeGreaterThan(10);
  },
  60_000,
);

it("speaks for a whole line only where nothing can hide a failure", () => {
  expect(["npm ci && npm test", "npm test > out.txt 2>&1"].every(speaksForAll)).toBe(true);
  expect(["npm test; ls", "npm test | tail", "npm test || true"].some(speaksForAll)).toBe(false);
  expect(withoutOutput("npm test > out.txt 2>&1")).toBe("npm test");
});

it("is quick with every line, however long", () => {
  const signs = [
    "'",
    '"',
    "`",
    "$(",
    ")",
    "\\",
    "\n",
    "<<E ",
    "<<<",
    ">",
    "2>&1 ",
    "&&",
    "|",
    ";",
    "&",
    "#",
  ];
  const parts = [...signs, "grep x ", "if ", "a=b ", "(", "{ ", "[ ", "\n<<E\nE\n", " "];
  for (const part of parts)
    for (const front of ["", "grep x a; ", "cd a && "]) {
      const line = front + part.repeat(100_000 / part.length) + "grep x";
      const begun = performance.now();
      endOfLine(line, 1, NOTHING);
      commandWithCode(line, 1);
      expect(performance.now() - begun, JSON.stringify(front + part)).toBeLessThan(10_000);
    }
}, 60_000);
