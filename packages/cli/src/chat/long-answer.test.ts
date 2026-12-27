/**
 * An answer that the model's output limit cuts is asked for its rest, and what a person or a script gets is all of it: printed, in `--json`,
 * in `--json --events` and in the saved chat, also when the connection drops in the part that goes on.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  InMemoryDurableRunStore,
  InMemoryMemoryStore,
  type ModelProvider,
  type ModelStreamEvent,
} from "@omega/core";
import { afterEach, describe, expect, it } from "vitest";
import { chatCommand } from "../chat-command.js";

const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

const LINES = Array.from({ length: 300 }, (_, n) => `Line ${n + 1} 漢字 of the list.`);
const WHOLE = LINES.join("\n");
/** Both in the middle of a line: the limit cuts anywhere. */
const [ONE, TWO] = [2_005, 5_503];

interface Part {
  readonly text: string;
  readonly end: "stop" | "cut" | "drops";
}
const cut = (text: string): Part => ({ text, end: "cut" });
const drops = (text: string): Part => ({ text, end: "drops" });
const whole = (text: string): Part => ({ text, end: "stop" });

async function ask(parts: readonly Part[], flags: readonly string[] = []) {
  const workspace = mkdtempSync(path.join(tmpdir(), "long-answer-"));
  folders.push(workspace);
  let calls = 0;
  const provider = {
    id: "fixture",
    supports: ["text"],
    async generate() {
      throw new Error("not used");
    },
    async *stream(): AsyncIterable<ModelStreamEvent> {
      const { text, end } = parts[calls++] ?? drops("");
      for (let at = 0; at < text.length; at += 97)
        yield { kind: "model.stream.delta", content: text.slice(at, at + 97) } as ModelStreamEvent;
      if (end === "drops") throw Object.assign(new Error("socket hang up"), { code: "ECONNRESET" });
      const raw = { finish_reason: end === "cut" ? "length" : "stop" };
      yield {
        kind: "model.stream.completed",
        response: { content: text, raw },
      } as ModelStreamEvent;
    },
  } as unknown as ModelProvider;
  const sessionStore = new InMemoryDurableRunStore();
  let stdout = "";
  let stderr = "";
  const code = await chatCommand(
    [
      ...["--model", "fixture", "--session", "long", "--no-learning", "--no-tui"],
      ...["--dangerously-allow-all-tools", ...flags, "-p", "write the list"],
    ],
    {
      stdout: { isTTY: false, write: (text: string) => ((stdout += text), true) },
      stderr: { write: (text: string) => ((stderr += text), true) },
      isTty: false,
      sleep: async () => undefined,
      provider,
      workspace,
      memory: new InMemoryMemoryStore(),
      sessionStore,
      env: { ...process.env, OMEGA_HOME: workspace },
    } as never,
  );
  const saved = JSON.stringify(await sessionStore.list());
  return { code, stdout, stderr, calls, saved };
}

const inJson = (text: string): string => JSON.stringify(text).slice(1, -1);
const rows = (stdout: string) =>
  stdout
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Record<string, unknown>);
/** What a reader of the rows has who adds the pieces up and drops the open reply when it is taken back. */
function added(stdout: string): string {
  let text = "";
  let open = "";
  for (const row of rows(stdout)) {
    if (row.type === "model.delta") open += String(row.text);
    if (row.type === "model.completed") [text, open] = [text + open, ""];
    if (row.type === "model.retracted") open = "";
  }
  return text + open;
}
/** The indent of a plain chat is no part of the answer. */
const flat = (text: string): string => text.replace(/\n +/gu, "\n");

const COURSES: readonly (readonly [string, readonly Part[]])[] = [
  ["in one part", [whole(WHOLE)]],
  [
    "in three parts",
    [cut(WHOLE.slice(0, ONE)), cut(WHOLE.slice(ONE, TWO)), whole(WHOLE.slice(TWO))],
  ],
  [
    "in two parts, and the connection drops in the second",
    [cut(WHOLE.slice(0, ONE)), drops(WHOLE.slice(ONE, TWO)), whole(WHOLE.slice(ONE))],
  ],
  [
    "in two parts, and the second begins with the end of the first",
    [cut(WHOLE.slice(0, ONE)), whole(WHOLE.slice(ONE - 80))],
  ],
];

