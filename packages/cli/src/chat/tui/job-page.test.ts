/**
 * The pages of a swarm, a workflow, a plan and an agent: what stands on them at the three sizes of the plan, that every number adds up,
 * and that Up, Down, Enter and Esc lead everywhere and back to the same row, whatever is opened.
 */
import { describe, expect, it } from "vitest";
import { agentStateOf, MADE_UP_AT, madeUpJobs, type JobPage } from "./agent-groups.js";
import {
  backName,
  backOnPage,
  clickJobPage,
  drawJobPage,
  isPageOnTop,
  pageName,
  pressJobPage,
  wayBeyond,
  type PageScreen,
} from "./job-page.js";
import { pageAt, pageFor } from "./job-view.js";
import { agentsBelow, partLine, partsOf } from "./job-page-parts.js";
import {
  linesOf,
  madeUpPage,
  pagesOf,
  pagesOnBoards,
  screenOf,
  SIZES,
  teamOf,
  textOf,
  type Size,
} from "./job-page.test-helper.js";
import { cleaned, recordedTeam } from "./team-recorded.test-helper.js";
import { TeamBoards } from "./team-boards.js";
import { cells } from "./team-cells.js";
import { drawTeam, isReachable, type TeamScreen } from "./team-draw.js";
import { pressTeam, type TeamEffect, type TeamKey } from "./team-keys.js";
import { marginOf } from "./page.js";
import { teamEndOf } from "./team-words.js";

const DOWN = { downArrow: true } as const;
const UP = { upArrow: true } as const;
const ENTER = { return: true } as const;
const ESC = { escape: true } as const;
const ALL_SIZES = Object.keys(SIZES) as Size[];

/** The screen after some keys; a text is typed. */
function after(screen: PageScreen, ...keys: readonly (string | TeamKey)[]): PageScreen {
  return keys.reduce<PageScreen>((now, key) => {
    const { view } =
      typeof key === "string" ? pressJobPage(now, key, {}) : pressJobPage(now, "", key);
    return { ...now, view: view as PageScreen["view"] };
  }, screen);
}
const text = (screen: PageScreen): string => linesOf(screen).join("\n");
const markedLine = (screen: PageScreen): string => {
  const frame = drawJobPage(screen);
  return textOf(frame.rows[frame.looks.findIndex((look) => look?.kind === "marked")] ?? []);
};

describe("what stands on a page", () => {
  it("a swarm: its name, its sum, and a row for each agent", () => {
    const lines = linesOf(madeUpPage("two swarms", "checkout"));
    expect(lines[1]).toMatch(/^Chat › checkout +1m 14s · \$0\.44 so far$/u);
    expect(lines[2]).toBe("Make the checkout fast and safe");
    expect(lines[3]).toMatch(/^4 working · 1 of 5 done +━+─+$/u);
    expect(lines[5]).toMatch(/^Who +State +What it does +Time +Tokens +Cost$/u);
    expect(lines.join("\n")).toMatch(
      /\nmail +working +Reading src\/mail\.js +1m 10s +[0-9.,]+k +\$0\.09\n/u,
    );
    expect(lines.join("\n")).toMatch(
      /\ntests +done +No test covers an empty cart +41s +[0-9.,]+k +\$0\.10\n/u,
    );
    expect(lines.at(-2)).toBe("Up and Down move · Enter opens mail · Esc back to the chat");
  });

  it("300 agents in 6 parts are six rows, and their sums are the whole", () => {
    for (const size of ALL_SIZES) {
      const lines = linesOf(madeUpPage("300", "whole shop", size));
      const parts = lines.flatMap((line) => {
        const found = /^(\w+) +(\d+) of (\d+) done +━/u.exec(line);
        return found === null
          ? []
          : [{ name: found[1], done: Number(found[2]), all: Number(found[3]) }];
      });
      expect(parts.map(({ name }) => name)).toEqual([
        "safety",
        "speed",
        "tests",
        "words",
        "links",
        "prices",
      ]);
      expect(parts.reduce((sum, { all }) => sum + all, 0)).toBe(300);
      expect(parts.reduce((sum, { done }) => sum + done, 0)).toBe(187);
      expect(lines.join("\n")).toContain(
        "1 needs you · 3 failed · 31 working · 78 waiting · 187 of 300 done",
      );
      expect(lines.join("\n")).toMatch(
        /3 agents +failed +Too much [^\n]*\(2\), no answer[^\n]*\(1\)/u,
      );
    }
    expect(text(madeUpPage("300", "whole shop"))).toContain(
      "You asked for 300. 32 can work at the same time, the others follow.",
    );
    const large = text(madeUpPage("300", "whole shop", "large"));
    expect(large).toMatch(/Just done\nreset link +done +The link in the email works twice/u);
    expect(large).toMatch(/Working now\nmenu +working +Reading src\/menu\.js +2s/u);
  });

  it("the parts of a swarm that nobody told come from the folders of its tasks, and add up with those that nobody has yet", () => {
    const tasks = Array.from({ length: 60 }, (_, index) => ({
      name: `a${index}`,
      task: `Read src/part${index % 6}/f${index}.js and say what is wrong`,
      ...(index % 2 === 0 ? { end: { ok: true, says: "Nothing is wrong here." } } : {}),
    }));
    const [job] = pagesOnBoards(teamOf(tasks)).now().jobs;
    const more = { ...job!, numbers: { ...job!.numbers, all: 200, waiting: 140 } };
    for (const one of [job!, more]) {
      const parts = partsOf(one)!;
      const sum = (key: "all" | "done" | "working" | "waiting"): number =>
        parts.reduce((total, { numbers }) => total + numbers[key], 0);
      for (const key of ["all", "done", "working", "waiting"] as const)
        expect(sum(key)).toBe(one.numbers[key]);
    }
    expect(partsOf(job!)).toHaveLength(6);
    expect(partsOf(more)!.at(-1)).toMatchObject({
      name: "still to come",
      numbers: { waiting: 140 },
    });
  });

  it("more folders than a page has room for: the small ones stand in one row together", () => {
    const tasks = Array.from({ length: 200 }, (_, index) => ({
      name: `a${index}`,
      task: `Read src/part${index < 80 ? index % 4 : index % 40}/f${index}.js`,
    }));
    const [job] = pagesOnBoards(teamOf(tasks)).now().jobs;
    const parts = partsOf(job!)!;
    expect(parts.length).toBeLessThanOrEqual(24);
    expect(parts.at(-1)!.name).toBe("others");
    expect(parts.reduce((total, { numbers }) => total + numbers.all, 0)).toBe(200);
  });

  it("the mark begins with whoever works, not with those that wait for their turn", () => {
    const jobs = pagesOnBoards(
      teamOf([
        { name: "tax", task: "Look at tax.js" },
        { name: "mail", task: "Look at mail.js" },
      ]),
    );
    const [job] = jobs.now().jobs;
    const [tax] = [...job!.agents()].filter(({ name }) => name === "Tax");
    const later = Array.from({ length: 40 }, (_, index) => ({
      ...tax!,
      id: `p${index}`,
      name: `later ${index}`,
      memberId: "",
      queued: true,
    }));
    const all = {
      ...job!,
      numbers: { ...job!.numbers, all: 42, waiting: 40 },
      agents: () => [...job!.agents(), ...later],
    };
    const page = screenOf({ ...jobs, job: () => all }, pageFor(pageAt(job!.open)), "small");
    expect(text(page)).toMatch(/\n40 agents +waiting +Begin when it is their turn/u);
    expect(markedLine(page)).toMatch(/^(?:Tax|Mail) +working/u);
  });

  it("the rows say no other states than the numbers above them, also when somebody ends before the next count", () => {
    const boards = teamOf(
      ["tax", "mail", "tests"].map((name) => ({ name, task: `Look at ${name}` })),
    );
    const pages = pagesOnBoards(boards);
    const now = pages.now();
    const jobs = { ...pages, now: () => now, job: () => now.jobs[0] };
    const screen = screenOf(jobs, pageFor(pageAt(now.jobs[0]!.open)));
    expect(text(screen)).toContain("3 working · 0 of 3 done");
    const [one] = [...boards.boards[0]!.current()];
    Object.assign(one!, { end: "done", endedAt: Date.now(), sentence: "It is fine." });
    const shown = text(after(screen, DOWN));
    expect(shown).toContain("3 working · 0 of 3 done");
    expect(shown.match(/ working {2,}/gu)).toHaveLength(3);
  });

  it("a line is as long as its part is large, never empty with something done and never full before the end", () => {
    const line = (all: number, done: number): string =>
      partLine(
        { all, done, needsYou: 0, failed: 0, working: 0, stopping: 0, waiting: 0, stopped: 0 },
        80,
        40,
      )
        .map(({ text: signs }) => signs)
        .join("");
    expect(line(80, 40)).toBe("━".repeat(20) + "─".repeat(20));
    expect(line(20, 20)).toBe("━".repeat(10));
    expect(line(80, 79)).toMatch(/─$/u);
    expect(line(80, 1)).toMatch(/^━/u);
    expect(line(80, 0)).toBe("─".repeat(40));
  });

  it("five that failed take one row for each reason, and whoever works stays in sight", () => {
    const long = (name: string) => ({
      name,
      task: `Read ${name}.js`,
      end: { ok: false, says: "executor-error:the input is too long" },
    });
    const boards = teamOf([
      ...["one", "two", "three", "four"].map(long),
      {
        name: "five",
        task: "Read five.js",
        end: { ok: false, says: "executor-error:fetch failed: ECONNREFUSED" },
      },
      { name: "six", task: "Read six.js" },
      { name: "seven", task: "Read seven.js" },
    ]);
    const jobs = pagesOnBoards(boards);
    for (const size of ALL_SIZES) {
      const lines = linesOf(screenOf(jobs, pageFor(pageAt(jobs.now().jobs[0]!.open)), size));
      expect(lines.filter((line) => / failed {2,}/u.test(line))).toHaveLength(2);
      expect(lines.join("\n")).toMatch(/4 agents +failed +Too much for this model to read/u);
      expect(lines.join("\n")).toMatch(/Five +failed +The provider could not be reached/u);
      expect(lines.filter((line) => /^(?:Six|Seven) +working/u.test(line))).toHaveLength(2);
    }
  });

  it("a plan and a workflow show every step by name, never as part 3 of 5", () => {
    for (const size of ALL_SIZES) {
      const plan = text(madeUpPage("plan", "create the game", size));
      for (const step of [
        "Look at what is there",
        "Decide how to build it",
        "Write the game",
        "Check it",
        "Bring it together",
      ])
        expect(plan).toContain(step);
      expect(plan).toContain("5 steps, one after the other · 1 agent working · 2 of 5 steps done");
      expect(plan).toContain("Three files, one for each part");
      expect(plan).not.toMatch(/part \d+ of/iu);
      expect(markedLine(madeUpPage("plan", "create the game", size))).toMatch(
        /^Write the game +working/u,
      );
      expect(text(madeUpPage("two swarms", "release check", size))).toMatch(
        /1 agent working · 2 of 5 steps done/u,
      );
    }
  });

  it("holds no more rows than it has, no word beyond its edge, and is always as high as it was told", () => {
    for (const [scene, name] of [
      ["two swarms", "languages"],
      ["300", "whole shop"],
      ["plan", "create the game"],
    ] as const)
      for (const [columns, rows, height] of [
        [80, 24, 15],
        [60, 20, 11],
        [40, 16, 8],
        [40, 12, 5],
        [120, 34, 22],
        [221, 61, 48],
      ] as const) {
        const screen = { ...madeUpPage(scene, name), columns, rows, height };
        const frame = drawJobPage(screen);
        expect(frame.rows).toHaveLength(height);
        for (const row of frame.rows) expect(cells(textOf(row))).toBeLessThanOrEqual(columns);
        expect(frame.rows.map(textOf).join("\n")).toMatch(/Esc back/u);
        expect(frame.marked).toBeDefined();
      }
  });

  it("no word of the program stands on a page", () => {
    for (const size of ALL_SIZES)
      for (const [scene, name] of [
        ["two swarms", "checkout"],
        ["300", "whole shop"],
        ["plan", "create the game"],
        ["all done", "languages"],
      ] as const)
        expect(text(madeUpPage(scene, name, size))).not.toMatch(
          /\b(?:lane|society|orchestration|gate|helper|subagent|bg-\d|attempt|stale|route)\b/iu,
        );
  });

  it("a question of Omega itself stands on every page: its card waits until the page is closed", () => {
    const quiet = madeUpPage("300", "whole shop", "small");
    const screen = { ...quiet, jobs: { ...quiet.jobs, omegaAsks: () => true } };
    expect(markedLine(screen)).toMatch(/^Omega +needs you +Omega asks something$/u);
    expect(pressJobPage(screen, "", ENTER).effect).toEqual({ kind: "question" });
    expect(text(after(screen, DOWN, DOWN, DOWN, ENTER))).toContain("Omega asks something");
    expect(text(quiet)).not.toContain("Omega asks");
  });
});

