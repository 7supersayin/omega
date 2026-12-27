/**
 * A turn whose model makes one call again and again until Omega stops the run, through the real chat command: it ends with
 * a last answer, and everybody can read that it is not finished, and which step came again.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  InMemoryDurableRunStore,
  InMemoryMemoryStore,
  type ModelProvider,
  type ModelRequest,
  type ModelResponse,
} from "@omega/core";
import { afterAll, describe, expect, it, vi } from "vitest";
import { chatCommand } from "../chat-command.js";

vi.setConfig({ testTimeout: 60_000 });

const scratch = mkdtempSync(path.join(tmpdir(), "omega-circles-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const PLAN = {
  kind: "plan",
  goal: "look",
  steps: [1, 2].map((id) => ({
    id,
    title: `part ${id}`,
    intent: "look at f0.txt",
    risk: "low",
    reversible: true,
  })),
};

const LAST = "The file says text 0. What to do with it is missing.";

/** Reads f0.txt on every request of a turn about "f0", and says `beside` next to the call, until it has no tools. */
class CirclingProvider implements ModelProvider {
  readonly id = "fixture-circles";
  readonly supports = ["text"] as const;
  calls = 0;
  /** Every request, also one that asks again for a fitting answer. */
  requests = 0;
  /** What the turn after the circle was sent. */
  readonly asked: string[] = [];
  constructor(
    private readonly beside = "",
    private readonly plan: object = PLAN,
  ) {}

  async generate(request: ModelRequest): Promise<ModelResponse> {
    this.requests += 1;
    const asked = [...request.messages].reverse().find((message) => message.role === "user");
    const text = JSON.stringify(asked?.content ?? "");
    if (request.toolChoice === "none") return { content: LAST };
    if (text.includes("step-by-step PLAN")) return { content: JSON.stringify(this.plan) };
    if (!text.includes("f0") && !text.includes("continue") && !text.includes("[tool")) {
      if (text.includes("learn")) this.asked.push(JSON.stringify(request.messages));
      return { content: "VERDICT: CORRECT" };
    }
    this.calls += 1;
    if (this.calls > 90) return { content: "ran away" };
    const call = { id: `call-${this.calls}`, name: "file_read", arguments: { path: "f0.txt" } };
    return { content: this.beside, toolCalls: [call] };
  }
}

async function chat(
  args: string[],
  provider: ModelProvider,
  options: {
    stdin?: string[] | ((stdout: () => string) => AsyncIterable<string>);
    terminal?: boolean;
    env?: Record<string, string>;
  } = {},
): Promise<{ stdout: string; stderr: string; code: number }> {
  const workspace = mkdtempSync(path.join(scratch, "ws-"));
  const home = mkdtempSync(path.join(scratch, "home-"));
  writeFileSync(path.join(workspace, "f0.txt"), "text 0\n");
  const chunks: string[] = [];
  const errors: string[] = [];
  const terminal = options.terminal === true;
  async function* lines(): AsyncIterable<string> {
    if (typeof options.stdin === "function") yield* options.stdin(() => chunks.join(""));
    else yield* options.stdin ?? [];
  }
  const code = await chatCommand(["--yolo", "--trust-directory", "trusted", ...args], {
    stdout: {
      ...(terminal ? { isTTY: true } : {}),
      write: (value: string) => (chunks.push(value), true),
    },
    stderr: { write: (value: string) => (errors.push(value), true) },
    isTty: terminal,
    color: false,
    env: {
      PATH: process.env.PATH ?? "/usr/bin:/bin",
      HOME: home,
      OMEGA_HOME: path.join(home, ".omega"),
      OMEGA_NO_UPDATE_CHECK: "1",
      ...options.env,
    },
    workspace,
    memory: new InMemoryMemoryStore(),
    sessionStore: new InMemoryDurableRunStore(),
    provider,
    ...(options.stdin !== undefined ? { stdin: lines(), stdinIsTty: terminal } : {}),
  });
  return { stdout: chunks.join(""), stderr: errors.join(""), code };
}

