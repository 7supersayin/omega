import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, describe, expect, it } from "vitest";

/**
 * Omega in a shell on a slow line. The terminal here is this test: it answers what it is asked, but so long after the question. Omega
 * ends before the answers are in, and none of them may stand behind the prompt as if it had been typed.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.resolve(here, "../dist/index.js");
const BRIDGE = path.resolve(here, "../scripts/tui-e2e/pty_bridge.py");
const scratch = mkdtempSync(path.join(tmpdir(), "omega-late-answers-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const PROMPT = "READY> ";
const LATE_MS = 120;
const QUESTION = /\u001b\[6n|\u001b\[c|\u001b\]11;\?(?:\u0007|\u001b\\)/gu;
const answerTo = (question: string): string => {
  if (question === "\u001b[6n") return "\u001b[3;5R";
  return question === "\u001b[c" ? "\u001b[?62;22c" : "\u001b]11;rgb:1c1c/1c1c/1c1c\u0007";
};

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const open: ChildProcessWithoutNullStreams[] = [];
afterEach(() => {
  for (const child of open.splice(0)) child.stdin.end();
});

/** Starts Omega at a prompt and ends it so long after its first question. Gives what the shell has then. */
async function leave(options: {
  /** What stands behind `omega`; nothing is the start that waits for no answer. */
  readonly args?: string;
  /** Started by another program that ends as usual and says then how the terminal is: only behind a job that a signal ended does a shell repair it. */
  readonly isInside?: boolean;
  readonly afterMs: number;
  readonly lateMs?: number;
  readonly end: (type: (keys: string) => void, omega: number) => void;
}) {
  const home = mkdtempSync(path.join(scratch, "home-"));
  const work = path.join(home, "shop");
  mkdirSync(work);
  const pidFile = path.join(home, "pid");
  const starter = path.join(home, "omega.sh");
  const start = `echo $$ > "${pidFile}"; exec "${process.execPath}" "${CLI}" ${options.args ?? ""}`;
  writeFileSync(
    starter,
    options.isInside === true ? `/bin/sh -c '${start}'\n/bin/stty -a\n` : `${start}\n`,
  );
  const env = {
    PATH: [path.dirname(process.execPath), "/usr/bin", "/bin"].join(path.delimiter),
    HOME: home,
    TERM: "xterm-256color",
    LANG: "C.UTF-8",
    PS1: PROMPT,
    OMEGA_TELEMETRY: "0",
    DO_NOT_TRACK: "1",
    OMEGA_NO_UPDATE_CHECK: "1",
    OLLAMA_HOST: "http://127.0.0.1:9",
  };
  const bash = ["/bin/bash", "--noprofile", "--norc", "-i"];
  const shell = spawn("python3", ["-I", BRIDGE, "100", "40", "--", ...bash], { cwd: work, env });
  open.push(shell);
  shell.stderr.resume();
  const type = (keys: string): void => void shell.stdin.write(keys);
  let written = "";
  let answered = 0;
  shell.stdout.on("data", (chunk: Buffer) => {
    written += chunk.toString("utf8");
    const all = [...written.matchAll(QUESTION)];
    for (const [question] of all.slice(answered)) {
      setTimeout(() => type(answerTo(question)), options.lateMs ?? LATE_MS);
    }
    answered = all.length;
  });
  const until = async (isTrue: () => boolean, what: string): Promise<void> => {
    const end = Date.now() + 40_000;
    while (!isTrue()) {
      if (Date.now() > end) throw new Error(`${what} did not come:\n${JSON.stringify(written)}`);
      await wait(2);
    }
  };
  await until(() => written.includes(PROMPT), "the prompt");
  type(`/bin/sh '${starter}'\r`);
  await until(() => answered > 0, "a question");
  await wait(options.afterMs);
  const from = written.length;
  const endedAt = performance.now();
  options.end(type, Number(readFileSync(pidFile, "utf8")));
  await until(() => written.includes(PROMPT, from), "the prompt after it");
  const tookMs = performance.now() - endedAt;
  await wait(300 + LATE_MS);
  return {
    said: written.slice(from),
    behindPrompt: written.slice(written.lastIndexOf(PROMPT) + PROMPT.length),
    tookMs,
  };
}

