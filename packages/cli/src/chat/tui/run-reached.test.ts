import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { amountIn } from "./command-amount.js";
import { listOf, tryWords } from "./run-reached.js";
import { createRunTally, type RunTally } from "./run-status.js";
import type { PlannedStep } from "./run-state.js";
import type { TuiTool } from "./types.js";

const open: RunTally[] = [];
beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  for (const tally of open.splice(0)) tally.dispose();
  vi.useRealTimers();
});

function chat(columns = 112, rows = 40): RunTally {
  const tally = createRunTally();
  open.push(tally);
  tally.fitTo({ columns, rows, calm: false, key: true });
  tally.asked("sigend in");
  tally.status({ busy: true, statusLabel: "thinking" });
  return tally;
}
let ids = 0;
function run(tally: RunTally, tool: Partial<TuiTool> & { name: string }, ms = 6_000): void {
  const id = `call-${(ids += 1)}`;
  tally.step({ id, name: tool.name, state: "running", detail: tool.detail ?? "", ...(tool.detail === undefined ? {} : { call: tool.detail }) });
  vi.advanceTimersByTime(ms);
  tally.step({ state: "ok", elapsedMs: ms, ...tool, id });
}
const read = (file: string) => ({
  name: "file_read",
  detail: file,
  output: "a",
  summary: "1 line",
});
const edit = (file: string) => ({
  name: "edit_file",
  detail: file,
  output: `diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n@@ -1,1 +1,1 @@\n-a\n+b`,
  summary: "done",
});
const shell = (command: string, output = "ok") => ({
  name: "shell",
  detail: command,
  output,
  raw: JSON.stringify({ exitCode: 0 }),
  summary: `exit 0 · ${output}`,
});
const fails = (command: string, output: string) =>
  ({ ...shell(command, output), state: "failed", summary: `exit 1 · ${output}` }) as const;
let texts = 0;
const says = (tally: RunTally, text: string): void =>
  void tally.message({ id: `a-seg-${(texts += 1)}`, role: "assistant", text });
/** The rows with words above the live row, without their times. */
function above(tally: RunTally): string[] {
  vi.advanceTimersByTime(6_000);
  return tally
    .getSnapshot()
    .rows.filter(({ first, look, text }) => !first && look !== "below" && text !== "")
    .map(({ text }) => text.replace(/ · (?:\d+m )?\d+s$/u, ""));
}