const records = (stdout: string): Record<string, unknown>[] =>
  stdout
    .split("\n")
    .filter((line) => line.startsWith("{"))
    .map((line) => JSON.parse(line));

const NOT_FINISHED = "Not finished: the last steps brought nothing new, so Omega stopped.";
const LINE = `${NOT_FINISHED} The same step came 34 times: reading 1 file.`;
const noProgress = {
  message:
    "The run was stopped before it finished: the model made the same file_read call 34 times and learned nothing new from it.",
  repeatedCall: { toolName: "file_read", times: 34 },
};

describe("a turn that was stopped for going in circles", () => {
  it("gives a script the last answer, and says on stderr that it is not finished, and why", async () => {
    const provider = new CirclingProvider("I am still looking.");
    const { stdout, stderr, code } = await chat(["read f0"], provider);
    expect({ calls: provider.calls, code }).toEqual({ calls: 34, code: 0 });
    expect(stdout).toContain(LAST);
    expect(stdout).not.toContain("Not finished");
    expect(stderr).toContain(`${LINE}\n`);
  });

  it("adds the reason to the --json record", async () => {
    const { stdout, code } = await chat(["--json", "read f0"], new CirclingProvider());
    expect(code).toBe(0);
    expect(records(stdout).at(-1)).toMatchObject({
      content: LAST,
      stopReason: "completed",
      noProgress,
    });
  });

  it("adds the reason to run.finished of --events, whose status stays completed", async () => {
    const { stdout, code } = await chat(
      ["--json", "--events", "read f0"],
      new CirclingProvider("I am still looking."),
    );
    expect(code).toBe(0);
    const finished = records(stdout).filter((event) => event.type === "run.finished");
    expect(finished).toHaveLength(1);
    expect(finished[0]).toMatchObject({ status: "completed", output: LAST, noProgress });
  });

  it("does not ask again for --output-schema, and says why nothing fits", async () => {
    const schema = path.join(scratch, "schema.json");
    writeFileSync(schema, JSON.stringify({ type: "object", required: ["n"] }));
    const asked = async (...flags: string[]) => {
      const provider = new CirclingProvider("I am still looking.");
      const result = await chat([...flags, "--output-schema", schema, "read f0"], provider);
      expect({ requests: provider.requests, code: result.code }).toEqual({ requests: 35, code: 2 });
      return result;
    };
    const text = await asked();
    expect(text.stdout).toContain("Output failed --output-schema validation");
    expect(text.stdout).not.toContain("Not finished");
    expect(text.stderr).toContain(LINE);
    expect(records((await asked("--json")).stdout).at(-1)).toMatchObject({
      ok: false,
      code: "OMEGA_OUTPUT_SCHEMA_MISMATCH",
      output: LAST,
      noProgress,
    });
  });

  it("says it for the turn after `go on` too, and with the guard off", async () => {
    const provider = new CirclingProvider();
    const { stderr } = await chat([], provider, { stdin: ["read f0", "go on, continue"] });
    expect(stderr.split(NOT_FINISHED)).toHaveLength(3);
    expect(provider.calls).toBe(68);
    const off = await chat(["read f0"], new CirclingProvider(), {
      env: { OMEGA_TOOL_REPETITION_GUARD: "off" },
    });
    expect(off.stderr).toContain(LINE);
  });

  it("tells a person at the prompt in one line below the answer", async () => {
    const { stdout } = await chat([], new CirclingProvider("I am still looking."), {
      stdin: ["read f0"],
      terminal: true,
      env: { OMEGA_TOOL_REPETITION_GUARD: "off" },
    });
    expect(stdout.replace(/\s+/gu, " ")).toMatch(
      /Not finished: the last steps brought nothing new, so Omega stopped\. The same step came 3\d times: reading 1 file\. Write "go on" to let it try again\./u,
    );
    expect(stdout).toContain("The file says text 0.");
    expect(stdout).not.toContain("ended without an answer");
  });
});

