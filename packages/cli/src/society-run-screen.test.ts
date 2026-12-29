import type { ModelProvider, ModelRequest, SocietyTreeStreamEvent } from "@omega/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cellWidth } from "./chat/cell-width.js";
import {
  isLiveTerminal,
  openRunScreen,
  type RunLimits,
  type SocietyRunScreen,
} from "./society-run-screen.js";

/** A terminal as far as the rows use it: lines, up, to the end of the line, to the end of the screen. */
class Terminal {
  readonly isTTY = true;
  lines: string[] = [""];
  row = 0;
  col = 0;
  raw = "";
  widest = 0;
  constructor(
    public columns = 80,
    public rows = 24,
  ) {}
  write = (text: string): boolean => {
    this.raw += text;
    for (const [part] of text.matchAll(/\u001b\[[?0-9;]*[A-Za-z]|\n|\r|[^\u001b\n\r]+/gu)) {
      const [, count = "", sign] = /^\u001b\[([?0-9;]*)([A-Za-z])$/u.exec(part) ?? [];
      if (part === "\n") {
        this.row += 1;
        this.col = 0;
        this.lines[this.row] ??= "";
      } else if (part === "\r") this.col = 0;
      else if (sign === "A") this.row = Math.max(0, this.row - Number(count));
      else if (sign === "K") this.lines[this.row] = this.lines[this.row]!.slice(0, this.col);
      else if (sign === "J") {
        this.lines[this.row] = this.lines[this.row]!.slice(0, this.col);
        this.lines.length = this.row + 1;
      } else if (sign === undefined) {
        const line = this.lines[this.row]!;
        this.lines[this.row] = line.slice(0, this.col) + part + line.slice(this.col + part.length);
        this.col += part.length;
        this.widest = Math.max(this.widest, cellWidth(this.lines[this.row]!));
      }
    }
    return true;
  };
  /** What the person types stands there without anybody's writing it. */
  readonly echo = this.write;
  get text(): string {
    return this.lines.join("\n").trimEnd();
  }
}

const BEGIN = new Date("2026-12-27T12:00:00Z").getTime();
const NAMES = ["logic-bug-hunter", "pricing-rules-analyst", "state-mutation-reviewer"];
let sequence = 0;
const event = (kind: string, metadata: Record<string, unknown>): SocietyTreeStreamEvent =>
  ({
    protocol: "omega-society-tree-event/v0",
    kind,
    runId: "run",
    nodeId: "node",
    sequence: sequence++,
    timestamp: new Date(Date.now()).toISOString(),
    metadata,
  }) as unknown as SocietyTreeStreamEvent;
const begins = (screen: SocietyRunScreen, index: number, member = index): void =>
  screen.onStreamEvent(
    event("agent.task.delegated", {
      memberId: `agent-${member}-${NAMES[member % 3]}`,
      subtaskId: `subtask-${index + 1}`,
      objective: `Check the file src/part-${index + 1}.js for prices that are rounded twice`,
      role: NAMES[member % 3],
    }),
  );
const ends = (screen: SocietyRunScreen, index: number, ok = true, member = index): void =>
  screen.onStreamEvent(
    event("agent.task.completed", {
      memberId: `agent-${member}-${NAMES[member % 3]}`,
      subtaskId: `subtask-${index + 1}`,
      ok,
      summary: ok ? "Line 33 calls shipping without the percent. The fix is short." : "it broke",
    }),
  );
const open = (
  terminal: Terminal,
  limits: RunLimits = { agents: 5 },
  env: NodeJS.ProcessEnv = {},
): SocietyRunScreen =>
  openRunScreen(terminal, { TERM: "xterm-256color", ...env }, "Find the mistake", "fixed", limits);
const pass = (ms: number): void => void vi.advanceTimersByTime(ms);

const priced: ModelProvider = {
  id: "anthropic",
  supports: ["text"],
  generate: async ({ agent }) => ({
    content:
      agent.id === "society-goal-planner"
        ? JSON.stringify({ subtasks: Array(7).fill({}) })
        : "fine",
    usage: { inputTokens: 3_000, outputTokens: 500 },
  }),
};
const asks = (id: string, instructions = ""): ModelRequest =>
  ({
    agent: { id, name: id, instructions, model: "claude-opus-5-6" },
    messages: [{ role: "user", content: "go" }],
    tools: [],
  }) as unknown as ModelRequest;

describe("the rows of omega society run", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(BEGIN);
    sequence = 0;
  });
  afterEach(() => vi.useRealTimers());

