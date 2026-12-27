/**
 * Volta's shim and a company's own `omega` start Omega and wait above it under that name. They are no Omega that runs a
 * tool, so a command the person typed through one at a terminal is not refused (tool-call-ancestry.ts). A command that an
 * Omega runs is refused as before, also when it goes through such a program.
 *
 * The second part runs real processes, with the `OMEGA_TOOL_CALL` marker unset, so only the parent chain is left to
 * decide. bash stands in for the compiled programs, under their names. Nothing reaches the network.
 */
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { omegaToolCallContext, processAncestry, type ProcessEntry } from "./tool-call-ancestry.js";

const onWindows = process.platform === "win32";

describe("which program above Omega only started it", () => {
  /** The chain above a process, parent first, each with its command line and the file it runs from. */
  function above(...rows: readonly (readonly [command: string, file?: string])[]) {
    return chainOf(true, rows);
  }
  function chainOf(inFront: boolean, rows: readonly (readonly [command: string, file?: string])[]) {
    const table = new Map<number, ProcessEntry>([
      [1000, { pid: 1000, ppid: 999, command: "omega", inFront }],
    ]);
    rows.forEach(([command], index) =>
      table.set(999 - index, {
        pid: 999 - index,
        ppid: index === rows.length - 1 ? 0 : 998 - index,
        command,
      }),
    );
    const chain = processAncestry(
      1000,
      (pid) => table.get(pid),
      "linux",
      (pid) => rows[999 - pid]?.[1],
    );
    return {
      chain: chain?.map((entry) => entry.command),
      refused: omegaToolCallContext({}, chain) !== undefined,
    };
  }
  const SHELL = ["-zsh", "zsh"] as const;

  it("leaves out Volta's shim and a compiled omega that shows its arguments", () => {
    for (const row of [
      ["omega chat --trust-directory trusted", "volta-shim"],
      ["omega", "volta-shim"],
      ["/opt/tools/bin/omega chat --trust-directory trusted", "omega"],
      ["omega permissions trust-directory trusted", "company-tools"],
    ] as const)
      expect(above(row, SHELL), row[0]).toEqual({ chain: ["-zsh"], refused: false });
    // Behind a proxy Omega's launcher waits between the two; and one starter may start another.
    expect(above(["omega-launcher", "node"], ["omega", "volta-shim"], SHELL).refused).toBe(false);
    expect(above(["omega chat", "omega"], ["omega chat", "volta-shim"], SHELL).refused).toBe(false);
  });

  it("keeps every program that may be Omega itself", () => {
    for (const row of [
      ["omega", "node"],
      ["omega", "node (deleted)"], // Node was updated while the chat was open
      ["omega /usr/lib/node_modules/@future-agi/omega", "node"],
      ["omega chat", "node"],
      ["omega chat", "node-22"],
      ["omega chat", "bun"],
      ["omega", "omega"], // compiled, and it shows no arguments
      ["omega /opt/omega", "omega"],
      ["omega chat"], // its file cannot be read
      ["omega", "volta-shim2"],
    ] as const)
      expect(above(row, SHELL).refused, row.join(" from ")).toBe(true);
  });

  it("leaves out nothing where nobody types: in the background, or without a terminal", () => {
    expect(
      chainOf(false, [
        ["omega chat", "volta-shim"],
        ["sh -c sleep 2; omega chat", "dash"],
      ]),
    ).toEqual({
      chain: ["omega chat", "sh -c sleep 2; omega chat"],
      refused: true,
    });
  });

  it("goes on to the processes above a starter, and leaves out only what started this very Omega", () => {
    const shim = ["omega chat", "volta-shim"] as const;
    expect(above(shim, ["omega", "node"], SHELL)).toEqual({
      chain: ["omega", "-zsh"],
      refused: true,
    });
    expect(above(shim, ["bash -c ./run.sh", "bash"], ["omega", "node"], shim, SHELL).refused).toBe(
      true,
    );
    expect(above(shim, ["bwrap --ro-bind / / bash", "bwrap"], SHELL).refused).toBe(true);
    expect(above(["bash", "bash"], shim, SHELL).chain).toEqual(["bash", "omega chat", "-zsh"]);
  });
});