describe("why an agent failed", () => {
  const marks = ["executor-error:"];
  const said = (summary: string) => teamEndOf(false, `executor-error:${summary}`, marks);
  it("too much to read, as the provider says it and as it reaches the team", () => {
    const much = { kind: "failed", reason: "too much for this model to read" };
    expect(said("the input is too long")).toEqual(much);
    expect(
      said(
        'Model provider gateway failed: 400 {"error":{"message":"prompt is too long: 214000 tokens > 200000 maximum"}}',
      ),
    ).toEqual(much);
    expect(said("Model request to m is too large: 3 tokens")).toEqual(much);
    // A limit for a minute speaks of large requests too: that is no text that is too long.
    expect(
      said("429 rate limit: 40000 input tokens per minute, the prompt is too long for it").reason,
    ).toBe("the provider had too many requests");
  });
  it("no answer, a wrong key, and a plan that is used up, which is a stop and no failure", () => {
    expect(
      said("Model provider gateway sent no first byte of its streamed answer within 120 seconds."),
    ).toEqual({ kind: "failed", reason: "no answer from the model" });
    expect(
      said('Model provider x failed: 401 {"error":{"message":"Incorrect API key provided"}}'),
    ).toEqual({
      kind: "failed",
      reason: "the provider did not accept the key",
    });
    expect(said("Model provider x failed: 401 {}").reason).toBe(
      "the provider did not accept the sign-in",
    );
    const at = Math.floor(Date.now() / 1000) + 3600;
    const used = said(
      `Model provider x failed: 429 {"error":{"type":"usage_limit_reached","resets_at":${at}}}`,
    );
    expect(used.kind).toBe("stopped");
    expect(used.reason).toMatch(/^your plan is used up, it resets (?:on \d+ \w+ )?at \d\d:\d\d$/u);
    // A wait is counted from the moment of the refusal, which nobody knows when the chat is opened again.
    expect(
      said(
        'Model provider x failed: 429 {"error":{"type":"usage_limit_reached","resets_in_seconds":3600}}',
      ).reason,
    ).toBe("your plan is used up");
    expect(said("something else").reason).toBe("it ended with an error");
  });
  it("27 that were cut off by a used-up plan are one quiet row", () => {
    const boards = teamOf(
      Array.from({ length: 12 }, (_, index) => ({
        name: `n${index}`,
        task: `Look at ${index}`,
        end:
          index < 3
            ? { ok: true, says: "It is fine as it stands." }
            : { ok: false, says: "executor-error:429 usage_limit_reached" },
      })),
    );
    const jobs = pagesOnBoards(boards);
    const lines = linesOf(screenOf(jobs, pageFor(pageAt(jobs.now().jobs[0]!.open)), "small"));
    expect(lines.filter((line) => line.includes("Your plan is used up"))).toEqual([
      expect.stringMatching(/^9 agents +stopped +Your plan is used up$/u),
    ]);
  });
});

it("those that were stopped keep their names as long as they have room", () => {
  const boards = teamOf(["one", "two", "three"].map((name) => ({ name, task: `Look at ${name}` })));
  boards.messageEnded("ended", "Done.");
  const jobs = pagesOnBoards(boards);
  const shown = text(screenOf(jobs, pageFor(pageAt(jobs.now().jobs[0]!.open)), "small"));
  for (const name of ["One", "Two", "Three"])
    expect(shown).toMatch(new RegExp(`\\n${name} +stopped `, "u"));
});

