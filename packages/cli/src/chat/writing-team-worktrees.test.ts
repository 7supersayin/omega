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
import type { JsonObject, SocietyTreeStreamEvent } from "@omega/core";
import type { SocietyBoardEvent } from "@omega/studio-protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TeamWatchEvent } from "../society/member-watch.js";
import { backgroundWorktreesOf } from "./background-worktrees.js";
import { TeamBoards } from "./tui/team-boards.js";
import { worktreeWords } from "./tui/team-draw.js";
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

  it("write to one that joined with files of its own, and it writes back", async () => {
    let added: Promise<unknown> | undefined;
    const heard: Record<string, string[]> = {};
    const until = async (part: string, words: string): Promise<void> =>
      vi.waitFor(() => expect(heard[part]?.join("\n")).toContain(words), { timeout: 20_000 });
    const say = (to: string, message: string): Step => ({
      name: "send_message",
      arguments: { to, message },
    });
    const listen: Step = { name: "read_messages", arguments: {} };
    const chat = chatIn(folder, {
      canGrow: true,
      steps: async (part, request) => {
        heard[part] = request.messages.map((one) => JSON.stringify(one));
        const used = request.messages.filter(({ role }) => role === "tool").length;
        if (part === "a") {
          added ??= chat.live
            .live("s")[0]!
            .add([{ goal: "Write c", files: ["src/c.js"] }], { from: "person" });
          const joined = (await added) as { readonly agents: readonly string[] };
          const [c] = joined.agents;
          // It waits for the first words of the one that joined, which come with a step of its own.
          if (used === 2) await until(c!, "c has read this");
          return [write("src/a.js", "a\n"), say(c!, "a exports a()"), listen];
        }
        if (part === "b") return [write("src/b.js", "b\n")];
        if (used === 1)
          await vi.waitFor(() => expect(heard["a"]!.length).toBeGreaterThan(3), {
            timeout: 20_000,
          });
        return [say("a", "c has read this"), listen, write("src/c.js", "c\n")];
      },
    });
    const answer = await chat.call([writer("a"), writer("b")]);
    expect(await added).toMatchObject({ ok: true, agents: [expect.any(String)] });
    // It is one of the team: its file comes in with those of the others.
    expect(answer).toMatchObject({ ok: true, files: { inTheFolder: 3 }, parts: { asked: 3 } });
    expect([read("src/a.js"), read("src/b.js"), read("src/c.js")]).toEqual(["a\n", "b\n", "c\n"]);
    expect(chat.results.filter((one) => one.includes("c has read this"))).not.toEqual([]);
    expect(chat.results.filter((one) => one.includes("a exports a()"))).not.toEqual([]);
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

  it.each(["on", "per-agent", "Always"])(
    "do not start while the policy is %j",
    async (worktrees) => {
      const chat = chatIn(folder, { worktrees });
      const answer = await chat.call([writer("a"), writer("b")]);
      expect(answer).toEqual({
        ok: false,
        agentsStarted: 0,
        error: "No agent was started. OMEGA_SWARM_WORKTREE must be auto, always or off.",
      });
      expect([chat.cards, [...chat.offered], branches()]).toEqual([[], [], []]);
      expect(git("status", "--porcelain")).toBe("");
      // Who only reads has nothing to do with it.
      const reads = await chat.call([looks, writer("b", { role: "review" })]);
      expect(reads).not.toHaveProperty("agentsStarted");
    },
  );

  it("have worktrees but no commands where the computer cannot keep commands in them", async () => {
    const asked: string[] = [];
    const chat = chatIn(folder, {
      keepsCommands: false,
      steps: (part, request) => {
        asked.push(JSON.stringify(request));
        return [write(`src/${part}.js`)];
      },
    });
    const answer = await chat.call([writer("a"), writer("b")]);
    expect(answer).toMatchObject({ ok: true, files: { inTheFolder: 2 }, worktrees: { merged: 2 } });
    expect(chat.offered).not.toContain("shell");
    expect(chat.offered).not.toContain("terminal_exec");
    expect(chat.offered).toContain("send_message");
    const told = asked.join("\n");
    expect(told).toContain("No commands run here");
    expect(told).not.toContain("Commands start in it");
  });

  it("share one copy, without commands, when worktrees are off", async () => {
    const chat = chatIn(folder, { worktrees: "off" });
    const answer = await chat.call([writer("a"), writer("b")]);
    expect(answer).toMatchObject({ ok: true, files: { inTheFolder: 2 } });
    expect(answer).not.toHaveProperty("worktrees");
    expect(chat.offered).not.toContain("shell");
    const both = { scope: ["src/main.js"] };
    // In one copy a file has one agent.
    expect(await chat.call([writer("a", both), writer("b", both)])).toMatchObject({
      ok: false,
      agentsStarted: 0,
    });
  });

  it.each([
    ["auto", false],
    ["always", true],
  ])("one that writes alone has a worktree with %s: %s", async (worktrees, has) => {
    const chat = chatIn(folder, { worktrees });
    const answer = await chat.call([writer("a"), looks]);
    expect(answer).toMatchObject({ ok: true, files: { inTheFolder: 1 } });
    expect(Object.hasOwn(answer, "worktrees")).toBe(has);
    expect(chat.offered.has("shell")).toBe(has);
  });

  /** The board of a chat that hears of its agents as the full-screen chat does. */
  function watched() {
    const boards = new TeamBoards(() => ({ text: "Build the game", at: Date.now() }));
    boards.messageBegan();
    const branchOf = (part: string): string | undefined => {
      const agents = [...(boards.newest?.helpers.values() ?? [])];
      const agent = agents.find(({ partId }) => partId === part);
      return agent === undefined ? undefined : worktreeWords(agent, 1_000);
    };
    return {
      branchOf,
      watch: (event: TeamWatchEvent) => boards.watch(event),
      onEvent: (event: SocietyTreeStreamEvent) =>
        boards.event(event as unknown as SocietyBoardEvent),
    };
  }

  it("show their branch while they work, and that it was joined", async () => {
    const { branchOf, ...screen } = watched();
    const during: (string | undefined)[] = [];
    const chat = chatIn(folder, {
      ...screen,
      steps: (part) => {
        during.push(branchOf(part));
        return [write(`src/${part}.js`)];
      },
    });
    expect(await chat.call([writer("a"), writer("b"), looks])).toMatchObject({ ok: true });
    expect(during.length).toBeGreaterThan(1);
    for (const words of during)
      expect(words).toMatch(/^omega\/chat\/swarm-\S+\/[ab]\S* · \/\S*omega-chat-worktrees\/\S+$/u);
    expect(branchOf("a")).toBe("joined with the work of the others");
    expect(branchOf("looks")).toBeUndefined();
  });

  it("show the branch and the checkout that hold each version of a conflict", async () => {
    const { branchOf, ...screen } = watched();
    const both = { scope: ["src/main.js"] };
    const chat = chatIn(folder, {
      ...screen,
      steps: (part) => [write("src/main.js", `${part}\n`)],
    });
    const answer = await chat.call([writer("a", both), writer("b", both)]);
    const { kept } = answer["worktrees"] as {
      kept: { part: string; branch: string; worktreePath: string }[];
    };
    expect(kept).toHaveLength(2);
    for (const { part, branch, worktreePath } of kept) {
      expect(branchOf(part)).toBe(`${branch} · conflict, kept · ${worktreePath}`);
      expect(git("show", `${branch}:src/main.js`)).toBe(part);
      expect(existsSync(worktreePath)).toBe(true);
    }
  });

  it("show the one branch that holds all of it when the person does not take it", async () => {
    const { branchOf, ...screen } = watched();
    const chat = chatIn(folder, { ...screen, answers: ({ kind }) => kind !== "file_edit" });
    const answer = await chat.call([writer("a"), writer("b")]);
    const { allOn } = answer["worktrees"] as { allOn: string };
    expect(branches()).toEqual([allOn]);
    for (const part of ["a", "b"]) expect(branchOf(part)).toBe(`${allOn} · kept`);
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
