/** `delegate_to_society` as the chat calls it, in a real git repository: the agents that write work in worktrees of their own. */
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { JsonObject } from "@omega/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { backgroundWorktreesOf } from "./background-worktrees.js";
import { chatIn, looks, type Step, write, writer } from "./writing-team.test-helper.js";

// A busy machine takes its time for so many git processes.
vi.setConfig({ testTimeout: 90_000, hookTimeout: 30_000 });

let folder: string;
const git = (...args: string[]): string =>
  execFileSync("git", ["-C", folder, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
const branches = (): string[] =>
  git("for-each-ref", "--format=%(refname:short)", "refs/heads/omega/chat/")
    .split("\n")
    .filter(Boolean);
const shell = (command: string): Step => ({ name: "shell", arguments: { command } });
const read = (file: string): string => readFileSync(path.join(folder, file), "utf8");

beforeEach(() => {
  folder = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-writing-worktrees-")));
  mkdirSync(path.join(folder, "src"));
  writeFileSync(path.join(folder, "src/main.js"), "main\n");
  writeFileSync(path.join(folder, ".gitignore"), ".omega\n");
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Person");
  git("config", "user.email", "person@example.invalid");
  git("add", "-A");
  git("commit", "-qm", "first");
});
afterEach(() => {
  rmSync(backgroundWorktreesOf(folder), { recursive: true, force: true });
  rmSync(folder, { recursive: true, force: true });
});

describe("agents that write in a git repository", () => {
  it("each have a worktree with commands, and their files come into the folder after one question", async () => {
    const chat = chatIn(folder, {
      steps: (part) => [write(`src/${part}.js`, `${part}\n`), shell("pwd && ls src")],
    });
    const answer = await chat.call([writer("a"), writer("b"), looks]);
    expect(answer).toMatchObject({
      ok: true,
      files: { madeByAgents: 2, inTheFolder: 2 },
      worktrees: { merged: 2 },
    });
    expect([read("src/a.js"), read("src/b.js"), read("src/main.js")]).toEqual([
      "a\n",
      "b\n",
      "main\n",
    ]);
    expect(chat.cards.filter(({ kind }) => kind === "file_edit")).toHaveLength(1);
    // Each command ran in a worktree of its own, where the file of the other is not.
    const ran = chat.results.filter((one) => one.includes("omega-chat-worktrees"));
    expect(ran).toHaveLength(2);
    expect(ran.filter((one) => one.includes("a.js") && one.includes("b.js"))).toEqual([]);
    expect(branches()).toEqual([]);
    expect(git("worktree", "list").split("\n")).toHaveLength(1);
    expect(git("status", "--porcelain").split("\n").sort()).toEqual(["?? src/a.js", "?? src/b.js"]);
  });

  it("keep their work on a branch when the person does not take it", async () => {
    const chat = chatIn(folder, { answers: ({ kind }) => kind !== "file_edit" });
    const answer = await chat.call([writer("a"), writer("b")]);
    expect(answer).toMatchObject({ files: { inTheFolder: 0 } });
    expect(git("status", "--porcelain")).toBe("");
    const { allOn } = answer["worktrees"] as { readonly allOn: string };
    expect(branches()).toEqual([allOn]);
    expect(git("show", `${allOn}:src/a.js`)).toBe("// src/a.js");
  });

  it("do not bring in what a command left outside of the files of its part", async () => {
    const chat = chatIn(folder, {
      steps: (part) => [write(`src/${part}.js`), shell(`echo ${part} > shared.lock`)],
    });
    const answer = await chat.call([writer("a"), writer("b")]);
    expect(answer).toMatchObject({ ok: true, files: { inTheFolder: 2 } });
    expect(existsSync(path.join(folder, "shared.lock"))).toBe(false);
    expect(
      (answer["worktrees"] as { leftOut: JsonObject[] }).leftOut.map((one) => one["paths"]),
    ).toEqual([["shared.lock"], ["shared.lock"]]);
  });

  it("name the part whose file the person has changed meanwhile, and leave that file as it is", async () => {
    let isChanged = false;
    const chat = chatIn(folder, {
      steps: (part) => [write(part === "a" ? "src/main.js" : "src/b.js", `${part}\n`)],
      level: () => {
        if (!isChanged && branches().length === 2) {
          isChanged = true;
          writeFileSync(path.join(folder, "src/main.js"), "the person\n");
        }
        return "auto-edit";
      },
    });
    const answer = await chat.call([writer("a", { scope: ["src/main.js"] }), writer("b")]);
    expect(isChanged).toBe(true);
    expect(read("src/main.js")).toBe("the person\n");
    expect(read("src/b.js")).toBe("b\n");
    expect(answer["ok"]).toBe(false);
    expect(JSON.stringify(answer)).toContain("src/main.js");
    // What the agent wrote is still there.
    expect(branches().some((branch) => git("show", `${branch}:src/main.js`) === "a")).toBe(true);
  });

  it("may name the same file, and come together where they changed other lines of it", async () => {
    const text = (change: Record<number, string>): string =>
      `${Array.from({ length: 20 }, (_, at) => change[at] ?? `line ${at}`).join("\n")}\n`;
    writeFileSync(path.join(folder, "src/main.js"), text({}));
    git("commit", "-qam", "lines");
    const both = { scope: ["src/main.js"] };
    const apart = chatIn(folder, {
      steps: (part) => [write("src/main.js", text(part === "a" ? { 2: "a" } : { 17: "b" }))],
    });
    expect(await apart.call([writer("a", both), writer("b", both)])).toMatchObject({
      ok: true,
      worktrees: { merged: 2 },
    });
    expect(read("src/main.js")).toBe(text({ 2: "a", 17: "b" }));

    const clash = chatIn(folder, { steps: (part) => [write("src/main.js", text({ 9: part }))] });
    const answer = await clash.call([writer("a", both), writer("b", both)]);
    expect(answer).toMatchObject({
      ok: false,
      worktrees: { merged: 0, conflicts: [{ files: ["src/main.js"], parts: ["a", "b"] }] },
    });
    expect(answer["next"]).toContain("git show <branch>:<file>");
    expect(read("src/main.js")).toBe(text({ 2: "a", 17: "b" }));
    const { kept } = answer["worktrees"] as { kept: { part: string; branch: string }[] };
    for (const { part, branch } of kept)
      expect(git("show", `${branch}:src/main.js`)).toContain(`\n${part}\n`);
    expect((answer["parts"] as JsonObject)["notDone"]).toHaveLength(2);
  });

  it("get more of them while they work, each with a worktree of its own", async () => {
    const children = Array.from({ length: 6 }, (_, at) => ({
      id: `more-${at}`,
      goal: `Write more-${at}`,
      files: [`src/more-${at}.js`],
    }));
    let joins: ReturnType<typeof chat.join> | undefined;
    const chat = chatIn(folder, {
      steps: async (part) => {
        // One of the two works until the others have come.
        if (part === "b")
          await (joins ??= chat.join([...children, { goal: "Look at the others" }], { atOnce: 4 }));
        return [write(`src/${part}.js`, `${part}\n`)];
      },
    });
    const answer = await chat.call([writer("a"), writer("b")]);
    expect(await joins).toEqual({
      ok: true,
      ids: [...children.map(({ id }) => id), expect.any(String)],
    });
    expect(answer).toMatchObject({
      files: { inTheFolder: 8 },
      worktrees: { merged: 8 },
      parts: { asked: 9 },
    });
    for (const { id } of children) expect(read(`src/${id}.js`)).toBe(`${id}\n`);
    expect(await chat.join(children)).toEqual({ ok: false, reason: "no swarm is running" });
  });

  it("are asked about as the chat is for commands, and never for a message between them", async () => {
    const chat = chatIn(folder, {
      steps: (part) => [
        { name: "send_message", arguments: { to: "all", message: `${part} exports ${part}()` } },
        { name: "read_messages", arguments: {} },
        write(`src/${part}.js`),
        shell("ls src"),
        shell(`touch built-${part}`),
      ],
    });
    expect(await chat.call([writer("a"), writer("b")])).toMatchObject({ ok: true });
    expect([...chat.offered]).toEqual(expect.arrayContaining(["send_message", "read_messages"]));
    const asked = chat.cards.map(
      ({ kind, tool, command }) => `${kind ?? "command"}: ${tool ?? ""} ${command}`,
    );
    // One for all files at the end, and one for each command that changes something.
    expect(asked.filter((one) => one.startsWith("file_edit"))).toHaveLength(1);
    expect(asked.filter((one) => /message/u.test(one))).toEqual([]);
    expect(asked.filter((one) => one.includes("ls src"))).toEqual([]);
    expect(asked.filter((one) => one.includes("touch built-"))).toHaveLength(2);
  });

  it("share one copy as before where there is no repository", async () => {
    rmSync(path.join(folder, ".git"), { recursive: true });
    const chat = chatIn(folder);
    const answer = await chat.call([writer("a"), writer("b")]);
    expect(answer).toMatchObject({ ok: true, files: { inTheFolder: 2 } });
    expect(answer).not.toHaveProperty("worktrees");
    expect(chat.offered).not.toContain("shell");
    execFileSync("git", ["-C", folder, "init", "-q"]);
  });
});