describe("what one can do with an agent", () => {
  const team = () => {
    const jobs = pagesOnBoards(
      teamOf([
        { name: "tax", task: "Look at tax.js" },
        { name: "mail", task: "Look at mail.js" },
      ]),
    );
    const { open } = jobs.now().jobs[0]! as { open: Extract<JobPage, { board: number }> };
    const board = jobs.board(open)!;
    const [agent] = [...board.current()];
    return { jobs, agent: agent!, page: pageFor(pageAt({ ...open, agent: agent!.id })) };
  };
  it("`Write to it` and `Stop only this one` stand only where they reach it", () => {
    const { jobs, agent, page } = team();
    for (const controls of [true, false]) {
      const shown = text(screenOf(jobs, page, "middle", { controls }));
      expect(isReachable(agent, controls)).toBe(controls);
      expect(shown.includes("Write to it")).toBe(controls);
      expect(shown.includes("Stop only this one")).toBe(controls);
    }
  });
  it("the question before a stop names the agent and says who goes on; No is marked, and a key typed before it was there is no yes", () => {
    const { jobs, agent, page } = team();
    const screen = screenOf(jobs, page, "middle", { controls: true });
    // `Write to it`, `Pause it`, and last the stop.
    const { view } = pressJobPage(after(screen, DOWN, DOWN), "", ENTER);
    expect(view.question).toMatchObject({ helper: agent.id });
    const board = jobs.board((page.at as { of: JobPage }).of)!;
    const onBoard = (now: number, shown = view): TeamScreen => ({
      board,
      view: shown,
      now,
      columns: 120,
      rows: 34,
      height: 22,
      controls: true,
      way: wayBeyond(shown as PageScreen["view"], screen),
    });
    const frame = drawTeam(onBoard(MADE_UP_AT));
    const lines = frame.rows.map(textOf);
    expect(lines).toHaveLength(22);
    expect(lines[1]).toBe("Chat › shop › Tax");
    expect(lines).toContain("Stop the agent “Tax”?");
    expect(lines).toContain("All others keep working.");
    expect(textOf(frame.rows[frame.looks!.findIndex((look) => look?.kind === "marked")]!)).toBe(
      "No, keep it",
    );
    const yes = pressTeam(onBoard(MADE_UP_AT + 100), "", DOWN).view;
    expect(pressTeam(onBoard(MADE_UP_AT + 200, yes), "", ENTER).effect).toBeUndefined();
    expect(pressTeam(onBoard(MADE_UP_AT + 2_000, yes), "", ENTER).effect).toEqual({
      kind: "stop",
      helper: agent,
    });
  });
  it("its steps stand there as they came, the running one with its time, and Enter shows what one gave", () => {
    const jobs = pagesOnBoards(
      teamOf([
        {
          name: "tax",
          task: "Look at tax.js",
          read: [["src/tax.js", "one\ntwo\nthree"], ["src/orders.js"]],
        },
        { name: "mail", task: "Look at mail.js" },
      ]),
    );
    const at = Date.UTC(2026, 11, 27, 12);
    const { open } = jobs.now().jobs[0]! as { open: Extract<JobPage, { board: number }> };
    const [tax] = [...jobs.board(open)!.current()];
    const page = screenOf(jobs, pageFor(pageAt({ ...open, agent: tax!.id })), "small", {
      now: at + 4_100,
      controls: true,
    });
    expect(text(page)).toMatch(
      /\nRead +src\/tax\.js +3 lines\nReading +src\/orders\.js +3s\nWrite to it/u,
    );
    expect(markedLine(page)).toMatch(/^Write to it/u);
    expect(pressJobPage(after(page, UP, UP), "", ENTER).view.reader).toMatchObject({
      kind: "helper",
      id: tax!.id,
      step: "tax-0",
    });
  });
  it("what just happened stands in the last row, and the way back beside it", () => {
    const { jobs, page } = team();
    const screen = screenOf(jobs, page, "small", { controls: true });
    const lines = linesOf({ ...screen, view: { ...screen.view, notice: "Tax has read this" } });
    expect(lines.at(-2)).toBe("Tax has read this · Esc back to the chat");
    const typed = linesOf({
      ...screen,
      view: {
        ...screen.view,
        input: { mode: "write", text: "only the table", to: (page.at as { id: string }).id },
      },
    });
    expect(typed.at(-2)).toMatch(/^To Tax: only the table▍ +Enter sends · Esc: no$/u);
  });
  it("what holds the answer says that Omega stops with it, and stops just what it says", () => {
    const { jobs, page } = team();
    const job = after(
      screenOf(jobs, pageFor({ is: "job", of: (page.at as { of: JobPage }).of }), "middle"),
      UP,
    );
    expect(markedLine(job)).toMatch(/^Stop Omega and both agents +Omega asks you first/u);
    expect(text(job)).not.toContain("keep running");
    expect(pressJobPage(job, "", ENTER).view.question).toEqual({ at: MADE_UP_AT });
  });
  it("one swarm beside the chat is stopped alone, and the question names who goes on", () => {
    const now = madeUpJobs("two swarms");
    const [checkout] = now.jobs;
    // Its agents work in a background task of their own.
    for (const agent of checkout!.agents()) (agent as { lane: string | undefined }).lane = "task-7";
    const boards = teamOf([{ name: "x", task: "x" }]);
    const jobs = { ...pagesOf(now), board: () => boards.boards[0] };
    const page = after(screenOf(jobs, pageFor(pageAt(checkout!.open))), UP);
    expect(markedLine(page)).toMatch(
      /^Stop checkout +Omega asks you first\. All others keep running$/u,
    );
    const { view } = pressJobPage(page, "", ENTER);
    expect(view.question?.stops).toMatchObject({
      title: "Stop the swarm “checkout”?",
      after:
        "4 agents have not finished. What the other found is kept.\nlanguages, release check and npm start keep running.",
    });
    expect(view.question?.stops?.lanes).toEqual(["task-7"]);
  });
  it("a swarm that goes on beside the chat is stopped by the one task that holds it", () => {
    const now = madeUpJobs("two swarms");
    const [checkout] = now.jobs;
    for (const agent of checkout!.agents()) Object.assign(agent, { beside: "bg-9" });
    const boards = teamOf([{ name: "x", task: "x" }]);
    const page = after(
      screenOf({ ...pagesOf(now), board: () => boards.boards[0] }, pageFor(pageAt(checkout!.open))),
      UP,
    );
    expect(markedLine(page)).toMatch(
      /^Stop checkout +Omega asks you first\. All others keep running$/u,
    );
    expect(pressJobPage(page, "", ENTER).view.question?.stops?.lanes).toEqual(["bg-9"]);
  });
  it("a workflow that waits between two steps can be stopped, too, and only it", () => {
    const now = madeUpJobs("two swarms");
    const check = now.jobs.find(({ name }) => name === "release check")!;
    const boards = teamOf([{ name: "x", task: "x" }]);
    const jobs = { ...pagesOf(now), board: () => boards.boards[0], lane: () => "bg-3" };
    const page = after(screenOf(jobs, pageFor(pageAt(check.open))), { end: true });
    expect(markedLine(page)).toMatch(/^Stop release check +Omega asks you first/u);
    expect(pressJobPage(page, "", ENTER).view.question?.stops).toMatchObject({
      title: "Stop the workflow “release check”?",
      lanes: ["bg-3"],
    });
  });
  it("one that failed can be done again: the words go into the message box", () => {
    const page = after(madeUpPage("all done", "languages"), ENTER);
    expect(text(page)).toMatch(
      /Failed +No answer from Anthropic\n\nDo this part again +Puts the words into your message box/u,
    );
    expect(pressJobPage(page, "", ENTER).effect).toEqual({
      kind: "again",
      text: "Do this part again: Look at greek",
    });
    expect(text({ ...page, takesWords: false })).not.toContain("Do this part again");
  });
});

describe("Up, Down, Enter and Esc", () => {
  it("Esc leads one step back to the same row, at last to the chat", () => {
    const start = after(madeUpPage("300", "whole shop"), DOWN, DOWN, DOWN);
    expect(markedLine(start)).toMatch(/^speed /u);
    const part = after(start, ENTER);
    expect(linesOf(part)[1]).toMatch(/^Chat › whole shop › speed$/u);
    const agent = after(part, DOWN, ENTER);
    expect(linesOf(agent)[1]).toMatch(/^Chat › whole shop › speed › /u);
    const back = after(agent, ESC);
    expect(markedLine(back)).toBe(markedLine(after(part, DOWN)));
    expect(markedLine(after(back, ESC))).toBe(markedLine(start));
    expect(pressJobPage(after(back, ESC), "", ESC).effect).toEqual({ kind: "close" });
  });

  it("the mark stays with its agent, whoever comes above it", () => {
    const boards = teamOf(
      ["a", "b", "c"].map((name) => ({ name: `part ${name}`, task: `Look at ${name}` })),
    );
    const jobs = pagesOnBoards(boards);
    const screen = after(screenOf(jobs, pageFor(pageAt(jobs.now().jobs[0]!.open))), DOWN);
    const before = markedLine(screen).split("  ")[0]!;
    const last = [...boards.boards[0]!.current()].at(-1)!;
    (last as { needs?: object }).needs = { id: "card", what: "npm test", at: 0 };
    (boards.boards[0] as { version: number }).version += 1;
    expect(linesOf(screen).findIndex((line) => line.includes("needs you"))).toBeGreaterThan(0);
    expect(markedLine(screen).split("  ")[0]).toBe(before);
  });

  it("typing a name finds it, stops nothing, and Esc ends the search first", () => {
    let screen = madeUpPage("300", "whole shop", "small");
    const effects: (TeamEffect | undefined)[] = [];
    for (const letter of "tax stop x q c m p H") {
      const { view, effect } = pressJobPage(screen, letter, {});
      effects.push(effect);
      screen = { ...screen, view: view as PageScreen["view"] };
      expect(view.question).toBeUndefined();
      expect(view.input).toBeUndefined();
      expect(isPageOnTop(view)).toBe(true);
    }
    expect(effects.every((effect) => effect === undefined)).toBe(true);
    const found = after(madeUpPage("300", "whole shop", "small"), "RET");
    expect(text(found)).toContain("Names with RET · 1 of 300");
    expect(markedLine(found)).toMatch(/^returns +done/u);
    expect(linesOf(found).at(-2)).toMatch(/Esc ends the search$/u);
    expect(text(after(found, ESC))).toBe(text(madeUpPage("300", "whole shop", "small")));
    expect(
      text(after(found, { backspace: true }, { backspace: true }, { backspace: true })),
    ).toContain("safety");
    // When nobody was found the row from before is marked again; who was found stays marked.
    const third = after(madeUpPage("300", "whole shop"), DOWN, DOWN, DOWN);
    const nobody = after(third, "no such name");
    expect(text(nobody)).toContain("Nobody has this name or this job.");
    expect(markedLine(after(nobody, ESC))).toBe(markedLine(third));
    expect(markedLine(after(third, "x", { backspace: true }))).toBe(markedLine(third));
    // Where all have a row no letter is a key.
    const few = madeUpPage("two swarms", "checkout");
    expect(after(few, "x", "s", "q", "/").view).toEqual(few.view);
  });

  it("one click does what Enter does, and a click on a name in the way leads there", () => {
    const screen = madeUpPage("two swarms", "checkout");
    const frame = drawJobPage(screen);
    const row = frame.rows.findIndex((one) => textOf(one).startsWith("tax"));
    const agent = clickJobPage(screen, frame, { row: row + 1, col: 40 });
    expect(pageName(agent.view.page!, screen)).toBe("tax");
    const inside: PageScreen = { ...screen, view: agent.view as PageScreen["view"] };
    const col = (name: string): number =>
      marginOf(screen.columns) + linesOf(inside)[1]!.indexOf(name) + 1;
    const way = drawJobPage(inside);
    const led = clickJobPage(inside, way, { row: 2, col: col("checkout") });
    expect(pageName(led.view.page!, screen)).toBe("checkout");
    expect(clickJobPage(inside, way, { row: 2, col: col("Chat") }).effect).toEqual({
      kind: "close",
    });
    expect(clickJobPage(inside, way, { row: 2, col: col("tax") }).view.page).toEqual(
      inside.view.page,
    );
    expect(clickJobPage(screen, frame, { row: frame.rows.length, col: 20 }).effect).toBeUndefined();
  });
});

