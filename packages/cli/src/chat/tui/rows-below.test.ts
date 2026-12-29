import { describe, expect, it } from "vitest";
import { type Job, type JobsNow, madeUpJobs, sumOf } from "./agent-groups.js";
import { RowsBelow } from "./rows-below.js";

const START = 1_000_000;

/** The rows of a chat with a clock that only the test moves. */
function chat() {
  let now = START;
  let version = 1;
  let jobs: readonly Job[] = [];
  let words = "";
  let picture: JobsNow = { version, jobs, sum: sumOf(jobs) };
  const set = (next: readonly Job[]): void => {
    jobs = next;
    picture = { version: (version += 1), jobs, sum: sumOf(jobs) };
  };
  const below = new RowsBelow({
    jobs: () => picture,
    isBoxEmpty: () => words.trim() === "",
    clock: () => now,
  });
  below.resize({ most: 5, hasRightSide: false, opened: undefined });
  return {
    below,
    set,
    wait(ms: number, step = 100): void {
      for (const until = now + ms; now < until; ) {
        now += step;
        below.look();
      }
    },
    write(text: string): void {
      below.hand();
      words = text;
      below.wrote(text);
    },
    now: () => now,
    names: () => below.rows().map(({ name }) => name),
  };
}

const [CHECKOUT, LANGUAGES, RELEASE, SERVER] = madeUpJobs("two swarms").jobs as readonly [
  Job,
  Job,
  Job,
  Job,
];
const begunAt = (job: Job, startedAt: number): Job => ({ ...job, startedAt });
function ended(job: Job, endedAt: number, how: "done" | "failed" = "done"): Job {
  const { all } = job.numbers;
  const { now: _now, ...rest } = job;
  return {
    ...rest,
    endedAt,
    numbers: {
      ...job.numbers,
      working: 0,
      waiting: 0,
      done: how === "done" ? all : all - 1,
      failed: how === "done" ? 0 : 1,
    },
    outcome: { who: "tax", says: "One read is enough" },
  };
}
const needsYou = (job: Job): Job => ({
  ...job,
  numbers: { ...job.numbers, working: job.numbers.working - 1, needsYou: 1 },
});

describe("when the rows come", () => {
  it("with the first job that has lived a second, and never for a command alone", () => {
    const { below, set, wait, now } = chat();
    set([begunAt(SERVER, now())]);
    wait(5000);
    expect(below.isThere()).toBe(false);
    set([begunAt(CHECKOUT, now()), SERVER]);
    wait(900);
    expect(below.isThere()).toBe(false);
    wait(1200);
    expect(below.isThere()).toBe(true);
    expect(below.rows()).toHaveLength(5);
  });

  it("not while words stand in the box, and not within three seconds after a key", () => {
    const { below, set, wait, write, now } = chat();
    write("half a sen");
    set([begunAt(CHECKOUT, now())]);
    wait(20_000);
    expect(below.isThere()).toBe(false);
    write("");
    wait(2800);
    expect(below.isThere()).toBe(false);
    wait(1500);
    expect(below.isThere()).toBe(true);
    // From then on the box stands where it is, whatever is written.
    write("more");
    wait(5000);
    expect(below.isThere()).toBe(true);
  });
});

describe("when the rows go", () => {
  const over = () => {
    const all = chat();
    all.set([begunAt(CHECKOUT, all.now())]);
    all.wait(4000);
    return all;
  };

  it("in the picture in which a message goes out that was begun after everything had ended", () => {
    const { below, set, wait, write, now } = over();
    set([ended(begunAt(CHECKOUT, START), now())]);
    wait(60_000);
    expect(below.isThere()).toBe(true);
    write("thanks");
    wait(1000);
    write("");
    expect(below.isThere()).toBe(true);
    expect(below.sent("thanks")).toBe(true);
    expect(below.isThere()).toBe(false);
    expect(below.current().jobs).toEqual([]);
  });

  it("not with a message that already waited, also when the teams of the chat forget the swarm then", () => {
    const { below, set, wait, write, now, names } = over();
    write("and the mail?");
    write("");
    wait(4000);
    set([ended(begunAt(CHECKOUT, START), now(), "failed")]);
    wait(2000);
    expect(below.sent("and the mail?")).toBe(false);
    set([]);
    wait(30_000);
    expect(names()).toEqual(["checkout"]);
    expect(below.current().sum.numbers.failed).toBe(1);
    // Another swarm comes below it, and the next message clears only what had ended before it was begun.
    set([begunAt(LANGUAGES, now())]);
    wait(3000);
    expect(names()[0]).toBe("checkout");
    write("next");
    write("");
    below.sent("next");
    expect(names()[0]).toBe("languages");
    expect(below.isThere()).toBe(true);
  });

  it("at once in another chat, also when everything had ended", () => {
    const { below, set, wait, now } = over();
    set([ended(begunAt(CHECKOUT, START), now())]);
    wait(1500);
    set([]);
    below.forget();
    expect(below.isThere()).toBe(false);
    wait(3000);
    expect(below.current().jobs).toEqual([]);
  });
});

