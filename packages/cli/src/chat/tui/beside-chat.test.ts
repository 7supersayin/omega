import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createBesideChat, notRunningLine, readBeside } from "./beside-chat.js";
import { JobsForModel } from "./jobs-for-model.js";

const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});
const newFolder = (): string => {
  const made = mkdtempSync(path.join(tmpdir(), "omega-beside-"));
  folders.push(made);
  return path.join(made, "chat");
};

type Job = {
  jobId: string;
  command: string;
  commandLine: string;
  state: string;
  startedAt: string;
  pid?: number;
};
const job = (
  jobId: string,
  commandLine = "npm start",
  state = "running",
  more: Partial<Job> = {},
): Job => ({
  jobId,
  command: commandLine.split(" ")[0]!,
  commandLine,
  state,
  startedAt: `2026-12-26T08:00:0${jobId.at(-1)}.000Z`,
  ...more,
});
/** A window with one chat; `jobs` are its commands. */
function window(folder: string, jobs: Job[], told = new Set<string>()) {
  return createBesideChat({
    folder: () => folder,
    jobs: () => jobs as never,
    isTold: (id) => told.has(id),
  });
}

describe("what ran beside a chat", () => {
  it("is told in one line when it ended with the window", () => {
    const folder = newFolder();
    expect(notRunningLine(readBeside(folder))).toBeUndefined();
    const chat = window(folder, [job("job_1")]);
    chat.keep();
    chat.keep(true);
    expect(notRunningLine(readBeside(folder))).toBe("npm start is not running any more.");
    // The model has answered a message that told it so: from then on the chat itself says it.
    window(folder, []).known();
    expect(notRunningLine(readBeside(folder))).toBeUndefined();
  });

  it("names two, counts more, and cuts a long command", () => {
    const folder = newFolder();
    window(folder, [job("job_1"), job("job_2", "npm run watch")]).keep(true);
    expect(notRunningLine(readBeside(folder))).toBe(
      "npm run watch and npm start are not running any more.",
    );
    window(folder, [
      job("job_3", "a"),
      job("job_4", "b"),
      job("job_5", `node ${"x".repeat(200)}`),
    ]).keep(true);
    expect(notRunningLine(readBeside(folder))).toMatch(
      /^node x{40,}…, b and 3 more are not running any more\.$/u,
    );
  });

  it("says nothing of a command that runs in another window, or that outlived a window that was killed", () => {
    const folder = newFolder();
    window(folder, [job("job_1", "npm start", "running", { pid: process.pid })]).keep();
    expect(notRunningLine(readBeside(folder))).toBeUndefined();
    window(folder, [job("job_2", "npm start", "running", { pid: 2 ** 22 + 12_345 })]).keep();
    expect(notRunningLine(readBeside(folder))).toBe("npm start is not running any more.");
  });

  it("does not say once more that a command ended that the person has stopped", () => {
    const folder = newFolder(),
      jobs = [job("job_1")];
    const chat = window(folder, jobs);
    chat.keep();
    jobs[0]!.state = "killed";
    chat.stopped("job_1", "✓ stopped npm start");
    chat.keep(true);
    expect(readBeside(folder)).toMatchObject([{ line: "✓ stopped npm start" }]);
    expect(notRunningLine(readBeside(folder))).toBeUndefined();
  });

  it("names a command as the row at the bottom does", () => {
    const folder = newFolder();
    window(folder, [job("job_1", "while true; do npm run poll; sleep 5; done")]).keep(true);
    expect(notRunningLine(readBeside(folder))).toBe("npm run poll is not running any more.");
  });

  it("is kept for this person only, and a file that somebody else wrote does no harm", () => {
    const folder = newFolder();
    window(folder, [job("job_1")]).keep(true);
    const file = path.join(folder, "beside.json");
    if (process.platform !== "win32") {
      expect(statSync(file).mode & 0o077).toBe(0);
      expect(statSync(folder).mode & 0o077).toBe(0);
    }
    expect(JSON.parse(readFileSync(file, "utf8"))).toHaveLength(1);
    const bad = (value: unknown): void =>
      writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value));
    for (const value of [
      "{ not json",
      "",
      { a: 1 },
      [null, 1, "x", {}],
      [{ id: "a", command: "", state: "left" }],
      [{ id: "a", command: "x", state: "gone" }],
    ]) {
      bad(value);
      expect(readBeside(folder)).toEqual([]);
    }
    bad([{ id: "a", command: "npm\u001b[31m start\n❯ Yes\u202e", state: "left" }]);
    expect(notRunningLine(readBeside(folder))).not.toMatch(/[\u0000-\u001f\u202e]/u);
    rmSync(file);
    mkdirSync(file);
    expect(readBeside(folder)).toEqual([]);
    window(folder, [job("job_2")]).keep(true); // nothing is thrown
    expect(readBeside(undefined)).toEqual([]);
  });

  it.skipIf(process.platform === "win32")(
    "goes through no link that a project brings along",
    () => {
      const folder = newFolder(),
        other = newFolder();
      mkdirSync(other);
      symlinkSync(other, folder);
      window(folder, [job("job_1")]).keep(true);
      expect(readdirSync(other)).toEqual([]);
      symlinkSync("/dev/zero", path.join(other, "beside.json"));
      expect(readBeside(other)).toEqual([]);
    },
  );

  it("is told to the model with the next message, until one was answered", () => {
    const folder = newFolder();
    window(folder, [job("job_1"), job("job_2", "npm run watch", "killed")]).keep(true);
    const next = new JobsForModel(() => readBeside(folder));
    next.runsIn("s", {} as never);
    const row = next.forModel([], undefined, "s");
    expect(row).toContain(
      "- not running any more: `npm start`, it ended when this chat was closed.",
    );
    expect(row).toContain("- not running any more: `npm run watch`, it was stopped.");
    expect(next.forModel([], undefined, "s")).toBe(row); // the message was not answered
    next.delivered();
    expect(next.forModel([], undefined, "s")).toBeUndefined();
    window(folder, []).known();
    const later = new JobsForModel(() => readBeside(folder));
    later.runsIn("s", {} as never);
    expect(later.forModel([], undefined, "s")).toBeUndefined();
  });

  it("goes with a deleted chat: nothing of it is written again, not when the window is closed either", () => {
    const folder = newFolder(),
      jobs = [job("job_1", "node server.js --api-key [redacted]")];
    window(folder, [job("job_0", "npm run earlier", "exited")]).keep(true);
    const here = window(folder, jobs);
    here.keep();
    const note = new JobsForModel(() => readBeside(folder));
    note.runsIn("s", {} as never);
    expect(note.forModel([], undefined, "s")).toContain("npm run earlier");
    here.forget();
    rmSync(folder, { recursive: true });
    here.stopped("job_1", "✓ stopped node server.js");
    here.known();
    here.keep(true);
    expect(existsSync(folder)).toBe(false);
    expect(note.forModel([], undefined, "s")).toBeUndefined();
    jobs.push(job("job_2", "npm run watch"));
    here.keep();
    expect(readBeside(folder).map(({ command }) => command)).toEqual(["npm run watch"]);
  });

  it("goes with a chat that another window deleted", () => {
    const folder = newFolder(),
      here = window(folder, [job("job_1")]);
    here.keep();
    rmSync(folder, { recursive: true });
    here.keep();
    here.keep(true);
    expect(existsSync(folder)).toBe(false);
  });

  it("does not call a command of this window ended that runs, when the chat is opened again in it", () => {
    const folder = newFolder(),
      server = job("job_1");
    window(folder, [server]).keep();
    const note = new JobsForModel(() => readBeside(folder));
    note.runsIn("s", {} as never);
    const running = { ...server, startedAt: new Date(Date.now() + 5).toISOString() };
    window(folder, [running]).keep();
    expect(note.forModel([running] as never, undefined, "s")).toMatch(/running now: `npm start`/u);
  });
});