/** The only words that a last row may hold. */
const KEYS_ROW =
  /^(?:(?:Up and Down (?:move|read on)|Enter (?:opens|shows|chooses|folds) ?[^·]*|Type to search) · )*(?:Esc (?:back to [^·]+|ends the search|back|: no)|Esc: no)$/u;

describe("every page that can be reached", () => {
  /** A real run of five that talk, half way, with somebody who failed. */
  const recorded = () => {
    const { start, steps } = recordedTeam("team5");
    const boards = new TeamBoards(() => ({ text: "Look at the shop", at: start - 1_000 }));
    boards.messageBegan();
    const to = cleaned({
      onSocietyBoardEvent: (event) => boards.event(event),
      onTeamWatch: (event) => boards.watch(event),
    });
    for (const step of steps) if (step.ms <= 30_000) step.play(to);
    return { jobs: pagesOnBoards(boards), now: start + 30_000 };
  };
  const starts = (size: Size): readonly PageScreen[] => {
    const { jobs, now } = recorded();
    const steps = pagesOnBoards(
      teamOf([
        {
          name: "tax",
          task: "Look at tax.js",
          read: [["src/tax.js", "one\ntwo\nthree"], ["src/orders.js"]],
        },
        { name: "mail", task: "Look at mail.js" },
      ]),
    );
    const everything = pageFor({ is: "everything" });
    return [
      madeUpPage("two swarms", "checkout", size),
      madeUpPage("300", "whole shop", size),
      madeUpPage("plan", "create the game", size),
      madeUpPage("two swarms", "release check", size),
      screenOf(pagesOf(madeUpJobs("all done"), madeUpJobs("plan").jobs), everything, size),
      screenOf(steps, pageFor(pageAt(steps.now().jobs[0]!.open)), size, { controls: true }),
      ...[true, false].map((controls) =>
        screenOf(jobs, pageFor(pageAt(jobs.now().jobs[0]!.open)), size, { now, controls }),
      ),
    ];
  };

  it.each(ALL_SIZES)(
    "%s: its last row names only four keys, and Esc leads where it says",
    (size) => {
      let seen = 0;
      const kinds = new Set<string>();
      const visit = (screen: PageScreen, depth: number): void => {
        const { view } = screen;
        const isPage = isPageOnTop(view);
        const board =
          view.page.at.is === "everything" ? undefined : screen.jobs.board(view.page.at.of);
        const beyond = wayBeyond(view, screen);
        const onBoard: TeamScreen | undefined =
          board === undefined
            ? undefined
            : { ...screen, model: "Opus 5.6", board, view, way: beyond };
        const rows = (isPage ? drawJobPage(screen) : drawTeam(onBoard!)).rows.map(textOf);
        seen += 1;
        kinds.add(
          isPage
            ? view.page.at.is
            : (view.reader?.kind ?? (view.question === undefined ? view.half : "question")),
        );
        expect(rows).toHaveLength(screen.height);
        const last = rows.at(-2)!;
        if (view.input !== undefined) {
          expect(last).toMatch(/^To /u);
          return;
        }
        expect(last).toMatch(KEYS_ROW);
        expect(rows[1]).toMatch(/^Chat › /u);
        const said = /Esc back to ([^·]+)$/u.exec(last)?.[1];
        // Esc leads to the page that it names.
        const press = (ch: string, key: TeamKey) =>
          isPage ? pressJobPage(screen, ch, key) : pressTeam(onBoard!, ch, key);
        const back = press("", ESC);
        const landed = backOnPage(back.view) as PageScreen["view"];
        if (view.question !== undefined) expect(landed).toEqual({ ...view, question: undefined });
        else if (said === "the chat") expect(back.effect).toEqual({ kind: "close" });
        else {
          const now = { ...screen, view: landed };
          const there = isPageOnTop(landed)
            ? pageName(landed.page, now)
            : wayBeyond(landed, now).names.at(-1)!;
          expect(said === "all messages" ? "What they told each other" : said).toBe(there);
          expect(back.effect).toBeUndefined();
        }
        if (depth === 0) return;
        // Enter on the first rows, the last ones and what can be done.
        let at: PageScreen = screen;
        const tried = new Set<string>();
        for (const key of isPage
          ? [undefined, DOWN, DOWN, DOWN, UP, UP, UP, UP, UP, UP, UP]
          : [undefined]) {
          if (key !== undefined) at = after(at, key);
          const marked = isPage ? drawJobPage(at).marked : "board";
          if (marked === undefined || tried.has(marked)) continue;
          tried.add(marked);
          const { view: next, effect } = isPage
            ? pressJobPage(at, "", ENTER)
            : pressTeam(onBoard!, "", ENTER);
          const settled = backOnPage(next) as PageScreen["view"];
          if (effect === undefined && settled !== at.view)
            visit({ ...at, view: settled }, depth - 1);
        }
      };
      for (const screen of starts(size)) visit(screen, 3);
      expect(seen).toBeGreaterThan(80);
      for (const kind of [
        "job",
        "agent",
        "some",
        "step",
        "everything",
        "messages",
        "message",
        "helper",
        "question",
      ])
        expect(kinds).toContain(kind);
    },
  );
});

describe("a thousand agents", () => {
  const thousand = () =>
    pagesOnBoards(
      teamOf(
        Array.from({ length: 1_000 }, (_, index) => ({
          name: `n${index}`,
          task: `Read src/part${index % 6}/f${index}.js`,
          ...(index % 3 === 0 ? { end: { ok: true, says: "Nothing is wrong here." } } : {}),
        })),
      ),
    );
  it("are as high as five, and a name is found among them", () => {
    const jobs = thousand();
    const screen = screenOf(jobs, pageFor(pageAt(jobs.now().jobs[0]!.open)), "small");
    expect(linesOf(screen)).toHaveLength(SIZES.small[2]);
    expect(text(screen)).toContain("666 working · 334 of 1,000 done");
    const [some] = [...jobs.now().jobs[0]!.agents()];
    expect(text(after(screen, some!.name))).toMatch(new RegExp(`\\n${some!.name} `, "u"));
  });
});

it("every state of an agent is one of the seven, also for those that work for another one", () => {
  const { start, steps } = recordedTeam("way-children");
  const boards = new TeamBoards(() => ({ text: "Look at the shop", at: start - 1_000 }));
  boards.messageBegan();
  const to = cleaned({
    onSocietyBoardEvent: (event) => boards.event(event),
    onTeamWatch: (event) => boards.watch(event),
  });
  for (const step of steps) step.play(to);
  const jobs = pagesOnBoards(boards);
  const [job] = jobs.now().jobs;
  const agents = [...job!.agents()];
  for (const agent of agents)
    expect(agentStateOf(agent)).toMatch(
      /^(?:needs you|failed|working|stopping|waiting|done|stopped)$/u,
    );
  const boss = agents.find((agent) => [...agentsBelow(agent)].length > 0);
  if (boss === undefined) return;
  const page = screenOf(
    jobs,
    pageFor(pageAt({ ...(job!.open as { board: number }), agent: boss.id })),
    "middle",
    { now: start + 60_000 },
  );
  expect(text(page)).toMatch(/Its \d+ agents? /u);
  expect(backName(page.view.page, page)).toBe("the chat");
});