describe("what changes when", () => {
  it("numbers and words together once a second; who needs you, a failure and an end at once", () => {
    const { below, set, wait, now } = chat();
    const job = begunAt(CHECKOUT, START - 5000);
    set([job]);
    wait(3500);
    let pictures = 0;
    let before = below.current();
    below.subscribe(() => {
      if (below.current() !== before) pictures += 1;
      before = below.current();
    });
    for (let at = 0; at < 40; at += 1) {
      set([{ ...job, now: { who: "tax", does: `Reading ${at}.js` } }]);
      wait(100);
    }
    expect(pictures).toBeGreaterThanOrEqual(3);
    expect(pictures).toBeLessThanOrEqual(5);
    for (const next of [
      needsYou(job),
      { ...job, numbers: { ...job.numbers, failed: 1, working: 3 } },
      ended(job, now()),
    ]) {
      set([next]);
      wait(200);
      expect(below.current().jobs[0]).toBe(next);
    }
  });

  it("puts the job in which somebody needs you on top, but never under a hand or a mark", () => {
    const { below, set, wait, write, names } = chat();
    const [first, second] = [begunAt(CHECKOUT, START - 9000), begunAt(LANGUAGES, START - 8000)];
    below.resize({ most: 3, hasRightSide: true, opened: undefined });
    set([first, second]);
    wait(3500);
    expect(names()).toEqual(["checkout", "languages"]);
    write("x");
    set([first, needsYou(second)]);
    wait(2500);
    expect(names()[0]).toBe("checkout");
    below.mark(true);
    wait(9000);
    expect(names()[0]).toBe("checkout");
    below.mark(false);
    wait(1500);
    expect(names()[0]).toBe("languages");
    write("");
    set([first, second]);
    wait(5000);
    expect(names()).toEqual(["checkout", "languages"]);
  });

  it("has the same number of rows for five agents and for twelve, and the sum of all jobs", () => {
    const { below, set, wait } = chat();
    set([CHECKOUT, LANGUAGES, RELEASE, SERVER].map((job) => begunAt(job, START - 5000)));
    wait(4000);
    expect(below.rows()).toHaveLength(5);
    expect(below.current().sum).toMatchObject({
      swarms: 2,
      workflows: 1,
      commands: 1,
      numbers: { working: 13 },
    });
  });
});

describe("thirty agents that work half a second each", () => {
  it("draws none of them for less than a second", () => {
    const { below, set, wait, now, names } = chat();
    const [one] = [...CHECKOUT.agents()];
    const job = begunAt(CHECKOUT, START - 5000);
    set([job]);
    wait(3500);
    const seen = new Map<string, number>();
    const stood: number[] = [];
    const look = (): void => {
      const there = new Set(names().filter((name) => name.startsWith("short")));
      for (const name of there) if (!seen.has(name)) seen.set(name, now());
      for (const [name, since] of seen)
        if (!there.has(name)) {
          stood.push(now() - since);
          seen.delete(name);
        }
    };
    const all: unknown[] = [];
    for (let at = 0; at < 30; at += 1) {
      const begun = now();
      all.unshift({ ...one!, id: `s${at}`, name: `short ${at}`, begunAt: begun, handedAt: begun });
      for (let step = 0; step < 5; step += 1) {
        set([{ ...job, agents: () => [...all] as never }]);
        wait(100);
        look();
      }
      all[0] = {
        ...one!,
        id: `s${at}`,
        name: `short ${at}`,
        begunAt: begun,
        handedAt: begun,
        end: "done",
        endedAt: now(),
        steps: [],
        sentence: "ok",
      };
    }
    set([{ ...job, agents: () => [...all] as never }]);
    wait(5000, 100);
    look();
    expect(stood.length).toBeGreaterThan(5);
    expect(Math.min(...stood)).toBeGreaterThanOrEqual(1000);
  });
});