  it("says from the first moment how many work on it, and moves while Omega plans", () => {
    const terminal = new Terminal();
    const screen = open(terminal);
    expect(terminal.text).toBe(
      "Up to 5 agents will work on this. Agents cost more than Omega alone.\n◆ Omega is planning · 0s · Ctrl+C stops",
    );
    pass(4_000);
    expect(terminal.text).toMatch(/\n◆ Omega is planning · 4s · Ctrl\+C stops$/u);
    screen.close();
  });

  it("has a row for each agent: who, what, how it is, since when", () => {
    const terminal = new Terminal(120, 30);
    const screen = open(terminal);
    pass(5_000);
    for (const index of [0, 1, 2]) begins(screen, index);
    pass(7_000);
    ends(screen, 1);
    pass(1_000);
    expect(terminal.text).toMatch(/◆ The team is working · 1 of 3 done · 13s · Ctrl\+C stops/u);
    expect(terminal.text).toMatch(
      /Logic bug hunter +● working +Check the file src\/part-1\.js for prices.* 8s$/mu,
    );
    expect(terminal.text).toMatch(
      /Pricing rules analyst +✓ done +“Line 33 calls shipping without the percent\.” +7s$/mu,
    );
    screen.close();
  });

  it("says what was used and cost, of the limit when there is one, and leaves dollars out without a price", async () => {
    const terminal = new Terminal(120, 30);
    const screen = open(terminal, { agents: 5, usd: 2, tokens: 200_000, ms: 600_000 });
    await screen.provider(priced).generate(asks("society-roster-planner"));
    begins(screen, 0);
    pass(1_000);
    expect(terminal.text).toMatch(/1s, at most 10m · Ctrl/u);
    expect(terminal.text).toMatch(/\$0\.0\d+ of \$2\.00 · 4k of 200,000 tokens$/u);
    screen.close();

    const other = new Terminal(120, 30);
    const unpriced = open(other);
    await unpriced.provider({ ...priced, id: "own-server" }).generate({
      ...asks("society-roster-planner"),
      agent: { ...asks("x").agent, model: "my-model" },
    });
    pass(1_000);
    expect(other.text).toMatch(/\n {2}4k tokens$/u);
    expect(other.text).not.toContain("$");
    unpriced.close();
  });

  it("knows how many parts were planned, also those that have not begun", async () => {
    const terminal = new Terminal();
    const screen = open(terminal);
    await screen.provider(priced).generate(asks("society-goal-planner"));
    for (const index of [0, 1]) begins(screen, index);
    ends(screen, 0);
    pass(200);
    expect(terminal.text).toContain("1 of 7 done");
    screen.close();
  });

  it("says that Omega puts the answers together once all of them are there", async () => {
    const terminal = new Terminal();
    const screen = open(terminal);
    begins(screen, 0);
    ends(screen, 0);
    void screen
      .provider({ ...priced, generate: () => new Promise(() => undefined) })
      .generate(asks("society-synthesizer"));
    pass(3_000);
    expect(terminal.text).toMatch(/◆ Omega puts the answers together · 3s · Ctrl\+C stops/u);
    screen.close();
  });

  it.each([
    [200, 50],
    [80, 24],
    [60, 20],
    [44, 24],
    [30, 16],
  ])("never leaves a window of %i by %i, however many work", (columns, rows) => {
    const terminal = new Terminal(columns, rows);
    const screen = open(terminal);
    const above = terminal.lines.findIndex((line) => line.startsWith("◆"));
    for (let index = 0; index < 60; index += 1) begins(screen, index);
    pass(1_000);
    for (let index = 0; index < 60; index += 2) ends(screen, index, index % 8 !== 0);
    pass(1_000);
    expect(terminal.widest).toBeLessThan(columns);
    expect(terminal.lines.length - 1 - above).toBeLessThan(rows);
    expect(terminal.text).toMatch(/of 60 done|\d+ of \d+/u);
    screen.close();
  });

  it("cuts no word in the middle", () => {
    const terminal = new Terminal(80, 24);
    const screen = open(terminal);
    for (let index = 0; index < 12; index += 1) begins(screen, index);
    pass(1_000);
    const words = new Set("task Check the file for prices that are rounded twice".split(" "));
    for (const [, word] of terminal.text.matchAll(/ “?([\w./-]+)…/gu))
      expect(
        words.has(word!) ||
          /^src\/part-\d+\.js$/u.test(word!) ||
          NAMES.join("-").includes(word!.toLowerCase()),
        word,
      ).toBe(true);
    screen.close();
  });

