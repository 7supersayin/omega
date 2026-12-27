// What `/restart` leaves behind of the children of the program before. Real processes: Node, sh and cat.
import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { mkdir, open, rmdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { transformSync } from "esbuild";
import { afterEach, describe, expect, it, vi } from "vitest";
import { markBinOwnsProcess } from "../bin-process.js";
import {
  chatRelaunchUnderWay,
  requestChatRelaunch,
  runChatRelaunch,
  takeChatRelaunch,
} from "./chat-relaunch.js";
import { endChildren } from "./own-children.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
/** Also true for one that has ended and that nobody has taken note of. */
const isThere = (pid: number | undefined): boolean => {
  try {
    return process.kill(pid!, 0);
  } catch {
    return false;
  }
};
const DEAF = "trap '' TERM; while :; do sleep 0.1; done";

it("whoever asks for the next chat second waits for the same one", async () => {
  expect(chatRelaunchUnderWay()).toBeUndefined();
  const spawn = vi.fn(() => ({ status: 3 }));
  const first = runChatRelaunch({ args: [], cwd: "/b" }, { env: {}, spawn: spawn as never });
  expect(chatRelaunchUnderWay()).toBe(first);
  expect(await first).toBe(3);
});

it("a signal that comes while the chat makes room ends it, and no next one starts", async () => {
  markBinOwnsProcess();
  requestChatRelaunch({ args: [], cwd: tmpdir(), command: fileURLToPath(import.meta.url) });
  const next = runChatRelaunch(takeChatRelaunch()!);
  process.emit("SIGTERM", "SIGTERM");
  expect(await next).toBe(143);
});

describe.skipIf(process.platform === "win32")("the children of a chat that starts again", () => {
  it("end with their input, or are ended, and what outlives the chat on purpose stays", async () => {
    const server = spawn("cat");
    const helper = spawn("true");
    const deaf = spawn("sh", ["-c", DEAF]);
    const update = spawn("sleep", ["30"], { stdio: "ignore", detached: true });
    const missing = spawn("/no/such/program");
    missing.on("error", () => undefined);
    await endChildren(300);
    expect([server, helper, deaf].map((child) => isThere(child.pid))).toEqual([
      false,
      false,
      false,
    ]);
    expect([server.exitCode, deaf.signalCode]).toEqual([0, "SIGKILL"]);
    expect(isThere(update.pid)).toBe(true);
    const begin = performance.now();
    await endChildren(5_000); // it does not wait for the update
    expect(performance.now() - begin).toBeLessThan(1_000);
    update.kill("SIGKILL");
  });

  it("a save that is under way ends first", async () => {
    const root = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-save-")));
    roots.push(root);
    const lock = path.join(root, "lock");
    let saves = 0;
    const save = async (): Promise<void> => {
      for (; saves < 40; saves += 1) {
        await mkdir(lock);
        await writeFile(path.join(root, "chat.json"), String(saves));
        const file = await open(path.join(root, "chat.json"));
        await file.close();
        await rmdir(lock);
      }
    };
    const saving = save();
    await endChildren(5_000);
    expect([saves, existsSync(lock)]).toEqual([40, false]);
    await saving;
  });

  it("leave nothing dead below the chat after ten restarts", () => {
    const root = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-children-")));
    roots.push(root);
    const source = readFileSync(fileURLToPath(new URL("own-children.ts", import.meta.url)), "utf8");
    writeFileSync(
      path.join(root, "own-children.mjs"),
      transformSync(source, { loader: "ts" }).code,
    );
    // Each round starts what a chat has: helpers that have just ended or still work, a server, one that is deaf.
    const file = path.join(root, "chat.mjs");
    writeFileSync(
      file,
      `import { endChildren } from "./own-children.mjs";
      import { spawn, spawnSync } from "node:child_process";
      const [round, ends] = process.argv.slice(2);
      const dead = () => spawnSync("ps", ["-A", "-o", "ppid=,stat="], { encoding: "utf8" }).stdout.split("\\n")
        .filter((line) => new RegExp("^ *" + process.pid + " +Z").test(line)).length;
      if (round === "10") {
        await new Promise((done) => setTimeout(done, 300));
        console.log(dead());
        process.exit(0);
      }
      spawn("true");
      spawn("sleep", ["0.05"]);
      const server = spawn("cat");
      if (round === "3") spawn("sh", ["-c", ${JSON.stringify(DEAF)}]);
      await new Promise((done) => server.once("spawn", done));
      if (ends === "yes") await endChildren(200);
      process.execve(process.execPath, [process.execPath, ${JSON.stringify(file)}, String(Number(round) + 1), ends]);`,
    );
    const deadAfterTen = (ends: "yes" | "no"): number =>
      Number(
        spawnSync(process.execPath, [file, "0", ends], { encoding: "utf8", timeout: 60_000 })
          .stdout,
      );
    expect(deadAfterTen("yes")).toBe(0);
    expect(deadAfterTen("no")).toBeGreaterThanOrEqual(30); // what this is for
  }, 60_000);
});