describe("rich swarm, agent, workflow, and large-scale drill-down pages", () => {
  it("shows a Tokens column beside Cost when wide and standalone Tokens on plan-paid swarms", () => {
    const boards = teamOf([
      { name: "Physics", task: "Write physics engine" },
      { name: "Lights", task: "Write neon lights" },
    ]);
    const board = boards.boards[0]!;
    board.planPays = true;
    for (const helper of board.current()) {
      helper.tokens = { input: 12_000, output: 2_000, cached: 0, usd: 0.08, unknown: 0 };
    }
    const jobs = pagesOnBoards(boards);
    const screen = screenOf(jobs, pageFor(pageAt(jobs.now().jobs[0]!.open)), "middle");
    const lines = linesOf(screen);
    expect(lines[1]).toMatch(/^Chat › .+ · 28k tokens$/u);
    expect(lines[3]).toMatch(/━|─/u);
    expect(lines[5]).toMatch(/^Who +State +What it does +Time +Tokens$/u);
    expect(lines.join("\n")).toMatch(/\nPhysics +working +.+ +14k\n/u);
  });

  it("names failed agents in a grouped failure row and previews group members without duplicating failure rows", () => {
    const boards = teamOf([
      {
        name: "Police",
        task: "Build police patrol AI",
        end: { ok: false, says: "executor-error:the input is too long" },
      },
      {
        name: "Weather",
        task: "Build rain and fog shaders",
        end: { ok: false, says: "executor-error:the input is too long" },
      },
      { name: "Physics", task: "Build car suspension" },
    ]);
    const jobs = pagesOnBoards(boards);
    const screen = screenOf(jobs, pageFor(pageAt(jobs.now().jobs[0]!.open)), "large");
    const out = text(screen);
    expect(out).toMatch(/2 agents +failed +Too much for this model to read · Police and Weather/u);
    expect(out).toContain("2 agents in this group");
    expect(out).toContain("Build police patrol AI");
    expect(out).toContain("Build rain and fog shaders");
    expect(linesOf(screen).filter((line) => / failed {2,}/u.test(line))).toHaveLength(1);
  });

  it("offers 'Finish the N that are missing' on ended swarms with failed parts and puts targeted retry text into the composer", () => {
    const boards = teamOf([
      { name: "Physics", task: "Build car physics", end: { ok: true, says: "Car physics ready." } },
      { name: "Lights", task: "Build neon lights", end: { ok: true, says: "Neon lights ready." } },
      {
        name: "Police",
        task: "Build police AI",
        end: { ok: false, says: "executor-error:the input is too long" },
      },
      {
        name: "Weather",
        task: "Build rain weather",
        end: { ok: false, says: "executor-error:the input is too long" },
      },
    ]);
    boards.boards[0]!.endedAt = MADE_UP_AT;
    const jobs = pagesOnBoards(boards);
    const screen = screenOf(jobs, pageFor(pageAt(jobs.now().jobs[0]!.open)), "large");
    expect(text(screen)).toContain("Finish the 2 that are missing");
    expect(text(screen)).toContain("Puts Police and Weather into your message box");
    // Move to the retry action and press Enter
    let cur = screen;
    for (let i = 0; i < 10; i += 1) {
      if (markedLine(cur).includes("Finish the 2 that are missing")) break;
      cur = after(cur, DOWN);
    }
    expect(markedLine(cur)).toContain("Finish the 2 that are missing");
    const pressed = pressJobPage(cur, "", ENTER);
    expect(pressed.effect).toEqual({
      kind: "again",
      text: "Finish the missing parts without redoing completed ones: Police (Build police AI); Weather (Build rain weather)",
    });
  });

  it("lists every missing agent in partial retry prompt without truncating past 8", () => {
    const specs = Array.from({ length: 12 }, (_, index) => ({
      name: `Part${index + 1}`,
      task: `Build part ${index + 1}`,
      end:
        index < 2
          ? { ok: true, says: "done" }
          : { ok: false, says: "executor-error:the input is too long" },
    }));
    const boards = teamOf(specs);
    boards.boards[0]!.endedAt = MADE_UP_AT;
    const jobs = pagesOnBoards(boards);
    let cur = screenOf(jobs, pageFor(pageAt(jobs.now().jobs[0]!.open)), "large");
    for (let i = 0; i < 20; i += 1) {
      if (markedLine(cur).includes("Finish the 10 that are missing")) break;
      cur = after(cur, DOWN);
    }
    expect(markedLine(cur)).toContain("Finish the 10 that are missing");
    const pressed = pressJobPage(cur, "", ENTER);
    expect(pressed.effect).toMatchObject({ kind: "again" });
    const retryText = (pressed.effect as { kind: "again"; text: string }).text;
    expect(retryText).not.toMatch(/and \d+ other/u);
    for (let index = 3; index <= 12; index += 1) {
      expect(retryText).toContain(`Part${index} (Build part ${index})`);
    }
  });

  it("single agent page shows changed files, usage details, own model, live model wait, dynamic result height, zero 'It may in', and zero row jump", () => {
    const boards = teamOf([{ name: "Lights", task: "Write neon lights and bloom shader" }]);
    const board = boards.boards[0]!;
    const [agent] = [...board.current()];
    agent!.changed.add("src/lights.js");
    agent!.changed.add("src/bloom.js");
    agent!.model = "claude-haiku-4-5-20251001";
    agent!.tokens = { input: 12_000, output: 2_000, cached: 0, usd: 0.04, unknown: 0 };
    agent!.steps.push(
      {
        id: "s1",
        at: MADE_UP_AT - 30_000,
        endedAt: MADE_UP_AT - 20_000,
        ok: true,
        lines: 42,
        words: { doing: "writing", did: "wrote", subject: "src/lights.js" },
        output: "export function createLights() {\n  return { bloom: true };\n}",
      },
      {
        id: "s2",
        at: MADE_UP_AT - 18_000,
        endedAt: MADE_UP_AT - 12_000,
        ok: true,
        lines: 18,
        words: { doing: "reading", did: "read", subject: "src/bloom.js" },
      },
    );
    agent!.stepCount = 2;
    agent!.asks = { is: "sent", at: MADE_UP_AT - 10_000 };
    const jobs = pagesOnBoards(boards);
    const job = jobs.now().jobs[0]!;
    const page: PageScreen = {
      ...screenOf(
        jobs,
        pageFor(pageAt({ ...(job.open as { board: number }), agent: agent!.id })),
        "large",
        { now: MADE_UP_AT },
      ),
      model: "claude-opus-4-6",
    };
    const out = text(page);
    expect(out).not.toContain("It may in");
    expect(out).toMatch(/Changed +src\/lights\.js and src\/bloom\.js/u);
    expect(out).toMatch(
      /Details +2 steps · 14k tokens \(12k in, 2k out\) · claude-haiku-4-5-20251001/u,
    );
    expect(out).toContain("Waiting for claude-haiku-4-5-20251001 · 10s");

    // Zero vertical row jump when stepping between a step with output and a step without output.
    const rowOf = (scr: PageScreen, needle: string): number =>
      linesOf(scr).findIndex((line) => line.includes(needle));
    const step1 = after(page, UP);
    expect(text(step1)).toContain("export function createLights()");
    const step2 = after(step1, DOWN);
    expect(rowOf(step1, "src/lights.js")).toBe(rowOf(step2, "src/lights.js"));
    expect(rowOf(step1, "src/bloom.js")).toBe(rowOf(step2, "src/bloom.js"));
    expect(rowOf(step1, "Waiting for claude-haiku-4-5")).toBe(
      rowOf(step2, "Waiting for claude-haiku-4-5"),
    );
  });

  it("shows an agent's own model even before its first step when it differs from the chat model", () => {
    const boards = teamOf([{ name: "Scout", task: "Scan config files" }]);
    const [agent] = [...boards.boards[0]!.current()];
    agent!.model = "claude-haiku-4-5-20251001";
    const jobs = pagesOnBoards(boards);
    const job = jobs.now().jobs[0]!;
    const page: PageScreen = {
      ...screenOf(
        jobs,
        pageFor(pageAt({ ...(job.open as { board: number }), agent: agent!.id })),
        "middle",
        { now: MADE_UP_AT },
      ),
      model: "claude-opus-4-6",
    };
    expect(text(page)).toMatch(/Details +claude-haiku-4-5-20251001/u);
  });

  it("shows more than 6 lines of 'What it found' on a tall single-agent page", () => {
    const boards = teamOf([{ name: "Reviewer", task: "Review architecture" }]);
    const board = boards.boards[0]!;
    const [agent] = [...board.current()];
    const longResult = Array.from(
      { length: 12 },
      (_, i) => `Finding ${i + 1}: verified module ${i + 1}`,
    ).join("\n");
    agent!.end = "done";
    agent!.endedAt = MADE_UP_AT;
    agent!.sentence = "Finding 1: verified module 1";
    board.feed.kept.push({
      no: 1,
      at: MADE_UP_AT,
      kind: "result",
      from: agent!.id,
      to: ["omega"],
      text: longResult,
    });
    const jobs = pagesOnBoards(boards);
    const job = jobs.now().jobs[0]!;
    const page = screenOf(
      jobs,
      pageFor(pageAt({ ...(job.open as { board: number }), agent: agent!.id })),
      "large",
      { now: MADE_UP_AT },
    );
    const out = text(page);
    expect(out).toContain("What it found");
    expect(out).toContain("Finding 10: verified module 10");
  });

  it("renders actionable Approve/Reject chat guidance on workflow steps needing approval", () => {
    const base = madeUpJobs("two swarms");
    const workflow = base.jobs.find(({ kind }) => kind === "workflow")!;
    const withApproval = {
      ...base,
      jobs: base.jobs.map((job) =>
        job !== workflow
          ? job
          : {
              ...job,
              steps: [
                ...(job.steps ?? []),
                {
                  id: "deploy-gate",
                  name: "Approve production deploy",
                  state: "needs you" as const,
                  since: MADE_UP_AT - 15_000,
                  asks: {
                    text: "Ready to deploy release 1.16.0 to production?",
                    command: "/approve deploy-prod [--reject]",
                  },
                },
              ],
            },
      ),
    };
    const jobs = pagesOf(withApproval);
    const stepScreen = screenOf(
      jobs,
      pageFor({ is: "step", of: workflow.open, id: "deploy-gate" }),
      "middle",
    );
    const out = text(stepScreen);
    expect(out).toContain("Ready to deploy release 1.16.0 to production?");
    expect(out).toContain("Answer in the chat:");
    expect(out).toMatch(/Approve +\/approve deploy-prod/u);
    expect(out).toMatch(/Reject +\/approve deploy-prod --reject/u);
  });

  it("bubbles depth-2 nested subagent permission requests to the top oldest-first and never calls partial swarms done", () => {
    const t0 = MADE_UP_AT - 40_000;
    const boards = new TeamBoards(() => ({ text: "Build game", at: t0 - 1_000 }));
    boards.watch({
      kind: "lane",
      at: t0,
      id: "bg-1",
      role: "Lead",
      task: "Look at the docs",
      by: "you",
    });
    boards.watch({ kind: "lane-turn", at: t0 + 10, id: "bg-1" });
    boards.watch({
      kind: "tasks",
      at: t0 + 20,
      runId: "r-sub",
      tasks: 2,
      lane: "bg-1",
      names: [
        { id: "collisions", name: "Collisions" },
        { id: "car", name: "Car" },
      ],
    });
    boards.event({
      protocol: "omega-society-tree-event/v0",
      runId: "r-sub",
      nodeId: "root",
      sequence: 1,
      timestamp: new Date(t0 + 30).toISOString(),
      kind: "agent.task.delegated",
      metadata: {
        memberId: "agent-col",
        subtaskId: "collisions",
        taskId: "task-col",
        objective: "Test collisions",
        lane: "bg-1",
      },
    } as Parameters<TeamBoards["event"]>[0]);
    boards.asking([
      {
        id: "card-nested",
        what: "Run npm test",
        by: {
          runId: "r-sub",
          teamId: "root",
          memberId: "agent-col",
          partId: "collisions",
          task: "Test collisions",
          lane: "bg-1",
        },
      },
    ]);
    const jobs = pagesOnBoards(boards);
    const [job] = jobs.now().jobs;
    // Parent agent page surfaces nested depth-2 permission requests immediately.
    const bossScreen = screenOf(jobs, pageFor(pageAt(job!.open)), "middle", { now: MADE_UP_AT });
    expect(text(bossScreen)).toMatch(/Its 1 agent +1 needs you/u);
    // Drilling in (Enter) shows the nested agent at the top with its permission prompt.
    const subScreen = after(bossScreen, ENTER);
    const subRows = linesOf(subScreen);
    const nestedRow = subRows.findIndex((line) => line.startsWith("Collisions"));
    expect(nestedRow).toBeGreaterThan(0);
    expect(subRows[nestedRow]).toMatch(/^Collisions +needs you +Needs your yes: Run npm test/u);
    // The job-level summary also counts the nested depth-2 permission request immediately.
    expect(job!.numbers.needsYou).toBe(1);
    expect(text(subScreen)).toContain("1 needs you");

    const partial = teamOf([
      { name: "Physics", task: "Build car physics", end: { ok: true, says: "Ready." } },
      {
        name: "Police",
        task: "Build police AI",
        end: { ok: false, says: "executor-error:the input is too long" },
      },
    ]);
    partial.boards[0]!.endedAt = MADE_UP_AT;
    const partialJobs = pagesOnBoards(partial);
    const partialScreen = screenOf(
      partialJobs,
      pageFor(pageAt(partialJobs.now().jobs[0]!.open)),
      "middle",
    );
    expect(text(partialScreen)).toContain("1 failed · 1 of 2 done");
  });

  it("never falls onto 'Do this part again' when an agent fails while the mark is on 'Write to it' (B1 wrong-Enter guard)", () => {
    const boards = teamOf([
      { name: "Tax", task: "Audit tax rules", read: [["src/tax.js", "export const tax = 0.2;"]] },
      { name: "Mail", task: "Audit mail queue" },
    ]);
    const board = boards.boards[0]!;
    const tax = [...board.current()].find(({ name }) => name === "Tax")!;
    const jobs = pagesOnBoards(boards);
    const job = jobs.now().jobs[0]!;
    const workingPage: PageScreen = {
      ...screenOf(
        jobs,
        {
          ...pageFor(pageAt({ ...(job.open as { board: number }), agent: tax.id })),
          marked: "write",
        },
        "large",
        { now: MADE_UP_AT },
      ),
      controls: true,
    };
    expect(markedLine(workingPage)).toContain("Write to it");

    // Agent fails right as user presses Enter aimed at "Write to it".
    tax.end = "failed";
    tax.endedAt = MADE_UP_AT;
    tax.reason = "Too much for this model to read";
    const pressed = pressJobPage(workingPage, "", ENTER);
    expect(pressed.effect).not.toEqual(expect.objectContaining({ kind: "again" }));

    // Even with 0 steps, stray Enter does not trigger "again", and Down still reaches "Do this part again".
    const mail = [...board.current()].find(({ name }) => name === "Mail")!;
    mail.end = "failed";
    mail.endedAt = MADE_UP_AT;
    mail.reason = "Too much for this model to read";
    const noStepsPage: PageScreen = {
      ...screenOf(
        jobs,
        {
          ...pageFor(pageAt({ ...(job.open as { board: number }), agent: mail.id })),
          marked: "write",
        },
        "large",
        { now: MADE_UP_AT },
      ),
      controls: true,
    };
    expect(pressJobPage(noStepsPage, "", ENTER).effect).toBeUndefined();
    const afterDown = after(noStepsPage, DOWN);
    expect(markedLine(afterDown)).toContain("Do this part again");
  });

  it("keeps way, task, first step, and keys rows anchored across lifecycle changes and bounds huge step output (B2/B6)", () => {
    const boards = teamOf([
      {
        name: "Lights",
        task: "Write street lights",
        read: [["src/game.js", "line ".repeat(10_000)]],
      },
      { name: "Audio", task: "Write synth" },
    ]);
    const board = boards.boards[0]!;
    const lights = [...board.current()].find(({ name }) => name === "Lights")!;
    const jobs = pagesOnBoards(boards);
    const job = jobs.now().jobs[0]!;
    const atPage = (now: number, marked?: string): PageScreen => ({
      ...screenOf(
        jobs,
        {
          ...pageFor(pageAt({ ...(job.open as { board: number }), agent: lights.id })),
          ...(marked === undefined ? {} : { marked }),
        },
        "large",
        { now },
      ),
      controls: true,
    });
    const idx = (scr: PageScreen, needle: string): number =>
      linesOf(scr).findIndex((line) => line.includes(needle));
    const s0 = atPage(MADE_UP_AT);
    const way0 = idx(s0, "Chat › ");
    const task0 = idx(s0, "Write street lights");
    const step0 = idx(s0, "src/game.js");
    const keys0 = linesOf(s0).length - 2;

    // 25s silence
    lights.asks = { is: "sent", at: MADE_UP_AT };
    const sSilent = atPage(MADE_UP_AT + 25_000);
    expect(idx(sSilent, "Chat › ")).toBe(way0);
    expect(idx(sSilent, "Write street lights")).toBe(task0);
    expect(idx(sSilent, "src/game.js")).toBe(step0);
    expect(linesOf(sSilent).length - 2).toBe(keys0);

    // Agent finishes
    delete lights.asks;
    lights.end = "done";
    lights.endedAt = MADE_UP_AT + 30_000;
    lights.sentence = "Street lights are wired cleanly.";
    const sDone = atPage(MADE_UP_AT + 30_000);
    expect(idx(sDone, "Chat › ")).toBe(way0);
    expect(idx(sDone, "Write street lights")).toBe(task0);
    expect(idx(sDone, "src/game.js")).toBe(step0);
    expect(linesOf(sDone).length - 2).toBe(keys0);

    // Huge 50k-char step output renders cleanly and quickly (<25ms).
    const t0 = performance.now();
    drawJobPage(sDone);
    expect(performance.now() - t0).toBeLessThan(25);
  });

  it("displays human role names matching the right-side panel on Swarm Board, Agent Detail, breadcrumb, and search", () => {
    const boards = teamOf([
      { name: "p1", task: "Write neon-district/physics.js" },
      { name: "p2", task: "Write neon-district/collision.js" },
      { name: "p3", task: "Write src/vehicle-dynamics.ts" },
      { name: "p4", task: "Write src/auth/index.ts" },
      { name: "p5", task: "Write HUD.ts" },
    ]);
    const board = boards.boards[0]!;
    const byId = new Map([...board.current()].map((h) => [h.memberId, h]));
    byId.get("p1")!.name = "physics.js";
    byId.get("p2")!.name = "collision.js";
    byId.get("p3")!.name = "src/vehicle-dynamics.ts";
    byId.get("p4")!.name = "src/auth/index.ts";
    byId.get("p5")!.name = "HUD.ts";
    const collision = byId.get("p2")!;
    collision.steps.push({
      id: "s-fail",
      at: MADE_UP_AT - 8_000,
      endedAt: MADE_UP_AT - 5_000,
      ok: false,
      words: { doing: "writing", did: "wrote", subject: "physics.js" },
    });
    collision.asks = { is: "sent", at: MADE_UP_AT - 4_000 };
    const jobs = pagesOnBoards(boards);
    const job = jobs.now().jobs[0]!;
    const swarmScreen = screenOf(jobs, pageFor(pageAt(job.open)), "large", { now: MADE_UP_AT });
    const swarmText = text(swarmScreen);
    expect(swarmText).toMatch(/\nPhysics +working/u);
    expect(swarmText).toMatch(/\nCollision +working +Waiting for Opus 5\.6 · 4s/u);
    expect(swarmText).not.toContain("Wrote physics.js · waiting for Opus 5.6");
    expect(swarmText).toMatch(/\nVehicle dynamics +working/u);
    expect(swarmText).toMatch(/\nAuth +working/u);
    expect(swarmText).toMatch(/\nHUD +working/u);
    expect(swarmText).not.toMatch(/\n(?:physics|collision)\.js +/u);
    expect(swarmText).toContain("Enter opens Physics");

    // Drilling into an agent shows the human name in the breadcrumb too.
    const detail = after(swarmScreen, ENTER);
    expect(linesOf(detail)[1]).toMatch(/^Chat › .+ › Physics +working/u);

    // Search matches both the human role name ("Collision") and raw filename ("collision.js").
    const searchHuman = after(
      screenOf(jobs, pageFor(pageAt(job.open)), "small", { now: MADE_UP_AT }),
      "Collision",
    );
    expect(text(searchHuman)).toMatch(/\nCollision +working/u);
    const searchRaw = after(
      screenOf(jobs, pageFor(pageAt(job.open)), "small", { now: MADE_UP_AT }),
      "collision.js",
    );
    expect(text(searchRaw)).toMatch(/\nCollision +working/u);
  });

  it("keeps 1,000-agent drill-down and Up/Down fast via indexed Job snapshots", () => {
    const boards = teamOf(
      Array.from({ length: 1_000 }, (_, index) => ({
        name: `agent-${index}`,
        task: `Edit src/part${index % 6}/file${index}.ts`,
        ...(index % 3 === 0 ? { end: { ok: true, says: "Updated cleanly." } } : {}),
      })),
    );
    const jobs = pagesOnBoards(boards);
    const root = screenOf(jobs, pageFor(pageAt(jobs.now().jobs[0]!.open)), "large");
    // Open the first part slice (`some part:...`) and press Down 20 times.
    const openedPart = after(root, ENTER);
    const t0 = performance.now();
    let cur = openedPart;
    for (let i = 0; i < 20; i += 1) {
      cur = after(cur, DOWN);
      drawJobPage(cur);
    }
    const elapsedMs = performance.now() - t0;
    expect(linesOf(cur)).toHaveLength(SIZES.large[2]);
    // 20 frames over a 1,000-agent swarm should average well under 25ms each even on busy CI.
    expect(elapsedMs / 20).toBeLessThan(25);
  });
});