describe("what was done", () => {
  it("each step with its result, below what Omega said before it", () => {
    const tally = chat();
    run(tally, read("src/login.ts"));
    says(tally, "The session cookie was set twice. I'll fix login.ts now.");
    run(tally, edit("src/login.ts"));
    run(tally, { name: "grep", detail: "cookie in src", output: "x", summary: "4 matches" });
    run(tally, { name: "file_delete", detail: "src/old.ts", output: "done", summary: "done" });
    run(tally, shell("npm test", "Tests  14 passed (14)"));
    expect(above(tally)).toEqual([
      "Read src/login.ts · 1 line",
      "The session cookie was set twice. I'll fix login.ts now.",
      "Changed src/login.ts · +1 -1",
      'Searched "cookie" in src · 4 matches',
      "Deleted src/old.ts",
      "Ran npm test · 14 tests pass",
    ]);
  });

  const after = (...steps: (Partial<TuiTool> & { name: string })[]): string => {
    const tally = chat();
    for (const step of steps) run(tally, step);
    run(tally, read("last.ts"));
    return above(tally).slice(0, -1).join(" | ");
  };
  it("tests pass only when they said that some ran, and nothing hides how they ended", () => {
    expect(after(shell("npm test", "Tests  12 passed (12)"))).toBe("Ran npm test · 12 tests pass");
    expect(after(fails("npm test", "Tests  2 failed | 10 passed (12)"))).toBe(
      "Ran npm test · failed: 2 of 12 tests",
    );
    // The script behind it ends without an error all the same.
    expect(after(shell("npm test", "Tests  2 failed | 10 passed (12)"))).toBe(
      "Ran npm test · 2 of 12 tests fail",
    );
    for (const none of [
      shell("npm test", "no tests found"),
      shell("npm test", "0 passed"),
      shell("npm test", ""),
      shell("npm run build", "done"),
    ])
      expect(after(none), none.detail).not.toContain("pass");
  });

  it("a step that did not run, and one that was cut off, say so in the same column", () => {
    const no = "Tool shell was declined — you chose deny on its approval card.";
    expect(after({ ...shell("npm install left-pad"), state: "failed", output: no })).toBe(
      "Not run npm install left-pad · you said no",
    );
  });

  it("older steps are one row that keeps their names, and its last parts matter most", () => {
    const tally = chat(112, 24);
    run(tally, read("src/checkout.js"));
    run(tally, read("src/mail.js"));
    run(tally, { name: "grep", detail: "mail", output: "x", summary: "4 matches" });
    run(tally, edit("src/checkout.js"));
    run(tally, fails("npm run types", 'npm error Missing script: "types"'));
    for (let i = 0; i < 12; i += 1) {
      says(tally, `Now part ${i}.`);
      run(tally, edit(`part${i % 2}.js`));
    }
    const [first] = above(tally);
    expect(first).toMatch(/^\d+ earlier steps: read checkout\.js and mail\.js, searched, changed 3 files, npm run types failed$/u);
    tally.fitTo({ columns: 44, rows: 24, calm: false, key: true });
    expect(above(tally)[0]).toMatch(/^\d+ earlier steps: npm run types failed$/u);
  });

  it("a command that works later is no failure any more", () => {
    const tally = chat(112, 24);
    run(tally, fails("npm run types", "error TS2322"));
    run(tally, shell("npm run types", ""));
    for (let i = 0; i < 12; i += 1) {
      says(tally, `Now part ${i}.`);
      run(tally, edit(`part${i}.js`));
    }
    expect(above(tally)[0]).toMatch(/^\d+ earlier steps: /u);
    expect(above(tally)[0]).not.toContain("failed");
  });

  it("the rows never get fewer while it works, and never more than a third of the window", () => {
    for (const [rows, most] of [
      [60, 23],
      [40, 17],
      [30, 13],
      [24, 11],
      [16, 8],
    ] as const) {
      const tally = chat(112, rows);
      let before = 0;
      for (let i = 0; i < 60; i += 1) {
        if (i % 9 === 4) says(tally, `The fault is on page ${i}. Now I check the next one.`);
        const steps = [read(`${i}.ts`), edit(`${i}.ts`), shell("npm test", "1 passed"), fails("npm test", "1 failed")];
        run(tally, steps[(i * 7) % 4]!);
        const now = tally.getSnapshot().rows.length;
        expect(now).toBeGreaterThanOrEqual(before);
        expect(now).toBeLessThanOrEqual(most);
        before = now;
      }
    }
  });

  it("a low window has only the live row", () => {
    const tally = chat(112, 15);
    run(tally, read("a.ts"));
    expect(tally.getSnapshot().rows).toHaveLength(1);
  });

  const PLAN = [
    { title: "Look at the game and its list", state: "done" },
    { title: "Decide how the parts fit together", state: "done" },
    { title: "Write the missing parts", state: "running" },
    { title: "Check the parts", state: "pending" },
    { title: "Bring it together", state: "pending" },
  ] as const;
  const planRowsOf = (tally: RunTally): string[] => {
    vi.advanceTimersByTime(6_000);
    return tally.getSnapshot().rows.flatMap(({ look, text }) => (look === "plan" ? [text] : []));
  };
  const planOf = (steps: readonly PlannedStep[]) => ({
    done: steps.filter(({ state }) => state === "done").length,
    total: steps.length,
    now: steps.find(({ state }) => state === "running")?.title,
    steps,
  });

  it("a plan stands there with all its tasks by name, a row for each in a high window", () => {
    const tally = chat(112, 50);
    run(tally, edit("a.ts"));
    tally.facts({ plan: planOf(PLAN) });
    expect(above(tally).slice(0, 6)).toEqual([
      "Plan, 2 of 5 tasks done",
      "✓ Look at the game and its list",
      "✓ Decide how the parts fit together",
      "● Write the missing parts",
      "○ Check the parts",
      "○ Bring it together",
    ]);
  });

  it.each([
    [112, 34, 3],
    [72, 24, 3],
    [72, 18, 2],
  ])("in %i cells and %i rows its tasks stand side by side in %i rows at most", (columns, rows, most) => {
    const tally = chat(columns, rows);
    run(tally, edit("a.ts"));
    tally.facts({ plan: planOf(PLAN) });
    const plan = planRowsOf(tally);
    expect(plan.length).toBeLessThanOrEqual(most);
    expect(plan.join(" ")).toContain("● Write the missing parts");
    expect(plan.join(" ")).not.toMatch(/Part \d/u);
    if (most === 3) for (const { title } of PLAN) expect(plan.join(" ")).toContain(title);
  });

  it("of a long plan the tasks at work and the next ones have names, the others a number", () => {
    const tally = chat(112, 34);
    run(tally, edit("a.ts"));
    const steps = Array.from({ length: 40 }, (_, index) => ({
      title: `Task number ${index + 1} of the page`,
      state: index < 12 ? ("done" as const) : index < 14 ? ("running" as const) : ("pending" as const),
    }));
    tally.facts({ plan: planOf(steps) });
    const plan = planRowsOf(tally).join(" ");
    expect(plan).toMatch(/^Plan, 12 of 40 tasks done  ✓ 12 done  ● Task number 13 of the page {1,2}● Task number 14 of the page/u);
    expect(plan).toMatch(/and \d+ more$/u);
  });

  it("without the names it says how many tasks are done, and which one runs", () => {
    const tally = chat();
    run(tally, edit("a.ts"));
    tally.facts({ plan: { done: 3, total: 5, now: "check the sign-in page", finished: ["Read the code"] } });
    expect(above(tally)[0]).toBe("Plan, 3 of 5 tasks done: check the sign-in page");
    tally.facts({ plan: { done: 5, total: 5, finished: [] } });
    expect(above(tally)[0]).toBe("Plan, all 5 tasks done");
  });

  it("marks the task that a team works on, which the list itself hears of only at its end", () => {
    const tally = chat(112, 50);
    run(tally, edit("a.ts"));
    const steps = ["Look", "Build", "Check"].map((title, index) => ({ id: `n${index}`, title, state: index === 0 ? ("done" as const) : ("pending" as const) }));
    const team = { words: () => ["team", "3 work"] as const, atWork: true, needYou: 0, asksFirst: false };
    tally.facts({ plan: planOf(steps), team: { ...team, inHand: ["n1"] } });
    expect(planRowsOf(tally)).toEqual(["Plan, 1 of 3 tasks done", "✓ Look", "● Build", "○ Check"]);
    tally.facts({ plan: planOf(steps), team: { ...team, inHand: [] } });
    expect(planRowsOf(tally)[2]).toBe("○ Build");
  });

  it("shows no plan that was laid aside for another team", () => {
    const tally = chat(112, 50);
    run(tally, edit("a.ts"));
    const steps = ["Look", "Build"].map((title) => ({ title, state: "pending" as const }));
    const team = { words: () => ["team", "3 work"] as const, atWork: true, needYou: 0, asksFirst: false };
    const plan = { done: 0, total: 2, steps };
    tally.facts({ plan, team: { ...team, hasPlan: false } });
    expect(planRowsOf(tally)).toEqual([]);
    tally.facts({ plan, team: { ...team, hasPlan: true } });
    expect(planRowsOf(tally)).toHaveLength(3);
  });

  it("says above the team that the person asked for more", () => {
    const tally = chat();
    run(tally, read("a.ts"));
    const fewer = "You asked for 200 agents: the work was split into 5 tasks";
    tally.facts({ team: { words: () => ["team", "1 works, 1 done"] as const, atWork: true, needYou: 0, asksFirst: false, fewer } });
    expect(above(tally)).toContain(fewer);
  });

  it("what the helpers reached stands there once Omega works alone again", () => {
    const tally = chat();
    run(tally, read("a.ts"));
    const team = { words: () => ["team", "2 done"] as const, atWork: false, needYou: 0, asksFirst: false };
    tally.facts({ team: { ...team, ended: "3 agents done" } });
    expect(above(tally)).toContain("Team 3 agents done");
    tally.facts({ team: { ...team, ended: "2 agents done, 1 failed" } });
    expect(above(tally)).toContain("Failed 2 agents done, 1 failed");
  });
});