  it("lets others write above the rows, and waits while a question to the person is open", async () => {
    const terminal = new Terminal();
    const screen = open(terminal);
    begins(screen, 0);
    pass(200);
    screen.stderr.write("a word from somewhere else\n");
    expect(terminal.text).toMatch(/alone\.\na word from somewhere else\n◆ One agent is working/u);
    let answer = (): void => undefined;
    const asked = screen.whileAsking(async () => {
      screen.stderr.write("May it read notes.txt? [y/N] ");
      await new Promise<void>((resolve) => {
        answer = resolve;
      });
      return true;
    });
    pass(5_000);
    expect(terminal.text).toMatch(/May it read notes\.txt\? \[y\/N\]$/u);
    terminal.echo("y\n");
    answer();
    await expect(asked).resolves.toBe(true);
    expect(terminal.text).toMatch(/\[y\/N\] y\n◆ One agent is working/u);
    screen.close();
  });

  it("does not take the rows away for a check that asks nobody", async () => {
    const terminal = new Terminal();
    const screen = open(terminal);
    await screen.whileAsking(async () => {
      pass(2_000);
      expect(terminal.text).toContain("◆ Omega is planning · 2s");
    });
    screen.close();
  });

  it("stays as it was at the end: who did what, how long it took and what it cost", async () => {
    const terminal = new Terminal(120, 30);
    const screen = open(terminal);
    await screen.provider(priced).generate(asks("society-roster-planner"));
    for (const index of [0, 1]) begins(screen, index);
    pass(60_000);
    for (const index of [0, 1]) ends(screen, index);
    pass(101_000);
    screen.end({ interrupted: false, delivered: true })();
    expect(terminal.text).toMatch(
      /◆ 2 agents worked and Omega wrote the answer in 2m 41s\. The team cost \$0\.0\d+\./u,
    );
    expect(terminal.text).toMatch(/Logic bug hunter +✓ done +“Line 33/u);
    expect(terminal.text).not.toContain("Ctrl+C");
    const { text } = terminal;
    pass(10_000);
    screen.end({ interrupted: true, delivered: false })();
    expect(terminal.text).toBe(text);
  });

  it("says why it is not finished, and who was done by then", () => {
    const stopped = new Terminal();
    const first = open(stopped);
    for (const index of [0, 1, 2]) begins(first, index);
    pass(40_000);
    ends(first, 0);
    first.end({ interrupted: true, delivered: false, why: "interrupted" })();
    expect(stopped.text).toMatch(/◆ Stopped by you after 40s\. 1 of 3 agents was done\./u);

    const late = new Terminal();
    const second = open(late);
    pass(5_000);
    second.end({ interrupted: false, delivered: false, why: "the time limit of 5s was reached" })();
    expect(late.text).toMatch(/◆ Not finished: the time limit of 5s was reached, after 5s\.$/u);
  });

  it("tells the parts that have not begun, also when it was stopped before them", async () => {
    const terminal = new Terminal();
    const screen = open(terminal);
    await screen.provider(priced).generate(asks("society-goal-planner"));
    for (const index of [0, 1, 2]) begins(screen, index);
    pass(200);
    expect(terminal.text).toMatch(/◆ The team is working · 0 of 7 done, 4 to come · 0s · Ctrl/u);
    ends(screen, 0);
    screen.end({ interrupted: true, delivered: false })();
    expect(terminal.text).toContain("◆ Stopped by you after 0s. 1 of 7 parts was done.");
  });

  const planner: ModelProvider = {
    ...priced,
    generate: async () => ({
      content: JSON.stringify({
        subtasks: [0, 1, 2].map((index) => ({
          id: `subtask-${index + 1}`,
          owner: `agent-${index}-${NAMES[index]}`,
          objective: "Join both sets of findings",
          dependsOn: index === 2 ? ["subtask-1", "subtask-2"] : [],
        })),
      }),
    }),
  };

  it.each([120, 80, 60])(
    "has a row for a part that waits for others, from the beginning (%i columns)",
    async (columns) => {
      const terminal = new Terminal(columns, 30);
      const screen = open(terminal);
      await screen.provider(planner).generate(asks("society-goal-planner"));
      for (const index of [0, 1]) begins(screen, index);
      pass(3_000);
      expect(terminal.text).toMatch(/◆ The team is working · 0 of 3 done · 3s/u);
      expect(terminal.text).not.toContain("to come");
      expect(terminal.text).toMatch(/ └ Part 3 +○ waiting/u);
      expect(terminal.text).toContain("for both others · Join both sets of findings");
      ends(screen, 0);
      pass(1_000);
      expect(terminal.text).toMatch(/○ waiting[^◆]* for Pricing rules analyst/u);
      ends(screen, 1);
      begins(screen, 2);
      pass(1_000);
      expect(terminal.text).toMatch(/ └ State mutation reviewer +● working/u);
      expect(terminal.text).not.toContain("○ waiting");
      screen.close();
    },
  );