describe("a stopped turn whose model gives no last answer", () => {
  /** Asked for its last answer, the model says nothing, or wants to look once more. */
  const without = (last: "nothing" | "one more call") => {
    const provider = new CirclingProvider("I am still looking.");
    const generate = provider.generate.bind(provider);
    const sent: ModelRequest[] = [];
    vi.spyOn(provider, "generate").mockImplementation(async (request) => {
      sent.push(request);
      if (request.toolChoice !== "none") return generate(request);
      if (last === "nothing") return { content: "" };
      const call = { id: `more-${sent.length}`, name: "file_read", arguments: { path: "f0.txt" } };
      return { content: "I am still looking.", toolCalls: [call] };
    });
    return { provider, sent };
  };

  it.each(["nothing", "one more call"] as const)("fails for a script (%s)", async (last) => {
    const text = await chat(["read f0"], without(last).provider);
    expect(text.code).toBe(1);
    expect(text.stdout).toContain(`The message failed: ${LINE}\n`);
    expect((text.stdout + text.stderr).split(NOT_FINISHED)).toHaveLength(2);

    const json = await chat(["--json", "read f0"], without(last).provider);
    expect(json.code).toBe(1);
    const record = records(json.stdout).at(-1);
    expect(record).toMatchObject({ error: LINE });
    expect(record).not.toHaveProperty("content");

    const events = await chat(["--json", "--events", "read f0"], without(last).provider);
    expect(events.code).toBe(1);
    const finished = records(events.stdout).filter((event) => event.type === "run.finished");
    expect(finished).toHaveLength(1);
    expect(finished[0]).toMatchObject({ status: "failed" });
    expect(JSON.stringify(finished[0])).toContain(LINE);
  });

  it.each([
    ["nothing", false],
    ["one more call", false],
    ["nothing", true],
    ["one more call", true],
  ] as const)("lets the next message go on (%s, at a terminal: %s)", async (last, terminal) => {
    const { provider, sent } = without(last);
    const { stdout } = await chat([], provider, {
      stdin: ["read f0", "what did you learn?"],
      terminal,
      env: { OMEGA_TOOL_REPETITION_GUARD: "off" },
    });
    const { messages } = sent.at(-1)!;
    const answered = new Set(messages.flatMap((message) => message.toolCallId ?? []));
    for (const { role, content, toolCalls = [] } of messages) {
      if (role === "assistant" && toolCalls.length === 0) expect(content).not.toBe("");
      expect(toolCalls.filter(({ id }) => !answered.has(id))).toEqual([]);
    }
    if (!terminal) return;
    // A person reads one line and how to go on, and no failure of the model to look into.
    const shown = stdout.replace(/\s+/gu, " ");
    expect(shown).toMatch(/Not finished: .* came 3\d times: reading 1 file\. Write "go on"/u);
    expect(shown).not.toContain("Details withheld");
  });

  it("is no result of /delegate and no step of /plan", async () => {
    const delegated = await chat([], without("one more call").provider, {
      stdin: ["/delegate researcher read f0"],
    });
    expect(delegated.stdout).toContain(LINE);
    const { provider } = without("nothing");
    const { stdout } = await chat(["--json"], provider, { stdin: ["/plan read f0"] });
    const done = records(stdout).find((record) => record.planExecution !== undefined);
    expect(done?.planExecution).toMatchObject({
      steps: [
        { id: 1, status: "failed" },
        { id: 2, status: "blocked" },
      ],
    });
    expect(JSON.stringify(done)).toContain(LINE);
  });
});