const cli = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const STARTED_BY_OMEGA = /^an Omega process started it \(pid \d+: (?:node )?omega\)$/;
/** Whether this test process itself runs under an Omega (then nobody typed anything here). */
const underOmega = omegaToolCallContext(process.env, processAncestry()) !== undefined;

/**
 * The answer in what a command printed. script(1) of macOS shows the end of its input as "^D" with two backspaces, right before the
 * first line.
 */
function answerIn(output: string, platform: NodeJS.Platform = process.platform): string | undefined {
  const lines = output.split(/\r?\n/);
  const read = platform === "darwin" ? lines.map((line) => line.replace(/^\^D[\b]{2}/u, "")) : lines;
  return read.find((line) => line.startsWith('"'));
}

it("the answer is read behind the sign that script(1) of macOS prints, as it is and nowhere else", () => {
  const [none, refused] = ['"none"', '"an Omega process started it (pid 7: omega)"'];
  expect(answerIn(`^D\b\b${none}\r\n`, "darwin")).toBe(none);
  expect(answerIn(`^D\b\b${refused}\r\n`, "darwin")).toBe(refused); // a wrong answer stays a wrong one
  for (const other of [`^D${none}`, `x^D\b\b${none}`, `^D\b\b^D\b\b${none}`, `^D\b\bError: ${none}`])
    expect(answerIn(other, "darwin"), JSON.stringify(other)).toBeUndefined();
  expect(answerIn(`^D\b\b${none}`, "linux")).toBeUndefined();
  expect(answerIn(`a line\n${none}\n`, "linux")).toBe(none);
});

/** The small Omega: `run <program> <args>` runs a command as a tool would; anything else prints the answer of the check. */
const OMEGA = [
  'import { spawnSync } from "node:child_process";',
  'process.title = "omega";',
  "const args = process.argv.slice(2);",
  'if (args[0] === "run") process.exit(spawnSync(args[1], args.slice(2), { stdio: "inherit" }).status ?? 1);',
  `const { omegaToolCallContext, processAncestry } = await import(${JSON.stringify(pathToFileURL(path.join(cli, "dist/chat/tool-call-ancestry.js")).href)});`,
  'process.stdout.write(`${JSON.stringify(omegaToolCallContext(process.env, processAncestry()) ?? "none")}\\n`);',
  "",
].join("\n");

