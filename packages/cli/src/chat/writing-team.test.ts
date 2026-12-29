/**
 * Agents of a team that write: a real `OmegaRuntime` with the chat's own file tools, its approval gate and a scripted model,
 * in a real folder. No network. The numbers are read from the disk.
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { OneKeyGatewayOutcomeUnknownError } from "@omega/core";
import { functionModel } from "@omega/core/testing";
import { afterEach, beforeEach, expect, it } from "vitest";
import { chatTools } from "./agent-runtime.js";
import { asksForWriters, fileOfScope, foldersGitIgnores, whyPartsCollide } from "./writing-team.js";
import { type Chat, chatIn, write, writer } from "./writing-team.test-helper.js";

let folder = "";
beforeEach(() => {
  folder = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-writers-")));
  mkdirSync(path.join(folder, "src"));
  writeFileSync(path.join(folder, "src/main.js"), "export const start = 1;\n");
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

const names = (count: number): string[] =>
  Array.from({ length: count }, (_, index) => `part${index + 1}`);
const files = (): string[] => readdirSync(path.join(folder, "src")).sort();

const chat = (options?: Chat) => chatIn(folder, options);

it("lets twelve agents write at the same time, asks once, and has every file in the folder", async () => {
  const { call, cards, before, most, offered, told, undoStack } = chat();
  const answer = await call(names(12).map((name) => writer(name)));
  expect(most()).toBe(12);
  expect(cards.map(({ command }) => command)).toEqual([
    `put 12 new files into ${path.basename(folder)}`,
  ]);
  // Nothing was in the folder until the person said yes.
  expect(before()).toEqual(["main.js"]);
  expect(files()).toEqual([...names(12).map((name) => `${name}.js`), "main.js"].sort());
  expect(readFileSync(path.join(folder, "src/part7.js"), "utf8")).toBe("// src/part7.js\n");
  expect(answer).toMatchObject({
    ok: true,
    files: { madeByAgents: 12, inTheFolder: 12 },
    parts: { asked: 12, done: 12 },
  });
  // A command would run what nobody has seen yet.
  expect(offered.has("file_write")).toBe(true);
  expect(
    [...offered].filter((name) => /shell|terminal_exec/u.test(name) && name !== "shell_output"),
  ).toEqual([]);
  // The screen hears of the files once they are there, and /undo has all of them.
  expect(told.filter((name) => name === "file_write")).toHaveLength(12);
  expect(undoStack.map((edit) => edit.path).sort()).toEqual(
    names(12)
      .map((name) => `src/${name}.js`)
      .sort(),
  );
  expect(readdirSync(path.join(folder, ".omega/society-copies"))).toEqual([]);
});

it("changes nothing after a no, and says where the files are", async () => {
  const { call, said, told, undoStack } = chat({ answers: () => false });
  const answer = await call(names(2).map((name) => writer(name)));
  expect(files()).toEqual(["main.js"]);
  // The agents have done their work: it is only not taken yet, and no failure.
  expect(answer).toMatchObject({
    ok: true,
    files: { madeByAgents: 2, inTheFolder: 0 },
    next: expect.stringContaining("has not taken the files"),
  });
  expect(said).toEqual([
    "They work in a copy. You see their changes before they come into your folder.",
    expect.stringMatching(
      /^Your folder is as it was\. .* kept in \.omega\/society-copies\/.*\/root\. Write "bring them in" to see them again\.$/u,
    ),
  ]);
  expect(told).not.toContain("file_write");
  expect(undoStack).toEqual([]);
});

it("asks nothing where edits do not ask, and starts nobody in plan mode or where nobody can write", async () => {
  const free = chat({ level: "full-access" });
  expect(await free.call(names(2).map((name) => writer(name)))).toMatchObject({
    ok: true,
    files: { inTheFolder: 2 },
  });
  expect(free.cards).toEqual([]);
  for (const options of [{ level: "plan" }, { canWrite: false }] as const) {
    const { call, most } = chat(options);
    expect(await call(["a1", "a2"].map((name) => writer(name)))).toMatchObject({
      ok: false,
      agentsStarted: 0,
      error: expect.stringMatching(/^No agent was started\./u),
    });
    expect(most()).toBe(0);
  }
});

it("needs only a goal and the files of a part, and gives every agent what stands in the task", async () => {
  const read: string[] = [];
  const { call, tool } = chat({
    steps: (part, request) => {
      read.push(JSON.stringify(request.messages));
      return part.startsWith("part") ? [write(part === "part-1" ? "src/a.js" : "src/b.js")] : [];
    },
  });
  const answer = await call([
    { goal: "The map", files: ["src/a.js"] },
    { goal: "The cars", files: ["./src/b.js"] },
  ]);
  expect(answer).toMatchObject({ ok: true, files: { new: ["src/a.js", "src/b.js"] } });
  expect(read.every((text) => text.includes("Build the game"))).toBe(true);
  const { children } = tool.inputSchema["properties"] as Record<
    string,
    { items: { required: string[]; properties: object } }
  >;
  expect(children!.items.required).toEqual(["goal"]);
  expect(Object.keys(children!.items.properties)).toContain("files");
  const clash = await call([
    { goal: "The map", files: ["src/c.js"] },
    { goal: "Roads", files: ["src/c.js"] },
  ]);
  expect(clash["error"]).toContain("src/c.js (part-1 and part-2)");
});

it("sends parts back that name the same file, before anybody starts", async () => {
  const { call, most } = chat();
  const answer = await call([
    writer("a"),
    writer("b", { scope: ["src/a.js"] }),
    writer("c", { scope: ["src/"] }),
  ]);
  expect(answer["error"]).toMatch(
    /2 paths belong to two parts: src\/a\.js \(a and b\), src \(a and c\)/u,
  );
  expect(most()).toBe(0);
});

it("keeps an agent out of the files of the others and out of unassigned files", async () => {
  const { call, refusals } = chat({
    steps: (part) =>
      part === "a"
        ? [write("src/a.js"), write("src/shared.js", "of a\n"), write("AGENTS.md", "of a\n")]
        : [
            write("src/b.js"),
            { name: "file_list", arguments: { path: "src" } },
            { name: "file_list", arguments: { path: "src" } },
            write("src/a.js", "of b\n"),
            write("src/shared.js", "of b\n"),
            { name: "file_delete", arguments: { path: "src" } },
          ],
  });
  expect(await call([writer("a"), writer("b")])).toMatchObject({ files: { inTheFolder: 2 } });
  expect(readFileSync(path.join(folder, "src/a.js"), "utf8")).toBe("// src/a.js\n");
  expect(existsSync(path.join(folder, "src/shared.js"))).toBe(false);
  expect(existsSync(path.join(folder, "AGENTS.md"))).toBe(false);
  expect(refusals.join()).toContain("src/a.js belongs to another agent (a)");
  expect(refusals.join()).toContain("src/shared.js was not assigned to this agent");
  expect(refusals.join()).toContain("AGENTS.md was not assigned to this agent");
});

it("sends an agent that only says it has written once more, and names its part when the file is still missing", async () => {
  let tries = 0;
  const { call } = chat({
    steps: (part, request) => {
      if (part === "late" && !JSON.stringify(request.messages).includes("second and last try"))
        return [];
      if (part === "never") {
        tries += 1;
        return [];
      }
      return [write(`src/${part}.js`)];
    },
  });
  const answer = await call(["good", "late", "never"].map((name) => writer(name)));
  expect(tries).toBe(2);
  expect(files()).toEqual(["good.js", "late.js", "main.js"]);
  expect(answer).toMatchObject({
    ok: false,
    files: { inTheFolder: 2 },
    parts: {
      asked: 3,
      done: 2,
      neededASecondTry: ["late", "never"],
      notDone: [{ part: "never", why: "Not written: src/never.js, tried twice" }],
    },
  });
});

it("ends with the person's stop: no card, nothing in the folder", async () => {
  const stop = new AbortController();
  const { call, cards, said } = chat({
    steps: (part) => {
      if (part === "b") stop.abort();
      return [write(`src/${part}.js`), write(`src/${part}.js`)];
    },
  });
  await call(
    ["a", "b"].map((name) => writer(name)),
    stop.signal,
  );
  expect(cards).toEqual([]);
  expect(files()).toEqual(["main.js"]);
  expect(said.slice(1).every((line) => line.startsWith("Stopped. "))).toBe(true);
});

it("does not overwrite what the person changes while the agents work", async () => {
  const { call } = chat({
    steps: () => [write("src/main.js", "of the agent\n")],
    answers: () => {
      writeFileSync(path.join(folder, "src/main.js"), "of the person\n");
      return true;
    },
  });
  const answer = await call([
    writer("main", { role: "fix" }),
    { ...writer("look"), role: "review", scope: ["src"] },
  ]);
  expect(readFileSync(path.join(folder, "src/main.js"), "utf8")).toBe("of the person\n");
  expect(answer).toMatchObject({
    ok: false,
    files: { inTheFolder: 0, notBroughtIn: [{ file: "src/main.js" }] },
  });
});

it("shows a few files with their text, lists many, and shows what matters whole in any list", async () => {
  const few = chat();
  await few.call(names(2).map((name) => writer(name)));
  expect(few.cards[0]).toMatchObject({
    workspaceContained: false,
    yes: {
      files: [
        { name: "src/part1.js", lines: 1 },
        { name: "src/part2.js", lines: 1 },
      ],
    },
  });
  expect(few.cards[0]!.detail).toContain("@@ src/part1.js · new @@\n+// src/part1.js");
  // Programs start package.json by themselves, and main.js was there before.
  const many = chat({
    steps: (part) => [
      write(
        part === "x1" ? "package.json" : part === "x2" ? "src/main.js" : `src/${part}.js`,
        `// of ${part}\n`,
      ),
    ],
  });
  await many.call([
    writer("x1", { scope: ["package.json"] }),
    writer("x2", { scope: ["src/main.js"], role: "fix" }),
    ...names(14).map((name) => writer(`x${name}`)),
  ]);
  const card = many.cards[0]!;
  expect(card.detail).toContain("@@ package.json · new @@\n+// of x1");
  expect(card.detail).toMatch(
    /@@ src\/main\.js · changed @@\n[\s\S]*-export const start = 1;[\s\S]*\+\/\/ of x2/u,
  );
  expect(
    card.detail!.split("\n").filter((line) => /^\+src\/xpart\d+\.js \(new, 1 line\)$/u.test(line)),
  ).toHaveLength(14);
  // No Enter alone says yes to files that other agents wrote.
  for (const { yes } of [few.cards[0]!, card]) expect(yes?.marksYes).toBeUndefined();
});

it("counts every part of a large team as done", async () => {
  const { call } = chat({ level: "full-access" });
  const answer = await call(names(60).map((name) => writer(name)));
  expect(answer).toMatchObject({
    ok: true,
    files: { inTheFolder: 60 },
    parts: { asked: 60, done: 60 },
  });
}, 60_000);

it("looks at every path that a changing tool of the chat takes", () => {
  const model = functionModel({ id: "none", respond: () => "" });
  for (const tool of chatTools(model).filter(({ name }) =>
    /^(?:file_write|edit_file|file_delete|file_move)$/u.test(name),
  )) {
    const fields = Object.keys((tool.inputSchema["properties"] ?? {}) as object);
    expect(
      fields.filter((name) => /path|file|from|to$|dest|target/iu.test(name)).sort(),
      tool.name,
    ).toEqual(tool.name === "file_move" ? ["from", "to"] : ["path"]);
  }
});

it("lets parts that name no path read as before, and says that no file came of them", async () => {
  const { call, offered } = chat({ steps: () => [] });
  const laptop = (name: string) =>
    writer(name, {
      goal: `Research the laptop ${name} and write a short summary`,
      scope: [name, "current reviews"],
      successCriterion: 'exactly "written"',
    });
  const answer = await call([laptop("Zenbook"), laptop("Carbon")]);
  expect(offered.has("file_write")).toBe(false);
  expect(answer).toMatchObject({
    admission: { admittedChildCount: 2 },
    files: { madeByAgents: 0 },
  });
});

it("knows a path from a word", () => {
  for (const [entry, file] of [
    ["src/map/**", "src/map"],
    ["./src/a.js", "src/a.js"],
    ["`index.html`", "index.html"],
    ["Makefile", "Makefile"],
    ["src", "src"],
    [".env", ".env"],
  ] as const)
    expect(fileOfScope(entry, folder), entry).toBe(file);
  for (const entry of [
    "the map module",
    "Zenbook",
    "../other/a.js",
    "/etc/hosts",
    "https://a.example/b.js",
    "src/*.js",
    "",
    ".",
  ])
    expect(fileOfScope(entry, folder), entry).toBeUndefined();
  expect(asksForWriters({ children: [writer("a", { role: "review" })] }, folder)).toBe(false);
  expect(whyPartsCollide([{ id: "a", goal: "", role: "implement", files: [] }], folder)).toContain(
    "names no file in the open folder in `files`: a",
  );
});

it("leaves out what git ignores, but not a name that git keeps elsewhere or that a part writes", async () => {
  execFileSync("git", ["init", "-q", folder]);
  writeFileSync(path.join(folder, ".gitignore"), "/dist/\n/build/\n/out/\n");
  for (const name of ["dist", "build", "out", "src/build"]) {
    mkdirSync(path.join(folder, name));
    writeFileSync(path.join(folder, name, "x.txt"), "x");
  }
  expect(await foldersGitIgnores(folder, [{ files: ["out/a.js"] }])).toEqual(["dist"]);
  const { call } = chat();
  expect(await call(names(2).map((name) => writer(name)))).toMatchObject({ ok: true });
  expect(existsSync(path.join(folder, "dist/x.txt"))).toBe(true);
});

it("asks an agent no second time when the gateway may have run its request", async () => {
  let tries = 0;
  const { call } = chat({
    fails: (part) => {
      if (part !== "unsure") return undefined;
      tries += 1;
      return new OneKeyGatewayOutcomeUnknownError();
    },
  });
  const answer = await call(["good", "unsure"].map((name) => writer(name)));
  expect(tries).toBe(1);
  expect(files()).toEqual(["good.js", "main.js"]);
  expect(answer).toMatchObject({ ok: false, parts: { asked: 2, done: 1 } });
});

it("lets a test role write its assigned test file", async () => {
  const { call } = chat({ steps: () => [write("src/test-part.test.js")] });
  const answer = await call([
    writer("test-part", { role: "test", scope: ["src/test-part.test.js"] }),
    writer("reviewer", { role: "review", scope: ["src"] }),
  ]);

  expect(answer).toMatchObject({
    ok: true,
    files: { inTheFolder: 1 },
    parts: { asked: 2, done: 2 },
  });
  expect(readFileSync(path.join(folder, "src/test-part.test.js"), "utf8")).toBe(
    "// src/test-part.test.js\n",
  );
});

it("reports a test role that fails to write its assigned file", async () => {
  const { call } = chat({ steps: () => [] });
  const answer = await call([
    writer("missing-test", { role: "test", scope: ["src/missing-test.test.js"] }),
    writer("reviewer", { role: "review", scope: ["src"] }),
  ]);
  expect(answer).toMatchObject({
    ok: false,
    parts: {
      asked: 2,
      done: 1,
      notDone: [
        { part: "missing-test", why: "Not written: src/missing-test.test.js, tried twice" },
      ],
    },
  });
});
