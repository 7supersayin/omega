import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { TOKENS } from "./theme-tokens.js";

/**
 * A chat that is ended hard while the rest of it still loads. The shell is this test's own, in a terminal that answers as real ones do: it
 * has to have its window back, with its own background, its cursor and its first screen.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.resolve(here, "../../../dist/index.js");
const BRIDGE = path.resolve(here, "../../../scripts/tui-e2e/pty_bridge.py");
const scratch = mkdtempSync(path.join(tmpdir(), "omega-own-ground-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
const open: ChildProcessWithoutNullStreams[] = [];
afterEach(() => {
  for (const child of open.splice(0)) child.stdin.end();
});

const PROMPT = "READY> ";
const ASKED =
  /\u001b\]11;(#[0-9a-f]{6}|\?)(?:\u0007|\u001b\\)|(\u001b\]111)|(\u001b\[c)|(\u001b\[6n)/gu;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe.skipIf(process.platform === "win32")(
  "a chat that is ended hard on its first screen",
  () => {
    it("leaves the shell its window as it was", async () => {
      const work = path.join(scratch, "shop");
      mkdirSync(work);
      const pidFile = path.join(scratch, "pid");
      const starter = path.join(scratch, "omega.sh");
      writeFileSync(
        starter,
        `echo $$ > '${pidFile}'\nexec '${process.execPath}' '${CLI}' chat --fullscreen --backend gateway --model stub-model\n`,
      );
      const env = {
        PATH: [path.dirname(process.execPath), "/usr/bin", "/bin"].join(path.delimiter),
        HOME: scratch,
        TERM: "xterm-256color",
        COLORTERM: "truecolor",
        LANG: "C.UTF-8",
        PS1: PROMPT,
        OMEGA_TELEMETRY: "0",
        DO_NOT_TRACK: "1",
        OMEGA_NO_UPDATE_CHECK: "1",
        OMEGA_MODEL_BASE_URL: "http://127.0.0.1:9/v1",
        OMEGA_MODEL_API_KEY: "stub-key-not-a-credential",
      };
      const shell = spawn(
        "python3",
        ["-I", BRIDGE, "100", "32", "--", "/bin/bash", "--noprofile", "--norc", "-i"],
        { cwd: work, env },
      );
      open.push(shell);
      shell.stderr.resume();
      let [written, read, background] = ["", 0, "#1e1e1e"];
      const say = (answer: string): void => void shell.stdin.write(answer);
      shell.stdout.on("data", (chunk: Buffer) => {
        written += chunk.toString("utf8");
        ASKED.lastIndex = read;
        for (let found = ASKED.exec(written); found !== null; found = ASKED.exec(written)) {
          read = ASKED.lastIndex;
          const [, colour, reset, closing, place] = found;
          if (colour === "?")
            say(
              `\u001b]11;rgb:${[1, 3, 5].map((at) => background.slice(at, at + 2).repeat(2)).join("/")}\u001b\\`,
            );
          else if (colour !== undefined) background = colour;
          else if (reset !== undefined) background = "#1e1e1e";
          else if (closing !== undefined) say("\u001b[?62;22c");
          else if (place !== undefined) say("\u001b[3;5R");
        }
      });
      const until = async (isTrue: () => boolean, what: string): Promise<void> => {
        const end = Date.now() + 40_000;
        while (!isTrue()) {
          if (Date.now() > end)
            throw new Error(`${what} did not come:\n${JSON.stringify(written)}`);
          await wait(2);
        }
      };
      await until(() => written.includes(PROMPT), "the prompt");
      shell.stdin.write(`/bin/sh '${starter}'\r`);
      await until(() => written.includes("What should we do"), "the first picture");
      await wait(30);
      expect(background).toBe(TOKENS.page.dark);
      const from = written.length;
      process.kill(Number(readFileSync(pidFile, "utf8")), "SIGKILL");
      await until(
        () => written.includes(PROMPT, from) && written.includes("\u001b[?1049l", from),
        "the shell on its own screen",
      );
      expect(background).toBe("#1e1e1e");
      const after = written.slice(from);
      for (const order of ["\u001b[?25h", "\u001b[?2004l", "\u001b[?1002l", "\u001b]112"])
        expect(after).toContain(order);
    }, 90_000);
  },
);