  it("does not count the lines of a result, which nobody can open here, also when that is cut", () => {
    for (let columns = 60; columns <= 130; columns += 1) {
      const terminal = new Terminal(columns, 30);
      const screen = open(terminal);
      begins(screen, 0);
      screen.onStreamEvent(
        event("agent.task.completed", {
          memberId: "agent-0-logic-bug-hunter",
          subtaskId: "subtask-1",
          ok: true,
          summary: "addLine() changes its input when a product is repeated\n\none\ntwo\nthree",
        }),
      );
      screen.end({ interrupted: false, delivered: true })();
      const row = terminal.text.split("\n").find((line) => line.includes("addLine()"));
      expect(row).not.toContain("·");
      expect(row).not.toContain("”…");
    }
  });

  it("says that a part was never begun when it was stopped before it", async () => {
    const terminal = new Terminal(120, 30);
    const screen = open(terminal);
    await screen.provider(planner).generate(asks("society-goal-planner"));
    for (const index of [0, 1]) begins(screen, index);
    pass(3_000);
    screen.end({ interrupted: true, delivered: false })();
    expect(terminal.text).toMatch(/ └ Part 3 +– not begun +–/u);
    // What a provider does not count is not named.
    expect(terminal.text).toMatch(/◆ Stopped by you after 3s\. 0 of 3 parts were done\.$/u);
  });

  it("says that a run cost at least so much when an agent was cut off, whose request nobody counted", async () => {
    const cases = [
      [
        { interrupted: true, delivered: false },
        1,
        /◆ Stopped by you .* cost at least \$0\.0\d+\.$/u,
      ],
      [
        { interrupted: false, delivered: false, why: "the time limit" },
        1,
        / cost at least \$0\.0\d+\.$/u,
      ],
      [{ interrupted: false, delivered: true }, 2, / cost \$0\.0\d+\.$/u],
    ] as const;
    for (const [how, finished, sentence] of cases) {
      const terminal = new Terminal(200, 30);
      const screen = open(terminal);
      await screen.provider(priced).generate(asks("society-roster-planner"));
      for (const index of [0, 1]) begins(screen, index);
      for (let index = 0; index < finished; index += 1) ends(screen, index);
      screen.end(how)();
      expect(terminal.text).toMatch(sentence);
    }
  });

  it("tells how it went below an answer that is longer than the window", () => {
    const terminal = new Terminal(100, 10);
    const screen = open(terminal);
    begins(screen, 0);
    pass(3_000);
    ends(screen, 0);
    const say = screen.end({ interrupted: false, delivered: true });
    expect(terminal.text).not.toContain("wrote the answer");
    terminal.write(`\n${"a line of the answer\n".repeat(30)}`);
    say(terminal);
    say(terminal);
    expect(terminal.text).toMatch(
      /a line of the answer\n\n◆ 1 agent worked and Omega wrote the answer in 3s\.$/u,
    );
  });

  it("does not say that Omega wrote the answers of a tree, which stand there as they came", () => {
    const [several, one] = [new Terminal(), new Terminal()];
    for (const [terminal, members] of [
      [several, [0, 1]],
      [one, [0, 0]],
    ] as const) {
      const env = { TERM: "xterm-256color" };
      const screen = openRunScreen(terminal, env, "Find the mistake", "tree", { agents: 5 });
      members.forEach((member, index) => begins(screen, index, member));
      pass(3_000);
      members.forEach((member, index) => ends(screen, index, true, member));
      screen.end({ interrupted: false, delivered: true })();
    }
    expect(several.text).toContain("◆ 2 agents answered in 3s.");
    expect(one.text).toContain("◆ 1 agent did 2 parts in 3s.");
  });

  it("counts one agent with several parts as one", () => {
    const terminal = new Terminal(120, 30);
    const screen = open(terminal, { agents: 1 });
    expect(terminal.text).toMatch(/^One agent will work on this\.\n/u);
    for (const index of [0, 1, 2]) begins(screen, index, 0);
    pass(200);
    expect(terminal.text).toContain("One agent is working · 0 of 3 done");
    for (const index of [0, 1, 2]) ends(screen, index, true, 0);
    screen.end({ interrupted: false, delivered: true })();
    expect(terminal.text).toContain("1 agent did 3 parts and Omega wrote the answer");
  });