describe("an answer longer than the model's output limit", () => {
  it.each(COURSES)(
    "is whole in --json and in the saved chat when it comes %s",
    async (_how, parts) => {
      const { code, stdout, calls, saved } = await ask(parts, ["--json"]);
      expect({ code, calls }).toEqual({ code: 0, calls: parts.length });
      expect(rows(stdout).at(-1)?.content).toBe(WHOLE);
      expect(saved).toContain(inJson(WHOLE));
    },
  );

  it.each(COURSES)("is whole in --json --events when it comes %s", async (_how, parts) => {
    const { code, stdout } = await ask(parts, ["--json", "--events"]);
    expect(code).toBe(0);
    expect(added(stdout)).toBe(WHOLE);
    expect(rows(stdout).at(-1)).toMatchObject({ type: "run.finished", output: WHOLE });
    expect(rows(stdout).at(-1)).not.toHaveProperty("outputTruncation");
  });

  it("is printed whole and once when it comes in three parts", async () => {
    const { code, stdout } = await ask(COURSES[1]![1]);
    expect(code).toBe(0);
    expect(flat(stdout)).toContain(WHOLE);
    expect(stdout.split("Line 1 ").length).toBe(2);
    expect(stdout).not.toContain("truncated");
  });

  it("says which part comes again when one breaks off: the last one, or the whole answer when there is no other", async () => {
    const second = await ask([
      cut(WHOLE.slice(0, ONE)),
      drops(WHOLE.slice(ONE, TWO)),
      whole(WHOLE.slice(ONE)),
    ]);
    expect(second.stderr).toContain("the last part of the answer broke off and is asked for again");
    expect(second.stderr).not.toContain("the new answer replaces");
    const first = await ask([drops(WHOLE.slice(0, ONE)), whole(WHOLE)]);
    expect(first.stderr).toContain("the new answer replaces the part already printed");
    expect(first.stderr).not.toContain("the last part of the answer broke off");
  });

  it("keeps the first part and the longest try of the second when every try breaks off", async () => {
    const parts = [
      cut(WHOLE.slice(0, ONE)),
      drops(WHOLE.slice(ONE, TWO)),
      ...Array.from({ length: 9 }, () => drops(WHOLE.slice(ONE, ONE + 60))),
    ];
    const { code, saved } = await ask(parts, ["--json", "--max-retries", "1"]);
    expect(code).not.toBe(0);
    expect(saved).toContain(inJson(WHOLE.slice(0, TWO)));
  });

  it("says that it is not complete, and how to get the rest, when it is still cut at the last part", async () => {
    const parts = [
      cut(WHOLE.slice(0, ONE)),
      cut(WHOLE.slice(ONE, TWO)),
      cut(WHOLE.slice(TWO, TWO + 900)),
    ];
    const { stdout, saved, calls } = await ask(parts);
    expect(calls).toBe(3);
    expect(flat(stdout)).toContain(WHOLE.slice(0, TWO + 900));
    expect(flat(stdout)).toContain("truncated: output limit\nThis answer is not complete.");
    expect(saved).toContain(inJson(WHOLE.slice(0, TWO + 900)));
  });

  it("is the value that was written again, when a JSON answer was cut", async () => {
    const names = { names: ["one", "two", "three"], count: 3 };
    const first = JSON.stringify(names).slice(0, 20);
    const value = JSON.stringify(names, null, 1);
    const { stdout, saved } = await ask([cut(first), whole(value)], ["--json", "--events"]);
    expect(rows(stdout).at(-1)).toMatchObject({ output: value });
    expect(saved).toContain(inJson(value));
    const all = rows(stdout);
    const again = all.map((row) => row.type).lastIndexOf("model.retracted");
    const after = all.slice(again).filter((row) => row.type === "model.delta");
    expect(after.map((row) => row.text).join("")).toBe(value);
    const plain = await ask([cut(first), whole(value)]);
    expect(plain.stderr).toContain("wrote its cut-off answer again from the start");
  });

  it("takes nothing back when the model begins a short answer again with the same words", async () => {
    const value = JSON.stringify({ names: ["one", "two", "three"], count: 3 });
    const { stdout, saved } = await ask(
      [cut(value.slice(0, 20)), whole(value)],
      ["--json", "--events"],
    );
    const all = rows(stdout);
    expect(all.at(-1)).toMatchObject({ output: value });
    expect(saved).toContain(inJson(value));
    expect(all.map((row) => row.type)).not.toContain("model.retracted");
    const streamed = all.filter((row) => row.type === "model.delta");
    expect(streamed.map((row) => row.text).join("")).toBe(value);
  });
});