describe("how far a command is", () => {
  it.each([
    ["[26/60] [chromium] › pays with a card", { done: 26, of: 60, what: "" }],
    ["26 of 60 tests", { done: 26, of: 60, what: "tests" }],
    ["Step 7/12 : RUN npm ci", { done: 7, of: 12, what: "steps" }],
    ["(3/8) installing node_modules", { done: 3, of: 8, what: "" }],
  ])("%s", (line, amount) => {
    expect(amountIn(["before", line], undefined)).toEqual(amount);
  });

  it.each(["built in 3.2s", "12/27/2026", "retrying (1/3)", "attempt 2 of 5 files", "9 of 3 tests", "score 4/5"])(
    "is not in: %s",
    (line) => {
      expect(amountIn([line], undefined)).toBeUndefined();
    },
  );

  it("a program that says the whole once is counted by its rows", () => {
    const whole = amountIn(["Running 60 tests using 4 workers"], undefined);
    expect(whole).toEqual({ done: 0, of: 60, what: "tests" });
    expect(amountIn(["  ✓  31 [chromium] › cart.spec.js:12:3 › shows an empty cart (412ms)"], whole)).toEqual({
      done: 31,
      of: 60,
      what: "tests",
    });
  });
});

it("small words", () => {
  expect([1, 2, 3, 11, 12, 13, 21, 22].map((n) => tryWords(n, n))).toEqual([
    "1st try", "2nd try", "3rd try", "11th try", "12th try", "13th try", "21st try", "22nd try",
  ]);
  expect(tryWords(0, 3)).toBe("3 tries");
  expect(listOf(["a", "b", "c"])).toBe("a, b and c");
});