describe("deduplicating superseded ended swarms", () => {
  it("does not resurrect an ended swarm when a newer board supersedes it with the same name", () => {
    const { below, set, wait } = chat();
    const first: Job = {
      ...CHECKOUT,
      id: "1/neon",
      name: "Make Neon District",
      open: { board: 1, group: "neon" },
      startedAt: START,
      endedAt: START + 1000,
    };
    const second: Job = {
      ...CHECKOUT,
      id: "2/neon",
      name: "Make Neon District",
      open: { board: 2, group: "neon" },
      startedAt: START + 5000,
      endedAt: START + 8000,
    };
    set([first]);
    wait(1500);
    expect(below.current().jobs.map(({ id }) => id)).toEqual(["1/neon"]);

    // Without calling sent(), the newer board replaces the older one with the same swarm name.
    set([second]);
    wait(1500);
    expect(below.current().jobs.map(({ id }) => id)).toEqual(["2/neon"]);
    expect(below.rows().map(({ name }) => name)).not.toContain("2 swarms");

    // A distinct swarm name from an earlier board is still preserved alongside it.
    const distinct: Job = {
      ...LANGUAGES,
      id: "1/lang",
      name: "Translate copy",
      open: { board: 1, group: "lang" },
      startedAt: START + 500,
      endedAt: START + 1200,
    };
    set([distinct, second]);
    wait(1500);
    set([second]);
    wait(1500);
    expect(
      below
        .current()
        .jobs.map(({ id }) => id)
        .sort(),
    ).toEqual(["1/lang", "2/neon"]);
  });

  it("keeps ended jobs from unrelated boards/groups and equal-timestamp distinct jobs", () => {
    const { below, set, wait } = chat();
    const endedUnrelated: Job = {
      ...CHECKOUT,
      id: "1/group-a",
      name: "Make Neon District",
      open: { board: 1, group: "group-a" },
      startedAt: START,
      endedAt: START + 1000,
    };
    const newerUnrelated: Job = {
      ...CHECKOUT,
      id: "2/group-b",
      name: "Make Neon District",
      open: { board: 2, group: "group-b" },
      startedAt: START + 5000,
    };
    set([endedUnrelated]);
    wait(1500);
    // Different board AND different group -> must NOT drop the ended job just because names match.
    set([newerUnrelated]);
    wait(1500);
    expect(
      below
        .current()
        .jobs.map(({ id }) => id)
        .sort(),
    ).toEqual(["1/group-a", "2/group-b"]);

    // Equal-timestamp distinct jobs even with matching group must NOT drop the ended job.
    const eqEnded: Job = {
      ...CHECKOUT,
      id: "10/shared",
      name: "Equal Start",
      open: { board: 10, group: "shared" },
      startedAt: START + 9000,
      endedAt: START + 9500,
    };
    const eqOther: Job = {
      ...CHECKOUT,
      id: "11/shared",
      name: "Equal Start",
      open: { board: 11, group: "shared" },
      startedAt: START + 9000,
    };
    set([eqEnded]);
    wait(1500);
    set([eqOther]);
    wait(1500);
    expect(below.current().jobs.map(({ id }) => id)).toContain("10/shared");
    expect(below.current().jobs.map(({ id }) => id)).toContain("11/shared");

    // Same-named PLAN_JOB ("plan") plans on different boards are board-local and must BOTH be preserved.
    const planBoard1: Job = {
      ...CHECKOUT,
      id: "20/plan",
      kind: "plan",
      name: "Ship release",
      open: { board: 20, group: "plan" },
      startedAt: START + 10_000,
      endedAt: START + 11_000,
    };
    const planBoard2: Job = {
      ...CHECKOUT,
      id: "21/plan",
      kind: "plan",
      name: "Ship release",
      open: { board: 21, group: "plan" },
      startedAt: START + 15_000,
    };
    set([planBoard1]);
    wait(1500);
    set([planBoard2]);
    wait(1500);
    expect(below.current().jobs.map(({ id }) => id)).toContain("20/plan");
    expect(below.current().jobs.map(({ id }) => id)).toContain("21/plan");
  });
});
