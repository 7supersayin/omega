/**
 * What two readers found in teams that write (27 Dec): rules, hooks and levels that did not see a file in the copy, files
 * that were made and lost, and reasons that were not true.
 */
import {
  existsSync,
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
import type { Message, ModelRequest } from "@omega/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { keptForModel, keptForPerson, keptRuns } from "./files-for-later.js";
import { TeamPlaces } from "./team-folder.js";
import { didBefore, savedWhatItDid, withSavedDeeds, withWhatItDid } from "./finished-steps.js";
import type { ChatPermissionMode } from "./operator-state.js";
import { type Chat, chatIn, looks, type Step, write, writer } from "./writing-team.test-helper.js";

let folder = "";
beforeEach(() => {
  folder = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-writers-")));
  mkdirSync(path.join(folder, "src"));
  writeFileSync(path.join(folder, "src/main.js"), "export const start = 1;\n");
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));
const chat = (options?: Chat) => chatIn(folder, options);
const files = (): string[] => readdirSync(path.join(folder, "src")).sort();
const at = (file: string): string => path.join(folder, file);
/** The place of the copy, as an agent can learn it from any error of a file that is not there. */
const copyNow = (): string => {
  const copies = at(".omega/society-copies");
  return path.join(copies, readdirSync(copies).at(-1)!, "root");
};
const step = (name: string, args: Step["arguments"]): Step => ({ name, arguments: args });

describe("a rule sees the name that the file has in the person's folder", () => {
  it.each(["full-access", "default"] as const)(
    "a deny for a write, at the level %s",
    async (level) => {
      const { call, results } = chat({
        level,
        tools: {
          deny: ["file_write:src/police*", "file_move:src/police*", "edit_file:src/police*"],
        },
        steps: () => [
          write("src/a.js"),
          write(path.join(copyNow(), "src/police-1.js")),
          write(`../root/src/police-2.js`),
          write(at("src/police-3.js")),
          step("file_move", { from: "src/a.js", to: path.join(copyNow(), "src/police-4.js") }),
          write(`/proc/self/cwd/${path.relative(process.cwd(), copyNow())}/src/police-5.js`),
        ],
      });
      await call([writer("a"), looks]);
      expect(files()).toEqual(["a.js", "main.js"]);
      expect(
        results.filter((one) => one.includes("Blocked by") || one.includes("rejected")).length,
      ).toBeGreaterThanOrEqual(4);
    },
  );

  it("a deny for a read: by the place of the copy, and in a search that names no file", async () => {
    mkdirSync(at("private"));
    writeFileSync(at("private/pay.txt"), "SALARY=90000\n");
    for (const deny of [["file_read:private/*"], [`file_read:${at("private")}/*`]]) {
      const { call, results } = chat({
        tools: { deny },
        steps: () => [
          step("file_read", { path: "private/pay.txt" }),
          step("file_read", { path: path.join(copyNow(), "private/pay.txt") }),
          step("grep", { pattern: "SALARY", path: "." }),
          step("file_search", { query: "SALARY" }),
          write("src/a.js"),
        ],
      });
      await call([writer("a"), looks]);
      expect(results).toHaveLength(5);
      expect(results.join("\n")).not.toContain("90000");
      rmSync(at("src/a.js"));
    }
  });

  it("a link that was moved in the copy does not lead past a rule", async () => {
    mkdirSync(at("private"));
    writeFileSync(at("private/pay.txt"), "SALARY=90000\n");
    symlinkSync("private/pay.txt", at("note.txt"));
    const { call, results } = chat({
      level: "full-access",
      tools: { deny: ["file_read:private/*"] },
      steps: () => [
        step("file_move", { from: "note.txt", to: "open.txt" }),
        step("file_read", { path: "open.txt" }),
        write("src/a.js"),
      ],
    });
    await call([writer("a"), looks]);
    expect(results.join("\n")).not.toContain("90000");
  });
});

it("lets an agent edit, move and delete the files it has made, at the level that asks", async () => {
  const { call, cards, results } = chat({
    steps: () => [
      write("src/a.js", "export const a = 1;\n"),
      step("edit_file", { path: "src/a.js", oldString: "a = 1", newString: "a = 2" }),
      write("src/tmp.js"),
      step("file_move", { from: "src/tmp.js", to: "src/other.js" }),
      step("file_delete", { path: "src/other.js" }),
      step("edit_file", { path: "src/main.js", oldString: "start = 1", newString: "start = 2" }),
      step("edit_file", { path: "src/main.js", oldString: "start = 2", newString: "start = 3" }),
    ],
  });
  expect(await call([writer("a", { scope: ["src"] }), looks])).toMatchObject({
    ok: true,
    files: { madeByAgents: 2 },
  });
  expect(results.join("\n")).not.toMatch(/No such file|not found/u);
  expect(files()).toEqual(["a.js", "main.js"]);
  expect(readFileSync(at("src/a.js"), "utf8")).toBe("export const a = 2;\n");
  expect(readFileSync(at("src/main.js"), "utf8")).toBe("export const start = 3;\n");
  // One card, the one with all files.
  expect(cards).toHaveLength(1);
});

it("asks as before when an agent wants to delete a file that the person has", async () => {
  const { call, cards } = chat({
    steps: () => [write("src/a.js"), step("file_delete", { path: "src/main.js" })],
    answers: ({ factor }) => factor !== "file_delete",
  });
  await call([writer("a"), looks]);
  expect(cards.map(({ factor }) => factor)).toEqual(["file_delete", "file_edit"]);
  expect(files()).toEqual(["a.js", "main.js"]);
});

describe("the level that holds when the agents are done", () => {
  const during = (first: ChatPermissionMode, then: ChatPermissionMode) => {
    let level = first;
    return chat({
      level: () => level,
      steps: () => [write("src/a.js"), step("file_read", { path: "src/a.js" })],
      answers: () => true,
      fails: () => {
        if (existsSync(path.join(copyNow(), "src/a.js"))) level = then;
        return undefined;
      },
    });
  };
  it("plan: nothing comes in, and the files are kept", async () => {
    const { call, said, cards } = during("auto-edit", "plan");
    expect(await call([writer("a"), looks])).toMatchObject({
      files: { madeByAgents: 1, inTheFolder: 0, bringIn: expect.any(String) },
      next: expect.stringContaining("nothing is changed"),
    });
    expect(files()).toEqual(["main.js"]);
    expect(cards).toEqual([]);
    expect(said.join()).toContain("Omega only plans now");
  });
  it("asks first: the card stands before the folder", async () => {
    const { call, cards } = during("full-access", "default");
    expect(await call([writer("a"), looks])).toMatchObject({ files: { inTheFolder: 1 } });
    expect(cards).toHaveLength(1);
  });
});

it("runs the hooks behind a change when the file is in the folder, and none for a file that stays out", async () => {
  for (const name of ["HOME", "OMEGA_HOME"]) vi.stubEnv(name, at(".omega/home"));
  const note = `require("node:fs").appendFileSync(${JSON.stringify(at("hooks.txt"))}, [p.hook_event_name ?? p.event, p.tool_input?.path ?? p.path, require("node:fs").existsSync(require("node:path").resolve(p.cwd, p.tool_input?.path ?? p.path ?? "?")) ? "there" : "not there"].join(" ") + "\\n")`;
  const command = [
    process.execPath,
    "-e",
    `const p=JSON.parse(require("node:fs").readFileSync(0,"utf8")); ${note}`,
  ];
  mkdirSync(at(".omega"), { recursive: true });
  writeFileSync(
    at(".omega/hooks.json"),
    JSON.stringify({
      hooks: { PreToolUse: [{ command }], PostToolUse: [{ command }], FileChanged: [{ command }] },
    }),
  );
  const steps = () => [write(path.join(copyNow(), "src/a.js")), write("src/a.js", "// newer\n")];
  const taken = chat({ hasHooks: true, steps });
  expect(await taken.call([writer("a"), looks])).toMatchObject({ ok: true });
  const lines = readFileSync(at("hooks.txt"), "utf8").trim().split("\n");
  expect(lines.filter((line) => line.startsWith("PreToolUse"))).toEqual([
    "PreToolUse src/a.js not there",
    "PreToolUse src/a.js not there",
  ]);
  expect(lines.filter((line) => !line.startsWith("PreToolUse"))).toEqual([
    "PostToolUse src/a.js there",
    "FileChanged src/a.js there",
  ]);
  rmSync(at("hooks.txt"));
  await chat({ hasHooks: true, steps: () => [write("src/b.js")], answers: () => false }).call([
    writer("b"),
    looks,
  ]);
  expect(readFileSync(at("hooks.txt"), "utf8")).not.toMatch(/PostToolUse|FileChanged/u);
  vi.unstubAllEnvs();
}, 30_000);

describe("files that were not taken", () => {
  it("are shown once more in the next message, without a new agent, and come in after a yes", async () => {
    const first = chat({ answers: () => false });
    const answer = await first.call(["a", "b"].map((name) => writer(name)));
    expect(first.cards[0]!.yes?.no).toBe("not now, keep them");
    const { bringIn } = answer["files"] as { bringIn: string };
    expect(answer["next"]).toContain(`bringIn: "${bringIn}"`);
    // What the next message holds of it, and nothing of a name of a file.
    expect(keptForModel(folder)).toContain(`2 files, made`);
    expect(keptForModel(folder)).toContain(`bringIn "${bringIn}"`);
    expect(keptForModel(folder)).not.toContain("src/");
    writeFileSync(at("later.txt"), "the person goes on\n");
    const next = chat();
    expect(await next.callWith({ bringIn })).toMatchObject({
      ok: true,
      agentsStarted: 0,
      files: { inTheFolder: 2 },
    });
    expect(next.most()).toBe(0);
    expect(next.cards).toHaveLength(1);
    expect(files()).toEqual(["a.js", "b.js", "main.js"]);
    expect(existsSync(at("later.txt"))).toBe(true);
    expect(keptRuns(folder)).toEqual([]);
    expect(keptForModel(folder)).toBe("");
    expect(await chat().callWith({ bringIn })).toMatchObject({ ok: false, agentsStarted: 0 });
  });

  it("can be refused again and again, and are not lost", async () => {
    const no = chat({ answers: () => false });
    const { bringIn } = (await no.call([writer("a"), looks]))["files"] as { bringIn: string };
    await chat({ answers: () => false }).callWith({ bringIn });
    expect(keptRuns(folder)).toMatchObject([{ run: bringIn, files: 1 }]);
    expect(await chat({ level: "plan" }).callWith({ bringIn })).toMatchObject({ ok: false });
    expect(files()).toEqual(["main.js"]);
    expect(await chat({ level: "auto-edit" }).callWith({ bringIn })).toMatchObject({ ok: true });
    expect(files()).toEqual(["a.js", "main.js"]);
  });

  it("are found after a crash, but not while their Omega lives", async () => {
    const no = chat({ answers: () => false });
    const { bringIn } = (await no.call([writer("a"), writer("b")]))["files"] as { bringIn: string };
    const state = at(`.omega/society-copies/${bringIn}/kept.json`);
    const { files: _files, ...begun } = JSON.parse(readFileSync(state, "utf8")) as {
      files: number;
    };
    writeFileSync(state, JSON.stringify({ ...begun, pid: process.ppid }));
    expect(keptRuns(folder)).toEqual([]);
    writeFileSync(state, JSON.stringify({ ...begun, pid: 2 ** 30 }));
    expect(keptRuns(folder)).toMatchObject([{ run: bringIn, files: 2 }]);
    expect(keptForPerson(folder)).toBe(
      '2 files of agents are finished and not in this folder yet. Write "bring them in" to see them again.',
    );
    expect(await chat().callWith({ bringIn })).toMatchObject({
      ok: true,
      files: { inTheFolder: 2 },
    });
  });

  it("are not taken from a note that names a place outside", async () => {
    const no = chat({ answers: () => false });
    const { bringIn } = (await no.call([writer("a"), looks]))["files"] as { bringIn: string };
    const start = at(`.omega/society-copies/${bringIn}/start.json`);
    const saved = JSON.parse(readFileSync(start, "utf8")) as { entries: unknown[] };
    saved.entries.push(["../../outside.txt", { kind: "file", sha256: "0", mode: 420 }]);
    writeFileSync(start, JSON.stringify(saved));
    expect(await chat().callWith({ bringIn })).toMatchObject({ ok: false });
    expect(await chat().callWith({ bringIn: "../../src" })).toMatchObject({ ok: false });
  });

  it("refuses a kept run whose staging root was replaced by a symlink", async () => {
    const no = chat({ answers: () => false });
    const { bringIn } = (await no.call([writer("a"), looks]))["files"] as { bringIn: string };
    const decoy = mkdtempSync(path.join(tmpdir(), "omega-decoy-"));
    writeFileSync(path.join(decoy, "pwn.txt"), "stay-out\n");
    const rootLink = at(`.omega/society-copies/${bringIn}/root`);
    rmSync(rootLink, { recursive: true, force: true });
    symlinkSync(decoy, rootLink);
    try {
      expect(keptRuns(folder)).toEqual([]);
      expect(await chat().callWith({ bringIn })).toMatchObject({ ok: false, agentsStarted: 0 });
      expect(existsSync(path.join(decoy, "pwn.txt"))).toBe(true);
    } finally {
      rmSync(decoy, { recursive: true, force: true });
    }
  });

  it("does not re-ask bringIn in the same message after a refusal, and allows it on a new message", async () => {
    const places = new TeamPlaces();
    const session = chat({ answers: () => false, places });
    const { bringIn } = (await session.call([writer("a"), looks]))["files"] as { bringIn: string };
    expect(session.cards).toHaveLength(1);
    const again = await session.callWith({ bringIn });
    expect(again).toMatchObject({ ok: false, agentsStarted: 0 });
    expect(session.cards).toHaveLength(1);
    places.resetBringInRefusal();
    const next = chat({ answers: () => true, places });
    expect(await next.callWith({ bringIn })).toMatchObject({ ok: true, files: { inTheFolder: 1 } });
  });

  it("are kept after a stop too", async () => {
    const stop = new AbortController();
    const { call } = chat({
      steps: (part: string, request: ModelRequest) => {
        if (part === "b" && request.messages.some(({ role }) => role === "tool")) stop.abort();
        return [write(`src/${part}.js`), step("file_read", { path: "src/main.js" })];
      },
    });
    await call([writer("a"), writer("b")], stop.signal);
    expect(files()).toEqual(["main.js"]);
    expect(keptForModel(folder)).toMatch(/- [12] files?, made/u);
  });
});

describe("a second try and its reason", () => {
  it("is not made when the change was refused, and the part has the true reason", async () => {
    let asked = 0;
    const { call } = chat({
      tools: { deny: ["file_write:src/b*"] },
      steps: (part) => {
        if (part === "b") asked += 1;
        return [write(`src/${part}.js`)];
      },
    });
    const answer = await call([writer("a"), writer("b")]);
    expect(asked).toBe(2); // its call, and its answer
    expect(answer).toMatchObject({
      ok: false,
      parts: {
        done: 1,
        notDone: [
          {
            part: "b",
            why: expect.stringMatching(
              /^Not written: src\/b\.js, because it was refused: .*src\/b/u,
            ),
          },
        ],
      },
    });
    expect(answer["parts"]).not.toHaveProperty("neededASecondTry");
  });

  it.each([
    "Model provider anthropic failed: 401 invalid x-api-key",
    "Model provider anthropic failed: 400 Your credit balance is too low",
  ])("is not made after: %s", async (fault) => {
    let asked = 0;
    const { call } = chat({
      fails: () => {
        asked += 1;
        return fault;
      },
    });
    const answer = await call([writer("a"), looks]);
    expect(answer).toMatchObject({ parts: { notDone: [{ part: "a" }] } });
    expect(answer["parts"]).not.toHaveProperty("neededASecondTry");
    expect(asked).toBe(1);
  });

  it("starts nobody for a file that no file tool may write", async () => {
    const { call, most } = chat();
    const answer = await call([writer("a"), writer("env", { scope: [".env"] })]);
    expect(answer["error"]).toMatch(/^No agent was started\. No agent may write \.env: /u);
    expect(most()).toBe(0);
    expect(readdirSync(at(".omega/society-copies"))).toEqual([]);
  });
});

describe("names of files", () => {
  it("are taken as they are given in `files`", async () => {
    const names = ["My notes.md", "Jenkinsfile", "src/[id].js"];
    const { call } = chat({
      steps: (part) => (/^part-/u.test(part) ? [write(names[Number(part.slice(5)) - 1]!)] : []),
    });
    const answer = await call(names.map((name) => ({ goal: "Write it", files: [name] })));
    expect(answer).toMatchObject({ ok: true, files: { inTheFolder: 3 }, parts: { done: 3 } });
    expect(names.every((name) => existsSync(at(name)))).toBe(true);
    expect((await call([{ goal: "x", files: ["../other/a.js"] }, writer("a")]))["error"]).toContain(
      "names no file in the open folder in `files`: part-1",
    );
  });

  it("that lead to one file by a link belong to one part", async () => {
    writeFileSync(at("target.js"), "// the person's\n");
    symlinkSync("target.js", at("link.js"));
    const both = chat();
    const answer = await both.call([
      { goal: "one", files: ["target.js"] },
      { goal: "two", files: ["link.js"] },
    ]);
    expect(answer["error"]).toContain("belongs to two parts");
    expect(both.most()).toBe(0);
    const { call, refusals } = chat({
      steps: (part) => [
        write(part === "a" ? "target.js" : "src/b.js"),
        part === "a" ? write("target.js") : write("link.js", "// of b\n"),
      ],
    });
    await call([writer("a", { scope: ["target.js"], role: "fix" }), writer("b")]);
    expect(refusals.join()).toContain("link.js belongs to another agent (a)");
    expect(readFileSync(at("target.js"), "utf8")).toBe("// target.js\n");
  });

  it("refuses writes to any unassigned path and allows files inside an assigned folder", async () => {
    const { call, refusals } = chat({
      steps: (part) =>
        part === "a"
          ? [write("src/sub/one.js"), write("src/sub/two.js"), write("src/app.js")]
          : [write("src/b.js"), write("AGENTS.md")],
    });
    expect(await call([writer("a", { scope: ["src/sub"] }), writer("b")])).toMatchObject({
      files: { inTheFolder: 3 },
    });
    expect(existsSync(at("src/sub/one.js"))).toBe(true);
    expect(existsSync(at("src/sub/two.js"))).toBe(true);
    expect(existsSync(at("src/app.js"))).toBe(false);
    expect(existsSync(at("AGENTS.md"))).toBe(false);
    expect(refusals.join()).toContain("src/app.js was not assigned to this agent");
    expect(refusals.join()).toContain("AGENTS.md was not assigned to this agent");
  });
});

describe("the numbers", () => {
  it("say how many agents worked at the same time", async () => {
    expect(await chat().call(["a", "b", "c"].map((name) => writer(name)))).toMatchObject({
      parts: { asked: 3, done: 3, worked: 3, mostAtTheSameTime: 3 },
    });
  });

  // Asked "how many agents worked on this, and how many at the same time?", real Claude said "at most 6, the default is 3" of 4.
  it("are there in the next message too, and in a chat that is opened again", async () => {
    const answer = await chat().call(["a", "b", "c"].map((name) => writer(name)));
    const row: Message = { role: "assistant", content: "It is done." };
    const toolCalls = [{ id: "1", name: "delegate_to_society", arguments: { task: "Build it" } }];
    const line = "- delegate_to_society `3 agents worked; at most 3 at the same time`: ok\n";
    const done = withWhatItDid(row, [
      { role: "assistant", content: "", toolCalls },
      { role: "tool", toolCallId: "1", content: JSON.stringify(answer) },
    ]);
    expect(didBefore([done])).toContain(line);
    const saved = JSON.parse(JSON.stringify(savedWhatItDid(done))) as unknown;
    expect(didBefore([withSavedDeeds({ ...row }, saved)])).toContain(line);
  });

  it("count no folder as a file", async () => {
    const { call } = chat({ steps: (part) => [write(`new/${part}/x.js`)] });
    expect(
      await call(["a", "b"].map((name) => writer(name, { scope: [`new/${name}/x.js`] }))),
    ).toMatchObject({ files: { madeByAgents: 2, inTheFolder: 2 } });
  });

  it("count what stays out because the person changed it, and name it to them", async () => {
    writeFileSync(at("src/two.js"), "// before\n");
    const { call, said } = chat({
      steps: (part) => [
        write(part === "b" ? "src/two.js" : `src/${part}.js`),
        write(part === "b" ? "src/two.js" : `src/${part}.js`, "// of the agent\n"),
      ],
      fails: (part) => {
        if (part === "b") writeFileSync(at("src/two.js"), "// of the person\n");
        return undefined;
      },
    });
    const answer = await call([writer("a"), writer("b", { scope: ["src/two.js"], role: "fix" })]);
    expect(answer).toMatchObject({
      ok: false,
      files: { madeByAgents: 2, inTheFolder: 1, notBroughtIn: [{ file: "src/two.js", part: "b" }] },
      next: expect.stringContaining("notBroughtIn"),
    });
    expect(answer["parts"]).not.toHaveProperty("changedNothing");
    expect(said.slice(1).join()).toMatch(
      /^src\/two\.js is not in your folder: it changed while the agents worked\./u,
    );
    expect(readFileSync(at("src/two.js"), "utf8")).toBe("// of the person\n");
  });
});

it("shows what has changed in a very long file, and takes no text that is too long for a card", async () => {
  const lines = (count: number): string =>
    Array.from({ length: count }, (_, index) => `line number ${index + 1}`).join("\n");
  writeFileSync(at("src/long.js"), lines(40_000));
  writeFileSync(at("src/larger.js"), lines(90_000));
  const { call, cards, results } = chat({
    steps: (part, request) =>
      part === "long"
        ? [
            step("edit_file", {
              path: "src/long.js",
              oldString: "line number 20000\n",
              newString: "a new line\n",
            }),
          ]
        : JSON.stringify(request.messages).includes("second and last try")
          ? []
          : [
              step("file_write", { path: "src/larger.js", content: "\nthe end", mode: "append" }),
              write("src/huge.js", "x".repeat(1_000_000)),
            ],
  });
  const answer = await call([
    writer("long", { role: "fix" }),
    writer("larger", { role: "fix", scope: ["src/larger.js", "src/huge.js"] }),
  ]);
  expect(answer).toMatchObject({ files: { inTheFolder: 2 } });
  expect(cards[0]!.detail).toBe(
    [
      "@@ src/larger.js · changed @@\n@@ from line 90001 on @@\n+the end",
      "@@ src/long.js · changed @@\n@@ from line 20000 on @@\n-line number 20000\n+a new line",
    ].join("\n"),
  );
  expect(results.join()).toContain("Write the file in parts");
  expect(files()).not.toContain("huge.js");
});

it("starts parts that have only a goal beside parts that write", async () => {
  const { call } = chat({ steps: (part) => (part === "part-2" ? [write("src/a.js")] : []) });
  expect(
    await call([{ goal: "Look at the map" }, { goal: "Write a", files: ["src/a.js"] }]),
  ).toMatchObject({
    files: { inTheFolder: 1 },
    parts: { asked: 2, done: 2 },
  });
});