  it("hides a key that an agent wrote", () => {
    // Made up, and in two pieces: a search for keys must not find one here.
    const key = ["ghp", "aB3dE5fG7hJ9kL2mN4pQ6rS8tU1vW3xY5zA7"].join("_");
    const terminal = new Terminal(200, 30);
    const screen = open(terminal);
    begins(screen, 0);
    screen.onStreamEvent(
      event("agent.task.completed", {
        memberId: "agent-0-logic-bug-hunter",
        subtaskId: "subtask-1",
        ok: true,
        summary: `The key is ${key} in a file`,
      }),
    );
    pass(200);
    expect(terminal.raw).toContain("The key is");
    expect(terminal.raw).not.toContain(key);
    screen.close();
  });

  it("has no colour with NO_COLOR, and is no screen in CI, in a pipe and on a dumb terminal", () => {
    const terminal = new Terminal();
    const screen = open(terminal, { agents: 5 }, { NO_COLOR: "1" });
    begins(screen, 0);
    pass(1_000);
    expect(terminal.raw).not.toMatch(/\u001b\[[0-9;]*m/u);
    screen.close();
    expect(isLiveTerminal(terminal, { TERM: "xterm" })).toBe(true);
    expect(isLiveTerminal(terminal, { TERM: "xterm", CI: "true" })).toBe(false);
    expect(isLiveTerminal(terminal, { TERM: "dumb" })).toBe(false);
    expect(isLiveTerminal({ write: () => true }, { TERM: "xterm" })).toBe(false);
  });

  it("asks the bin for what its masker holds back, so that no half sign runs into the answer", () => {
    const calls: string[] = [];
    const stream = {
      isTTY: true,
      columns: 80,
      rows: 24,
      write: () => void calls.push("write"),
      flushPendingOutput: () => void calls.push("flush"),
    };
    const screen = openRunScreen(stream, { TERM: "xterm" }, "x", "fixed", {});
    screen.end({ interrupted: false, delivered: true })();
    expect(calls.length).toBeGreaterThan(3);
    expect(calls.every((call, at) => call === (at % 2 === 0 ? "write" : "flush"))).toBe(true);
  });

  it("keeps what somebody writes straight on the terminal, and no row stands twice", () => {
    const terminal = new Terminal(100, 24);
    const screen = open(terminal);
    begins(screen, 0);
    begins(screen, 1);
    pass(1_200);
    for (const seconds of [40, 80]) {
      terminal.write(`omega: Anthropic is overloaded; trying again in ${seconds} seconds.\n`);
      pass(1_200);
    }
    expect(terminal.text.match(/◆/gu)).toHaveLength(1);
    ends(screen, 0);
    ends(screen, 1);
    screen.end({ interrupted: false, delivered: true })();
    expect(terminal.text).toMatch(
      /alone\.\nomega: .* 40 seconds\.\nomega: .* 80 seconds\.\n +time\n[^◆]+\n◆ 2 agents worked/u,
    );
    expect(terminal.text.match(/Logic bug hunter/gu)).toHaveLength(1);
    terminal.write("the answer\n");
    expect(terminal.text).toMatch(/\nthe answer$/u);
  });

  it("gives the terminal its own writer back, and leaves one that somebody put round it", () => {
    const terminal = new Terminal();
    const { write } = terminal;
    open(terminal).close();
    expect(terminal.write).toBe(write);
    const screen = open(terminal);
    const rowsOf = terminal.write;
    const theirs = (text: string): boolean => rowsOf(text.toUpperCase());
    terminal.write = theirs;
    screen.close();
    expect(terminal.write).toBe(theirs);
    terminal.write("still there\n");
    expect(terminal.text).toMatch(/\nSTILL THERE$/u);
  });

  it("lets no sign that a terminal obeys through in a reason or a sentence", () => {
    const terminal = new Terminal(200, 30);
    const screen = open(terminal);
    const odd = "a\u0000\u001b[2J\u001b]0;title\u0007b\nc";
    screen.note(odd);
    screen.end({ interrupted: false, delivered: false, why: odd })();
    expect(terminal.raw).not.toMatch(/\u001b\[2J|\u001b\]0;|\u0007|\u0000/u);
    expect(terminal.text).toMatch(/◆ Not finished: a.*c, after 0s\./u);
  });

  it("never costs the answer: a drawing that fails ends the rows, not the run", () => {
    const terminal = new Terminal();
    const screen = open(terminal);
    const works = terminal.columns;
    Object.defineProperty(terminal, "columns", {
      get: () => {
        throw new Error("the window is gone");
      },
    });
    expect(() => pass(3_000)).not.toThrow();
    expect(() => screen.end({ interrupted: false, delivered: true })).not.toThrow();
    expect(works).toBe(80);
  });
});