describe.skipIf(onWindows)("with real processes", () => {
  let root: string;
  let omega: string;
  /** The words that start the small Omega through each starter. bash ends with its last command, so it waits here. */
  const starters: Record<string, readonly string[]> = {};
  /** The same as a script's text, and that script at a terminal of its own, as somebody types it. */
  const line = (words: readonly string[]) =>
    words.map((word) => `'${word.replaceAll("'", "'\\''")}'`).join(" ");
  // Node's pipe to a child is a socket, which the script of macOS refuses as its input; `cat` gives it a real pipe.
  const atTerminal = (words: readonly string[]) =>
    process.platform === "darwin"
      ? ["sh", "-c", 'cat /dev/null | script -q /dev/null "$@"', "sh", ...words]
      : ["script", "-q", "-e", "-c", line(words), "/dev/null"];
  const node = `'${process.execPath}'`;

  beforeAll(() => {
    root = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-starter-")));
    omega = path.join(root, "omega.mjs");
    writeFileSync(omega, OMEGA);
    for (const dir of ["compiled", "script"]) mkdirSync(path.join(root, dir));
    const bash = realpathSync(
      spawnSync("bash", ["-c", "command -v bash"], { encoding: "utf8" }).stdout.trim(),
    );
    symlinkSync(bash, path.join(root, "compiled/omega"));
    starters["a company's compiled omega"] = [
      path.join(root, "compiled/omega"),
      "-c",
      `${node} '${omega}'; exit $?`,
    ];
    const script = path.join(root, "script/omega");
    writeFileSync(
      script,
      `process.exit(require("node:child_process").spawnSync(process.execPath, [${JSON.stringify(omega)}], { stdio: "inherit" }).status);\n`,
    );
    starters["a company's omega in Node"] = [process.execPath, script];
    const shim = path.join(root, "volta-shim");
    if (process.platform === "linux") {
      copyFileSync(bash, shim);
      chmodSync(shim, 0o755);
    } else {
      // macOS may refuse to run a copy of its own bash, so a small program is built there. It reads no input.
      const starts = `execl(${JSON.stringify(process.execPath)}, "node", ${JSON.stringify(omega)}, (char *)0)`;
      const source = `#include <unistd.h>\n#include <sys/wait.h>\nint main(void) { int end = 0; if (fork() == 0) { ${starts}; _exit(127); } wait(&end); return WEXITSTATUS(end); }\n`;
      writeFileSync(`${shim}.c`, source);
      expect(spawnSync("cc", ["-o", shim, `${shim}.c`], { encoding: "utf8" })).toMatchObject({
        status: 0,
      });
    }
    writeFileSync(path.join(root, "typed"), `${node} '${omega}'\nexit $?\n`);
    // Without arguments, as plain \`omega\`: the shim shows \`omega\` and nothing else. The words come from its input.
    starters["Volta's shim"] = [
      "bash",
      "-c",
      `(exec -a omega '${root}/volta-shim' < '${root}/typed'); exit $?`,
    ];
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  function outputOf([program, ...args]: readonly string[]): string {
    const env: NodeJS.ProcessEnv = { ...process.env };
    for (const name of ["OMEGA_TOOL_CALL", "NODE_OPTIONS"]) delete env[name];
    const result = spawnSync(program!, args, { cwd: root, env, encoding: "utf8", timeout: 20_000 });
    return `${result.stdout}${result.stderr}`;
  }
  function answerOf(words: readonly string[], output = outputOf(words)): string {
    const answer = answerIn(output);
    expect(answer, output).toBeDefined();
    return JSON.parse(answer!) as string;
  }

  describe.each(["a company's compiled omega", "a company's omega in Node", "Volta's shim"])(
    "%s",
    (name) => {
      it.skipIf(underOmega)(
        "a command the person typed at a terminal is not taken for a tool call",
        () => {
          expect(answerOf(atTerminal(starters[name]!))).toBe("none");
        },
      );

      it("a command an Omega runs is: directly, through a script, or with a terminal of its own", () => {
        const run = [process.execPath, omega, "run"];
        writeFileSync(path.join(root, "again.sh"), `${line(starters[name]!)}\nexit $?\n`);
        for (const way of [
          starters[name]!,
          ["bash", "again.sh"],
          atTerminal(starters[name]!),
          atTerminal(["bash", "again.sh"]),
        ])
          expect(answerOf([...run, ...way]), way.join(" ")).toMatch(STARTED_BY_OMEGA);
      });

      it("and one it leaves behind in the background, with no Omega above it any more", () => {
        const answer = path.join(root, "left-behind");
        rmSync(answer, { force: true });
        const left = `( (sleep 0.5; ${line(starters[name]!)} > left-behind.part 2>&1; mv left-behind.part left-behind) & )`;
        outputOf([
          process.execPath,
          omega,
          "run",
          "bash",
          "-c",
          `${left}; until [ -e left-behind ]; do sleep 0.1; done`,
        ]);
        expect(answerOf([], readFileSync(answer, "utf8"))).toMatch(STARTED_BY_OMEGA);
      });
    },
  );

  it("an Omega above is found when the starter is a renamed copy or takes another name", () => {
    const run = [process.execPath, omega, "run"];
    symlinkSync(process.execPath, path.join(root, "volta-node"));
    expect(answerOf([...run, "bash", "-c", `exec -a volta-shim ${node} '${omega}'`])).toMatch(
      STARTED_BY_OMEGA,
    );
    expect(answerOf([...run, path.join(root, "volta-node"), omega])).toMatch(STARTED_BY_OMEGA);
  });

  it("an installed Omega that shows its command line, as before 1.5, is an Omega: its `omega` leads to omega.mjs", () => {
    mkdirSync(path.join(root, "old"));
    writeFileSync(
      path.join(root, "old/omega.mjs"),
      OMEGA.replace('process.title = "omega";\n', ""),
    );
    symlinkSync("omega.mjs", path.join(root, "old/omega"));
    const typed = atTerminal([
      process.execPath,
      path.join(root, "old/omega"),
      "run",
      process.execPath,
      omega,
    ]);
    expect(answerOf(typed)).toMatch(STARTED_BY_OMEGA);
  });
});