describe("pause, hold, sort and filter", () => {
  const swarm = (names: readonly string[], done: readonly string[] = []) => {
    const boards = teamOf(
      names.map((name) => ({
        name,
        task: `Look at ${name}.js`,
        ...(done.includes(name) ? { end: { ok: true, says: "Nothing is wrong here." } } : {}),
      })),
    );
    const jobs = pagesOnBoards(boards);
    const { open } = jobs.now().jobs[0]! as { open: Extract<JobPage, { board: number }> };
    const board = jobs.board(open)!;
    const agent = (name: string) => [...board.current()].find((one) => one.name === name)!;
    const pageOf = (name: string) => pageFor(pageAt({ ...open, agent: agent(name).id }));
    return { jobs, board, agent, pageOf, page: pageFor(pageAt(open)) };
  };
  /** Enter on the row that begins with `words`, however far down it stands. */
  const chosen = (screen: PageScreen, words: string) => {
    // What can be done stands below the list, and Up from its first row leads there.
    for (const way of [DOWN, UP]) {
      let at = way === UP ? after(screen, { home: true }) : screen;
      for (let tries = 0; tries < 40; tries += 1) {
        if (markedLine(at).startsWith(words)) return pressJobPage(at, "", ENTER);
        at = after(at, way);
      }
    }
    throw new Error(`No row begins with ${words}:\n${text(screen)}`);
  };
  const on = (screen: PageScreen, words: string): PageScreen => ({
    ...screen,
    view: chosen(screen, words).view as PageScreen["view"],
  });
  /** The names in the list, from above. */
  const listed = (screen: PageScreen, names: readonly string[]): readonly string[] => {
    const { rows, keys } = drawJobPage(screen);
    return [...keys.keys()].flatMap((row) =>
      names.filter((name) => textOf(rows[row]!).startsWith(`${name} `)),
    );
  };

  it.each(ALL_SIZES)("%s: one agent is paused and goes on again from its page", (size) => {
    const { jobs, agent, pageOf } = swarm(["Tax", "Mail"]);
    const screen = screenOf(jobs, pageOf("Tax"), size, { controls: true });
    const paused = chosen(screen, "Pause it");
    expect(paused.effect).toEqual({ kind: "pause", helper: agent("Tax") });
    expect(paused.view.notice).toBe("Tax works on and stops before its next task");
    agent("Tax").paused = true;
    // The mark stays on the same row, and never comes to the one that stops.
    const now = { ...screen, view: paused.view as PageScreen["view"] };
    expect(markedLine(now)).toMatch(/^Let it go on +You paused it/u);
    expect(pressJobPage(now, "", ENTER).effect).toEqual({ kind: "resume", helper: agent("Tax") });
  });

  it("a paused agent that is done with its task can go on, one that was not paused has nothing to pause", () => {
    const { jobs, agent, pageOf } = swarm(["Tax", "Mail"], ["Tax"]);
    const screen = screenOf(jobs, pageOf("Tax"), "middle", { controls: true });
    expect(text(screen)).not.toMatch(/Pause it|Let it go on/u);
    agent("Tax").paused = true;
    expect(chosen(screen, "Let it go on").effect).toEqual({
      kind: "resume",
      helper: agent("Tax"),
    });
  });

  it("the list says who was paused", () => {
    const { jobs, agent, page } = swarm(["Tax", "Mail"]);
    agent("Tax").paused = true;
    const lines = linesOf(screenOf(jobs, page, "middle", { controls: true }));
    expect(lines.find((line) => line.startsWith("Tax "))).toContain("Stops before its next job");
    expect(lines.find((line) => line.startsWith("Mail "))).not.toContain("Stops before");
  });

  it.each(ALL_SIZES)("%s: the team is held and let go on from its page", (size) => {
    const { jobs, board, page } = swarm(["Tax", "Mail"]);
    const screen = screenOf(jobs, page, size, { controls: true });
    const held = chosen(screen, "Hold the team");
    expect(held.effect).toEqual({ kind: "hold" });
    expect(held.view.notice).toBe("No new task begins, who works goes on");
    board.held = true;
    const now = { ...screen, view: held.view as PageScreen["view"] };
    expect(markedLine(now)).toMatch(/^Let the team go on +You hold it/u);
    expect(pressJobPage(now, "", ENTER).effect).toEqual({ kind: "release" });
  });

  it("nothing is offered to pause or hold where no control reaches it", () => {
    const { jobs, page, pageOf } = swarm(["Tax", "Mail"]);
    for (const at of [page, pageOf("Tax")])
      expect(text(screenOf(jobs, at, "large"))).not.toMatch(/Pause it|Hold the team/u);
    const over = swarm(["Tax", "Mail"], ["Tax", "Mail"]);
    expect(text(screenOf(over.jobs, over.page, "large", { controls: true }))).not.toMatch(/Hold/u);
  });

  const NAMES = ["Tax", "Mail", "Cart", "Bills"] as const;

  it.each(ALL_SIZES)("%s: the list is sorted, and goes back to how it was", (size) => {
    const { jobs, agent, page } = swarm(NAMES);
    agent("Mail").tokens = { input: 9_000, output: 100, unknown: 0 } as never;
    agent("Bills").tokens = { input: 4_000, output: 100, unknown: 0 } as never;
    const screen = screenOf(jobs, page, size);
    const before = listed(screen, NAMES);
    const byName = on(on(screen, "Sort and filter"), "Name");
    expect(listed(byName, NAMES)).toEqual(["Bills", "Cart", "Mail", "Tax"]);
    expect(text(byName)).toContain("Sorted by name");
    const byTokens = on(on(byName, "Sort and filter"), "Tokens");
    expect(listed(byTokens, NAMES).slice(0, 2)).toEqual(["Mail", "Bills"]);
    const again = on(on(byTokens, "Sort and filter"), "As they began");
    expect(listed(again, NAMES)).toEqual(before);
    expect(text(again)).not.toContain("Sorted by");
  });

  it("the list shows one state only, says so, and keeps that while it is sorted and searched", () => {
    const { jobs, page } = swarm(NAMES, ["Tax", "Bills"]);
    const screen = screenOf(jobs, page);
    const choices = on(screen, "Sort and filter");
    expect(linesOf(choices)[1]).toMatch(/› Sort and filter/u);
    expect(linesOf(choices).at(-2)).toMatch(/Esc back to shop$/u);
    expect(text(choices)).toMatch(/\nDone +2 agents/u);
    // A state in which nobody is leads to an empty list: it is not offered.
    expect(text(choices)).not.toMatch(/\nFailed/u);
    const done = on(choices, "Done");
    expect(listed(done, NAMES)).toEqual(["Tax", "Bills"]);
    expect(text(done)).toContain("Only done · 2 of 4");
    const sorted = on(on(done, "Sort and filter"), "Name");
    expect(listed(sorted, NAMES)).toEqual(["Bills", "Tax"]);
    expect(text(sorted)).toContain("Only done · Sorted by name · 2 of 4");
    const searched = (search: string): PageScreen => ({
      ...sorted,
      view: { ...sorted.view, page: { ...sorted.view.page, search } },
    });
    expect(listed(searched("tax"), NAMES)).toEqual(["Tax"]);
    expect(listed(searched("mail"), NAMES)).toEqual([]);
    expect(text(searched("mail"))).toContain("Names with mail · Only done · 0 of 4");
    expect(listed(on(on(done, "Sort and filter"), "All"), NAMES)).toHaveLength(4);
  });

  it("whoever leaves the state that is shown leaves the list, and Enter then stops nobody", () => {
    const { jobs, agent, page } = swarm(NAMES, ["Tax"]);
    const screen = screenOf(jobs, page, "middle", { controls: true });
    const working = on(on(screen, "Sort and filter"), "Working");
    for (const name of ["Mail", "Cart", "Bills"])
      agent(name).needs = { id: name, at: 1, what: "x" };
    // The next count of the job.
    const later = {
      ...working,
      jobs: {
        ...jobs,
        job: () => ({ ...jobs.job(page.at.is === "job" ? page.at.of : ({} as JobPage))! }),
      },
    };
    expect(text(later)).toContain("Nobody is in this state now.");
    const { view, effect } = pressJobPage(later, "", ENTER);
    expect(effect).toBeUndefined();
    expect(view.question).toBeUndefined();
  });

  it("300 agents in parts: a filter goes through all of them, and a part has its own", () => {
    const root = madeUpPage("300", "whole shop", "large");
    const failed = on(on(root, "Sort and filter"), "Failed");
    expect(text(failed)).toContain("Only failed · 3 of 300");
    const { rows, keys } = drawJobPage(failed);
    const list = [...keys.keys()].map((row) => textOf(rows[row]!));
    expect(list.filter((line) => / failed /u.test(line))).toHaveLength(3);
    const part = on(root, "safety");
    const done = on(on(part, "Sort and filter"), "Done");
    expect(pageName(done.view.page, done)).toBe("safety");
    const all = /of (\d+) done/u.exec(text(part))![1];
    expect(text(done)).toMatch(new RegExp(`Only done · \\d+ of ${all}`, "u"));
    // The list before it is as it was.
    expect(pageName(after(done, ESC).view.page, done)).toBe("whole shop");
    expect(text(after(done, ESC))).not.toMatch(/Only done|Sorted by/u);
  });

  it("a thousand agents are sorted fast", () => {
    const names = Array.from({ length: 1_000 }, (_, index) => `n${index}`);
    const { jobs, page } = swarm(names);
    let screen = on(on(screenOf(jobs, page, "large"), "Sort and filter"), "Name");
    drawJobPage(screen);
    const from = performance.now();
    for (let count = 0; count < 20; count += 1) {
      screen = after(screen, DOWN);
      drawJobPage(screen);
    }
    expect((performance.now() - from) / 20).toBeLessThan(25);
    expect(markedLine(screen)).toMatch(/^n20\b/u);
  });
});