describe("a slash command whose model was stopped for going in circles", () => {
  it("/delegate hands on its last answer, and that it is not finished", async () => {
    const provider = new CirclingProvider("I am still looking.");
    const { stdout } = await chat(["--json"], provider, {
      stdin: ["/delegate researcher read f0", "what did you learn?"],
    });
    const receipt = records(stdout).find((record) => record.delegate !== undefined)?.delegate;
    expect(receipt).toMatchObject({
      ok: false,
      status: "stopped",
      result: LAST,
      reason: noProgress.message,
    });
    // The next turn reads both.
    expect(provider.asked.join("")).toContain(`${LAST}\\n\\n${LINE}`);
    const text = await chat([], new CirclingProvider("I am still looking."), {
      stdin: ["/delegate researcher read f0"],
    });
    expect(text.stdout).toContain(LAST);
    expect(text.stdout).toContain(LINE);
  });

  it.each([
    ["in order", PLAN],
    [
      "with dependencies",
      { ...PLAN, steps: [PLAN.steps[0], { ...PLAN.steps[1], dependsOn: [1] }] },
    ],
  ])("/plan %s: the step is failed and the next one does not run", async (_name, plan) => {
    const provider = new CirclingProvider("I am still looking.", plan);
    const { stdout } = await chat(["--json"], provider, { stdin: ["/plan read f0"] });
    expect(provider.calls).toBe(34);
    const done = records(stdout).find((record) => record.planExecution !== undefined);
    expect(done?.planExecution).toMatchObject({
      steps: [
        { id: 1, status: "failed", detail: `${LINE} ${LAST}` },
        { id: 2, status: "blocked", detail: "blocked by step 1" },
      ],
    });
    const text = await chat([], new CirclingProvider("I am still looking.", plan), {
      stdin: ["/plan read f0"],
    });
    expect(text.stdout).toContain(`✗ step 1 failed — ${LINE}`);
    expect(text.stdout).toContain("/plan retry runs the stopped step again");
    const next = new CirclingProvider("I am still looking.", plan);
    await chat(["--json"], next, { stdin: ["/plan read f0", "what did you learn?"] });
    expect(next.asked.join("")).toContain(`${LAST}\\n\\n${LINE}`);
  });

  it("/plan does not run the draft of a stopped turn, and says why there is none", async () => {
    // The last answer reads as a plan, but the model was not done with it.
    const provider = new CirclingProvider();
    vi.spyOn(provider, "generate").mockImplementation(async ({ toolChoice }) => {
      if (toolChoice === "none") return { content: JSON.stringify(PLAN) };
      provider.calls += 1;
      const call = { id: `c${provider.calls}`, name: "file_read", arguments: { path: "f0.txt" } };
      return { content: "", toolCalls: [call] };
    });
    const { stdout } = await chat(["--json"], provider, { stdin: ["/plan read f0"] });
    expect(provider.calls).toBe(34);
    expect(records(stdout).at(-1)).toMatchObject({
      plan: "error",
      error: `${LINE} Nothing was run.`,
    });
  });

  it("/background ends with the last answer of the lane, and that it is not finished", async () => {
    const done = (stdout: string) => stdout.includes('"status":"done"');
    const { stdout } = await chat(["--json"], new CirclingProvider("I am still looking."), {
      async *stdin(stdout) {
        yield "/background researcher read f0";
        for (let look = 0; look < 200 && !done(stdout()); look += 1) {
          await new Promise((resolve) => setTimeout(resolve, 50));
          yield "/task bg-1 --json";
        }
      },
    });
    const last = stdout.slice(stdout.lastIndexOf('"status":"done"'));
    expect(done(stdout)).toBe(true);
    expect(last).toContain(LAST);
    expect(last).toContain(NOT_FINISHED);
  });

  it("/btw shows its last answer, and that it is not finished", async () => {
    const { stdout } = await chat(["--json"], new CirclingProvider("I am still looking."), {
      stdin: ["/btw what is in f0?"],
    });
    const { sideAnswer } = records(stdout).find((record) => record.sideAnswer !== undefined)!;
    expect(sideAnswer).toMatchObject({ answer: `${LAST}\n\n${LINE}` });
    const text = await chat([], new CirclingProvider("I am still looking."), {
      stdin: ["/btw what is in f0?"],
    });
    expect(text.stdout).toContain(LAST);
    expect(text.stdout).toContain(LINE);
  });
});