/** A program that holds a service, and paste marks when it is told to, and gets this signal while the terminal owes an answer. */
async function endedBy(signal: NodeJS.Signals, holdsMarks: boolean): Promise<string> {
  const built = (file: string): string => JSON.stringify(path.resolve(here, file));
  const program = `
    import { writeSync } from "node:fs";
    const say = (text) => writeSync(1, "[" + text + "]");
    const { answersDue } = await import(${built("../dist/chat/tui/late-answers.js")});
    const { holdPasteMarks } = await import(${built("../dist/terminal-paste-marks.js")});
    const { holdUntilProcessEnds } = await import(${built("../../core/dist/harness-os/sandbox/service-process-groups.js")});
    if (${holdsMarks}) holdPasteMarks(process.stdout);
    holdUntilProcessEnds(() => say("service ended"));
    answersDue();
    setTimeout(() => { say("goes on"); process.exit(7); }, 3_000);
    process.kill(process.pid, "${signal}");`;
  const node = [process.execPath, "--input-type=module", "-e", program];
  const child = spawn("python3", ["-I", BRIDGE, "80", "24", "--", ...node], { cwd: scratch });
  open.push(child);
  let written = "";
  child.stdout.on("data", (chunk: Buffer) => (written += chunk.toString("utf8")));
  child.stderr.on("data", (chunk: Buffer) => (written += chunk.toString("utf8")));
  await new Promise((resolve) => child.on("close", resolve));
  return written.replace(/\u001b\[\?2004[hl]/gu, "").trim();
}

describe.skipIf(process.platform === "win32")("a signal while the terminal owes an answer", () => {
  it.each([
    ["SIGTERM", 15, false],
    ["SIGINT", 2, false],
    ["SIGHUP", 1, false],
    ["SIGTERM", 15, true],
    ["SIGINT", 2, true],
  ] as const)(
    "%s (%d) ends the program and what it has started, with paste marks: %s",
    async (signal, code, holdsMarks) => {
      expect(await endedBy(signal, holdsMarks)).toBe(`[service ended]EXIT ${code}`);
    },
    30_000,
  );
});

describe.skipIf(process.platform === "win32")("leaving before a slow terminal has answered", () => {
  it.each([0, 50, 100])(
    "with Ctrl-C %d ms after the first question leaves nothing at the prompt",
    async (afterMs) => {
      const { behindPrompt } = await leave({ afterMs, end: (type) => type("\u0003") });
      expect(behindPrompt).toBe("");
    },
    90_000,
  );

  // The chat is still loading then, and Node hands a signal over late. It has to end the program all the same.
  it.each([
    ["SIGTERM", 5],
    ["SIGTERM", 60],
    ["SIGTERM", 150],
    ["SIGHUP", 30],
    ["SIGINT", 60],
  ] as const)(
    "with %s %d ms after the first question leaves nothing at the prompt",
    async (signal, afterMs) => {
      const { behindPrompt } = await leave({
        afterMs,
        end: (_type, omega) => process.kill(omega, signal),
      });
      expect(behindPrompt).toBe("");
    },
    90_000,
  );

  // A start with such options waits for the answers itself, before there is a screen.
  it.each(["Ctrl-C", "SIGTERM"])(
    "with %s in the start that waits leaves nothing at the prompt",
    async (way) => {
      const { behindPrompt } = await leave({
        args: "chat --backend echo --model echo --trust-directory trusted",
        afterMs: 30,
        end: (type, omega) =>
          way === "Ctrl-C" ? type("\u0003") : void process.kill(omega, "SIGTERM"),
      });
      expect(behindPrompt).toBe("");
    },
    90_000,
  );

  it.each([
    ["Ctrl-C", LATE_MS],
    ["SIGTERM", LATE_MS],
    ["SIGTERM", 0], // Ctrl-C would end the program around it as well then
  ])(
    "with %s the terminal writes again what is typed, when it answers %d ms late",
    async (way, lateMs) => {
      const { said, behindPrompt } = await leave({
        isInside: true,
        lateMs,
        afterMs: 30,
        end: (type, omega) =>
          way === "Ctrl-C" ? type("\u0003") : void process.kill(omega, "SIGTERM"),
      });
      expect(behindPrompt).toBe("");
      expect(/(?<=[\s;])-?(?:echo|icanon)(?=[\s;])/gu[Symbol.match](said)?.sort()).toEqual([
        "echo",
        "icanon",
      ]);
    },
    90_000,
  );

  it("does not wait for a terminal that never answers", async () => {
    const { tookMs } = await leave({
      afterMs: 30,
      lateMs: 3_600_000,
      end: (type) => type("\u0003"),
    });
    // Omega waits 200 ms at the most; on a busy machine the first screen's code has to load before Ctrl+C is heard.
    expect(tookMs).toBeLessThan(5_000);
  }, 90_000);
});