/** The row that begins with `words` is marked: Up goes round the whole page, and what can be done stands at its end. */
function markedOn(screen: PageScreen, words: string): PageScreen {
  let at = screen;
  for (let tries = 0; tries < 40; tries += 1) {
    if (markedLine(at).startsWith(words)) return at;
    at = after(at, UP);
  }
  throw new Error(`No row begins with ${words}:\n${text(screen)}`);
}

describe("the limit of money beside what was spent", () => {
  const limited = (screen: PageScreen, limitUsd: number | undefined): PageScreen => ({
    ...screen,
    jobs: { ...screen.jobs, limitUsd: () => limitUsd },
  });

  it("stands behind the cost, and only when one is set", () => {
    const screen = madeUpPage("two swarms", "checkout");
    expect(linesOf(limited(screen, 5))[1]).toMatch(
      /^Chat › checkout +1m 14s · \$0\.44 so far · chat limit \$5\.00$/u,
    );
    expect(linesOf(limited(screen, undefined))).toEqual(linesOf(screen));
    expect(linesOf(screen)[1]).toMatch(/1m 14s · \$0\.44 so far$/u);
  });

  it("goes before the cost does where the window has no room for both", () => {
    const screen = limited(madeUpPage("two swarms", "checkout"), 5);
    expect(linesOf({ ...screen, columns: 46 })[1]).toMatch(/checkout +1m 14s · \$0\.44 so far$/u);
    expect(linesOf({ ...screen, columns: 30 })[1]).toMatch(/checkout +1m 14s$/u);
  });

  it("is not named where a plan pays, for no money is counted there", () => {
    const boards = teamOf([
      { name: "Tax", task: "Look at tax.js" },
      { name: "Mail", task: "Look at mail.js" },
    ]);
    const jobs = pagesOnBoards(boards);
    const { open } = jobs.now().jobs[0]!;
    const screen = limited(screenOf(jobs, pageFor(pageAt(open))), 5);
    expect(text(screen)).toContain("chat limit $5.00");
    jobs.board(open)!.planPays = true;
    expect(text(screen)).not.toContain("limit");
  });
});

describe("five thousand agents", () => {
  const boards = teamOf(
    Array.from({ length: 5_000 }, (_, index) => ({
      name: `n${index}`,
      task: `Read src/part${index % 6}/f${index}.js`,
      ...(index % 5 === 0 ? { end: { ok: true, says: "Nothing is wrong here." } } : {}),
    })),
  );
  const jobs = pagesOnBoards(boards);
  const now = jobs.now();
  const held = { ...jobs, now: () => now, job: () => now.jobs[0] };
  const page = pageFor(pageAt(now.jobs[0]!.open));

  it.each(ALL_SIZES)("%s: no more rows than the page has, and the sum counts all", (size) => {
    const screen = screenOf(held, page, size);
    expect(linesOf(screen)).toHaveLength(SIZES[size][2]);
    expect(text(screen)).toContain("4,000 working · 1,000 of 5,000 done");
    const [some] = [...now.jobs[0]!.agents()];
    const found = after(screen, some!.name);
    expect(linesOf(found)).toHaveLength(SIZES[size][2]);
    expect(text(found)).toMatch(new RegExp(`\\n${some!.name} +working `, "u"));
    const byName = after(markedOn(screen, "Sort and filter"), ENTER);
    const sorted = after(markedOn(byName, "Name"), ENTER);
    expect(linesOf(sorted)).toHaveLength(SIZES[size][2]);
    expect(text(sorted)).toContain("Sorted by name");
  });

  it("Up and Down stay quick", () => {
    let screen = after(screenOf(held, page, "large"), ENTER);
    drawJobPage(screen);
    const from = performance.now();
    for (let count = 0; count < 20; count += 1) {
      screen = after(screen, DOWN);
      drawJobPage(screen);
    }
    expect((performance.now() - from) / 20).toBeLessThan(250);
  });
});

describe("save or shorten what a team said", () => {
  const long = "The rate is wrong.\nIt is 19 and not 16, see line 4.";
  const team = () => {
    const boards = teamOf([
      { name: "Tax", task: "Look at tax.js", end: { ok: true, says: long } },
      { name: "Mail", task: "Look at mail.js" },
    ]);
    const jobs = pagesOnBoards(boards);
    const { open } = jobs.now().jobs[0]!;
    return { board: jobs.board(open)!, page: pageFor(pageAt(open)), jobs };
  };

  it.each(ALL_SIZES)("%s: one row leads to both, and saving stands first", (size) => {
    const { page, jobs } = team();
    const screen = screenOf(jobs, page, size);
    const both = after(markedOn(screen, "Save or shorten messages"), ENTER);
    expect(linesOf(both).find((line) => line.includes("›"))).toMatch(
      /› Save or shorten messages$/u,
    );
    expect(markedLine(both)).toMatch(/^Save them to a file/u);
    const { effect, view } = pressJobPage(both, "", ENTER);
    expect(effect).toMatchObject({ kind: "save talk" });
    // Whether it is saved is said once the file is there.
    expect(view.notice).toBe("Saving them");
    const whole = (effect as { text: string }).text;
    expect(whole).toContain(long);
    expect(whole).toContain("Look at mail.js");
    expect(pressJobPage(after(both, DOWN), "", ENTER).effect).toEqual({ kind: "shorten talk" });
    expect(pageName(after(both, ESC).view.page, both)).toBe(pageName(page, screen));
  });

  it("is not offered before anybody has said something", () => {
    const jobs = pagesOnBoards(
      teamOf([
        { name: "Tax", task: "Look at tax.js" },
        { name: "Mail", task: "Look at mail.js" },
      ]),
    );
    const page = pageFor(pageAt(jobs.now().jobs[0]!.open));
    expect(text(screenOf(jobs, page, "large"))).not.toContain("Save or shorten");
  });

  it("the page says how many are short already", () => {
    const { page, jobs, board } = team();
    board.feed.shortenAll();
    const both = after(markedOn(screenOf(jobs, page), "Save or shorten messages"), ENTER);
    expect(text(both)).toMatch(/\d+ messages, 1 of them shortened/u);
  });
});

describe("a lone agent and the earlier swarms of the chat", () => {
  const alone = (end?: { readonly ok: boolean; readonly says: string }) => {
    const boards = teamOf([
      { name: "Tax", task: "Look at tax.js", ...(end === undefined ? {} : { end }) },
    ]);
    const { jobs: old } = madeUpJobs("two swarms");
    const own = pagesOnBoards(boards);
    const [job] = own.now().jobs;
    expect(job!.kind).toBe("agent");
    return { job: job!, jobs: { ...own, earlier: () => old }, old };
  };

  it.each(ALL_SIZES)("%s: its page leads to all of them, and Esc comes back", (size) => {
    const { job, jobs, old } = alone();
    const screen = screenOf(jobs, pageFor(pageAt(job.open)), size, { controls: true });
    const row = markedOn(screen, "Everything in this chat");
    expect(markedLine(row)).toContain(`${old.length} from earlier`);
    const all = after(row, ENTER);
    expect(text(all)).toContain("Earlier in this chat");
    expect(text(all)).toContain("checkout");
    expect(markedLine(after(all, ESC))).toMatch(/^Everything in this chat/u);
  });

  it("is not marked first while anything else can be chosen, and stands below a question", () => {
    for (const end of [
      undefined,
      { ok: true, says: "Nothing is wrong here." },
      { ok: false, says: "executor-error:the input is too long" },
    ]) {
      const { job, jobs } = alone(end);
      const screen = screenOf(jobs, pageFor(pageAt(job.open)), "middle", { controls: true });
      expect(text(screen)).toContain("Everything in this chat");
      expect(markedLine(screen)).not.toMatch(/^(?:Everything|Stop|Pause)/u);
    }
    const { job, jobs } = alone();
    const [agent] = [...jobs.board(job.open)!.current()];
    agent!.needs = { id: "a", at: 1, what: "npm test" };
    const asks = screenOf(jobs, pageFor(pageAt(job.open)), "middle", { controls: true });
    expect(markedLine(asks)).toMatch(/^Open its question/u);
    expect(text(asks)).toContain("Everything in this chat");
  });

  it("is not offered without earlier ones", () => {
    const { job, jobs } = alone();
    const none = screenOf({ ...jobs, earlier: () => [] }, pageFor(pageAt(job.open)), "large");
    expect(text(none)).not.toContain("Everything in this chat");
  });
});
