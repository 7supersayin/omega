import { stripVTControlCharacters } from "node:util";
import { cellWidth, countWideSigns } from "../cell-width.js";
import { Terminal } from "@xterm/headless";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type Job, type JobsNow, madeUpJobs, sumOf } from "./agent-groups.js";
import type { MouseButtonEvent } from "./mouse.js";
import {
  fittedName,
  layOutSide,
  paintSide,
  RightSide,
  type SideLayout,
  type SideNow,
  sideRoom,
} from "./right-side.js";
import type { TeamHelper } from "./team-rows.js";
import { defaultTuiTheme, plainTuiTheme } from "./theme.js";

/** The rows as they are read, without colours: what a terminal shows of them. */
async function read(rows: readonly string[], columns: number): Promise<readonly string[]> {
  const terminal = new Terminal({ cols: columns, rows: rows.length, allowProposedApi: true });
  await new Promise<void>((done) => terminal.write(rows.join("\r\n"), done));
  const shown = rows.map(
    (_, at) => terminal.buffer.active.getLine(at)?.translateToString(true) ?? "",
  );
  terminal.dispose();
  return shown;
}

async function shown(
  jobs: JobsNow,
  [columns, rows]: readonly [number, number],
  open?: Job,
  before?: SideLayout["kept"],
): Promise<readonly string[]> {
  const room = sideRoom(columns, rows)!;
  const { rows: list } = layOutSide(jobs, { columns: room.columns, rows }, open?.open, before);
  expect(list.length).toBeLessThanOrEqual(rows);
  const all = await read(paintSide(list, room, rows, defaultTuiTheme), columns);
  // Two free columns before the words, and the last ones of the window stay empty.
  for (const row of all) expect(row.slice(0, room.from + 2).trim()).toBe("");
  return all.map((row) => row.slice(room.from + 2).trimEnd());
}

const text = (rows: readonly string[]): string => rows.join("\n").trim();
const only = (jobs: readonly Job[]): JobsNow => ({ version: 1, jobs, sum: sumOf(jobs) });

describe("what stands at the right", () => {
  it("two swarms, a workflow and a command: every agent and step by name with tokens", async () => {
    const out = text(await shown(madeUpJobs("two swarms"), [200, 50]));
    expect(out).toContain("2 swarms, 1 workflow\n13 agents working");
    expect(out).toMatch(/checkout +1\/5 done/u);
    expect(out).toMatch(/mail +Reading mail\.js +21k/u);
    expect(out).toMatch(/tests +.*done/u);
    expect(out).toMatch(/languages +1\/12 done/u);
    // All 12 agents shown individually (PARTS_FROM = 25), never collapsed into anonymous lumps.
    expect(out).toMatch(/polish +Reading pl\.json +21k/u);
    expect(out).toMatch(/spanish +Reading es\.json +21k/u);
    expect(out).not.toContain("1 done");
    expect(out).toMatch(/release check +2\/5 steps/u);
    expect(out).toMatch(/npm start +running/u);
  });

  it("whoever does a finished part once more stands among those who work", async () => {
    const [, languages] = madeUpJobs("two swarms").jobs;
    const agents = [...languages!.agents()];
    const busy = agents.find(({ end, queued }) => end === undefined && queued !== true)!;
    // The one that was done is at work again: jobs counts its part as done, and it as one who works.
    const now = agents.map((one) =>
      one.end === undefined ? one : { ...busy, id: one.id, name: one.name },
    );
    const numbers = { ...languages!.numbers, again: 1 };
    expect(numbers).toMatchObject({ all: 12, working: 8, waiting: 3, done: 1 });
    const swarm = { ...languages!, numbers, agents: () => [...now].reverse() };
    const rows = await shown(only([swarm]), [200, 50]);
    expect(rows.join("\n")).toContain("1 of 12 done");
    expect(rows.filter((row) => row.includes("Reading"))).toHaveLength(9);

    const { endedAt: _endedAt, steps: _steps, parts: _parts, ...one } = swarm;
    const alone: Job = {
      ...one,
      kind: "agent",
      numbers: { ...numbers, all: 1, working: 0, waiting: 0, done: 1 },
      now: { who: "polish", does: "Reading pl.json" },
    };
    expect(text(await shown(only([alone]), [200, 50]))).toContain("Reading pl.json");
  });

  it("a large swarm shows who needs you, its parts, and how many failed", async () => {
    const out = text(await shown(madeUpJobs("300"), [200, 50]));
    expect(out).toContain("1 swarm\n31 agents working");
    expect(out).toMatch(/whole shop +187\/300 done/u);
    expect(out).toMatch(/rates +.*needs you/u);
    expect(out).toMatch(/safety +58 of 80 done/u);
    expect(out).toMatch(/prices +9 of 20 done/u);
    expect(out).toContain("  3 failed");
    expect(out).toMatch(/npm start +running/u);
  });

  it("a single plan shows title, progress bar, and all steps, staying populated when opened", async () => {
    const plan = madeUpJobs("plan");
    const closed = text(await shown(plan, [221, 61]));
    expect(closed).toContain("create the game");
    expect(closed).toMatch(/2 of 5 steps +━+/u);
    expect(closed).toMatch(/Write the game +Reading map\.js/u);
    expect(closed).toMatch(/Bring it together +waiting/u);
    const opened = text(await shown(plan, [221, 61], plan.jobs[0]));
    expect(opened).toContain("❯ create the game");
    expect(opened).toMatch(/Write the game +Reading map\.js/u);
  });

  it("when all have ended it says so, and who failed stands first", async () => {
    const rows = text(await shown(madeUpJobs("all done"), [200, 50]));
    expect(rows).toContain("2 swarms, 1 workflow\nall ended\n");
    expect(rows).toMatch(/languages +11\/12 done\n  greek +.*failed/u);
  });

  it("has no room below 200 columns and 30 rows, and never takes the last column", () => {
    expect(sideRoom(199, 61)).toBeUndefined();
    expect(sideRoom(221, 29)).toBeUndefined();
    expect(sideRoom(200, 50)).toEqual({ from: 151, columns: 48 });
    expect(sideRoom(221, 61)).toEqual({ from: 172, columns: 48 });
    expect(sideRoom(260, 60)).toEqual({ from: 197, columns: 48 });
    expect(sideRoom(400, 60)).toEqual({ from: 267, columns: 48 });
  });

  it("in a low window every job keeps its row, and more than have room are counted", async () => {
    const jobs = madeUpJobs("two swarms");
    const low = await shown(jobs, [200, 30]);
    expect(text(low)).toMatch(/checkout[^]*languages[^]*release check[^]*npm start/u);
    expect(text(low)).toMatch(/\n {2}\d more working\n/u);
    expect(low.at(-1)).toBe("");
    const many = Array.from({ length: 40 }, (_, at) => ({
      ...jobs.jobs[at % 3]!,
      id: `job ${at}`,
      name: `job ${at}`,
    }));
    const crowded = await shown(only(many), [200, 30]);
    expect(crowded.filter((row) => row.startsWith("job "))).toHaveLength(24);
    expect(text(crowded)).toMatch(/\nand 16 more$/u);
  });
});

describe("names and what they do", () => {
  it("keeps whole words, and the number that tells two agents apart", () => {
    expect(fittedName("price check 12", 14)).toBe("price check 12");
    expect(fittedName("look at the price check 12", 14)).toBe("look 12");
    expect(fittedName("look at the price check 13", 14)).toBe("look 13");
    expect(fittedName("security", 14)).toBe("security");
  });

  it("no name can write into the terminal, end its row or turn the direction round", async () => {
    const [checkout] = madeUpJobs("two swarms").jobs;
    const bad = { ...checkout!, name: "a\u001B[2J\u001B[1;1Hb\nc\u202Ed \u276F e" };
    const room = sideRoom(221, 61)!;
    const { rows } = layOutSide(only([bad]), { columns: room.columns, rows: 61 });
    const painted = paintSide(rows, room, 61, defaultTuiTheme).join("");
    // Only colours and columns.
    expect(painted.replace(/\u001B\[[\d;]*[mG]/gu, "")).not.toMatch(/[\u001B\n\u202E\u276F]/u);
    expect(text(await shown(only([bad]), [221, 61]))).toContain("1 of 5 done");
  });

  it("a sign of two cells moves nothing: the state still ends at the edge", async () => {
    const [checkout, , , server] = madeUpJobs("two swarms").jobs;
    const wide = { ...checkout!, name: "\u6771\u4EAC \u5927\u962A" };
    const room = sideRoom(200, 50)!;
    const { rows } = layOutSide(only([wide, server!]), { columns: room.columns, rows: 50 });
    const terminal = new Terminal({ cols: 200, rows: 50, allowProposedApi: true });
    const painted = paintSide(rows, room, 50, defaultTuiTheme);
    await new Promise<void>((done) => terminal.write(painted.join("\r\n"), done));
    const cell = (x: number): string => terminal.buffer.active.getLine(4)!.getCell(x)!.getChars();
    expect([
      cell(room.from + 2),
      cell(room.from + room.columns - 3),
      cell(room.from + room.columns - 2),
    ]).toEqual(["\u6771", "e", " "]);
  });

  it("behind a sign whose width nobody knows every column is told", () => {
    const [checkout, , , server] = madeUpJobs("two swarms").jobs;
    const room = sideRoom(200, 50)!;
    const rowOf = (name: string): string =>
      paintSide(
        layOutSide(only([{ ...checkout!, name }, server!]), { columns: room.columns, rows: 50 })
          .rows,
        room,
        50,
        defaultTuiTheme,
      )[4]!;
    const columns = (row: string): readonly string[] => row.match(/\u001B\[\d+G/gu) ?? [];
    expect(columns(rowOf("checkout"))).toEqual(["\u001B[152G"]);
    expect(columns(rowOf("\u2764\uFE0F checkout")).length).toBeGreaterThanOrEqual(3);
  });

  it("without colours no surface is written, only words", () => {
    const room = sideRoom(200, 50)!;
    const { rows } = layOutSide(madeUpJobs("plan"), { columns: room.columns, rows: 50 });
    const painted = paintSide(rows, room, 50, plainTuiTheme);
    expect(painted.join("")).not.toMatch(/\u001B\[[34]8/u);
    expect(painted[0]).toBe("");
    expect(painted[1]).toContain("create the game");
  });
});

/** A swarm of which only the ones who work are told. */
function swarmOf(working: readonly string[], done = 0): JobsNow {
  const [, languages] = madeUpJobs("two swarms").jobs;
  const [sample] = languages!.agents();
  const agents = working.map(
    (name, at): TeamHelper => ({
      ...sample!,
      id: name,
      name,
      begunAt: at,
    }),
  );
  const { numbers } = languages!;
  return only([
    {
      ...languages!,
      numbers: {
        ...numbers,
        all: working.length + done,
        working: working.length,
        waiting: 0,
        done,
      },
      agents: () => [...agents].reverse(),
    },
  ]);
}

it("an agent keeps its row until it ends, and the one that comes takes the row that is free", () => {
  const size = { columns: 36, rows: 50 };
  const names = ({ rows }: SideLayout): readonly string[] =>
    rows.filter(({ does }) => does !== undefined).map(({ left }) => left[0]!.text);
  const first = layOutSide(swarmOf(["a", "b", "c", "d", "e", "f", "g", "h"], 4), size);
  expect(names(first)).toEqual(["a", "b", "c", "d", "e", "f", "g", "h"]);
  const next = layOutSide(
    swarmOf(["a", "b", "d", "e", "f", "g", "h", "i"], 5),
    size,
    undefined,
    first.kept,
  );
  expect(names(next)).toEqual(["a", "b", "i", "d", "e", "f", "g", "h"]);
  const low = layOutSide(swarmOf(["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"], 4), {
    columns: 36,
    rows: 14,
  });
  expect(names(low)).toEqual(["d", "e", "f", "g", "h", "i", "j"]);
});

describe("when it changes", () => {
  afterEach(() => vi.useRealTimers());
  const picture = Array.from({ length: 61 }, () => "chat").join("\n");
  const at = { columns: 221, theme: defaultTuiTheme, isRead: false };
  const [before, after] = [swarmOf(["one", "two"], 9), swarmOf(["one", "three"], 9)];

  function side() {
    vi.useFakeTimers();
    let current: SideNow | undefined = { jobs: before };
    const opened: unknown[] = [];
    const list = new RightSide(
      () => paints.push(list.paint(picture, at)),
      () => Date.now(),
    );
    const paints: string[] = [];
    list.take({ current: () => current, onOpen: (page) => opened.push(page) });
    const paint = (): string => list.paint(picture, at);
    paint();
    return { list, paints, opened, paint, set: (now: SideNow | undefined) => (current = now) };
  }

  it("what the rows below show stands here in the same picture, and no picture is asked for", () => {
    const { paint, set, paints } = side();
    set({ jobs: after });
    expect(paint()).toContain("three");
    set(undefined);
    expect(paint()).toBe(picture);
    vi.advanceTimersByTime(5_000);
    expect(paints).toEqual([]);
  });

  it("nothing changes while the wheel turns, also not who needs you", () => {
    const { list, paint, set, paints } = side();
    const [job] = after.jobs;
    vi.advanceTimersByTime(2_000);
    const stood = paint();
    list.wheelCame();
    set({ jobs: only([{ ...job!, numbers: { ...job!.numbers, working: 1, needsYou: 1 } }]) });
    for (let turn = 0; turn < 20; turn += 1) {
      list.wheelCame();
      vi.advanceTimersByTime(16);
      expect(paint()).toBe(stood);
    }
    vi.advanceTimersByTime(133);
    expect(paints).toHaveLength(0);
    vi.advanceTimersByTime(2);
    expect(paints).toHaveLength(1);
    expect(paints[0]).toContain("three");
  });

  it("a job that stands on top in the rows below stands on top here, too", () => {
    const { paint, set } = side();
    const jobs = madeUpJobs("two swarms");
    const words = (): string => stripVTControlCharacters(paint());
    set({ jobs });
    expect(words()).toMatch(/checkout[^]*languages[^]*release check/u);
    set({ jobs, onTop: [jobs.jobs[2]!.id] });
    expect(words()).toMatch(/release check[^]*checkout[^]*languages/u);
  });

  it("a screen that is read aloud has no list beside the chat", () => {
    const { list } = side();
    expect(list.paint(picture, { ...at, isRead: true })).toBe(picture);
  });

  it("a page as wide as the window keeps its words", () => {
    const { list, paint } = side();
    expect(paint()).toContain("languages");
    const wide = picture.replace("chat", "w".repeat(200));
    expect(list.paint(wide, at)).toBe(wide);
    // Blanks and a band of one colour are no words.
    expect(
      list.paint(picture.replace("chat", `\u001B[44m${" ".repeat(221)}\u001B[0m`), at),
    ).toContain("languages");
  });

  it("a click opens what stood there when the button went down, and nothing while Omega asks", () => {
    const { list, opened, paint, set } = side();
    const event = (kind: MouseButtonEvent["kind"], row: number, col = 190): MouseButtonEvent => ({
      kind,
      row,
      col,
      button: "left",
    });
    const [page] = before.jobs.map(({ open }) => open);
    const click = (row: number, mayOpen = true, col = 190): readonly boolean[] => [
      list.mouse(event("press", row, col), mayOpen),
      list.mouse(event("release", row, col), mayOpen),
    ];
    // The name of the swarm (row 2), one of its agents (row 5), an empty row (row 1), and what lies below the list.
    expect([click(2), click(5), click(1), click(40)].flat()).toEqual(Array(8).fill(true));
    expect(opened).toEqual([page, { ...page, agent: "one" }]);
    expect(click(2, false)).toEqual([true, true]);
    expect(click(2, true, 100)).toEqual([false, false]);
    expect(opened).toHaveLength(2);
    // Let go elsewhere, also in the chat: nobody meant it, and it is no mark either.
    expect([
      list.mouse(event("press", 5), true),
      list.mouse(event("drag", 9, 90), true),
      list.mouse(event("release", 9, 90), true),
    ]).toEqual([true, true, true]);
    expect(opened).toHaveLength(2);
    set(undefined);
    paint();
    expect(click(5)).toEqual([false, false]);
  });
});

it("a thousand agents are laid out and painted in a few milliseconds", () => {
  const jobs = swarmOf(
    Array.from({ length: 32 }, (_, at) => `agent ${at}`),
    968,
  );
  const room = sideRoom(221, 61)!;
  layOutSide(jobs, { columns: room.columns, rows: 61 });
  const from = performance.now();
  for (let turn = 0; turn < 20; turn += 1)
    paintSide(
      layOutSide(jobs, { columns: room.columns, rows: 61 }).rows,
      room,
      61,
      defaultTuiTheme,
    );
  expect((performance.now() - from) / 20).toBeLessThan(20);
});

describe("world-class live right side", () => {
  it("shows human names, elapsed time, tokens, thinking, and failed reason below failed agent", async () => {
    const [checkout] = madeUpJobs("two swarms").jobs;
    const [sample] = checkout!.agents();
    const { end: _end, endedAt: _endedAt, ...running } = sample!;
    const now = 2_000_000;
    const helpers: TeamHelper[] = [
      {
        ...running,
        id: "h1",
        name: "physics.js",
        begunAt: now - 42_000,
        asks: { is: "sent", at: now - 15_000 },
        steps: running.steps.map((st) => ({ ...st, endedAt: now - 30_000 })),
        tokens: { input: 12_000, output: 2_000, cached: 0, unknown: 0, usd: 0.05 },
      },
      {
        ...sample!,
        id: "h2",
        name: "police.js",
        begunAt: now - 60_000,
        endedAt: now - 10_000,
        end: "failed",
        reason: "Too much for this model to read",
        tokens: { input: 18_000, output: 1_000, cached: 0, unknown: 0, usd: 0.07 },
      },
    ];
    const job: Job = {
      ...checkout!,
      name: "Make Neon District",
      about: "Make Neon District playable.",
      numbers: {
        all: 2,
        working: 1,
        waiting: 0,
        done: 0,
        failed: 1,
        stopped: 0,
        stopping: 0,
        needsYou: 0,
      },
      agents: () => [...helpers].reverse(),
    };
    const room = sideRoom(221, 61)!;
    const { rows } = layOutSide(
      only([job]),
      { columns: room.columns, rows: 61 },
      undefined,
      new Map(),
      now,
      {
        ...job.open,
        agent: "h1",
      },
    );
    const rendered = (await read(paintSide(rows, room, 61, defaultTuiTheme), 221))
      .map((line) => line.slice(room.from + 2).trimEnd())
      .join("\n");
    expect(rendered).toContain("Make Neon District playable");
    expect(rendered).toContain("Police");
    expect(rendered).toContain("Too much for this model to read");
    expect(rendered).toMatch(/❯ Physics +Thinking +42s · 14k/u);
  });

  it("repaints at 1 Hz via subscribe when SideNow.at advances", () => {
    const listeners = new Set<() => void>();
    const [checkout] = madeUpJobs("two swarms").jobs;
    let tick = 2_000_000;
    const repaints: number[] = [];
    const side = new RightSide(
      () => repaints.push(tick),
      () => tick,
    );
    side.take({
      current: () => ({ jobs: only([checkout!]), at: tick }),
      onOpen: () => {},
      subscribe: (fn) => {
        listeners.add(fn);
        return () => listeners.delete(fn);
      },
    });
    const picture = Array.from({ length: 61 }, () => "chat").join("\n");
    side.paint(picture, { columns: 221, theme: defaultTuiTheme, isRead: false });
    tick += 1_000;
    for (const fn of listeners) fn();
    expect(repaints).toEqual([2_001_000]);
    side.stop();
    expect(listeners.size).toBe(0);
  });
});

describe("right-side agent row alignment and metadata polish", () => {
  it("keeps elapsed time on handedAt-only agents, never clips Wrote <file> to bare Wrote, and aligns activities", async () => {
    const [base] = madeUpJobs("two swarms").jobs;
    const now = 60_000;
    const mk = (id: string, name: string, extra: Record<string, unknown>) => ({
      id,
      name,
      task: name,
      handedAt: 15_000,
      heardAt: 55_000,
      steps: [],
      asking: new Map(),
      changed: new Set<string>(),
      teams: [],
      ...extra,
    });
    const agents = [
      mk("a1", "physics.js", {
        asks: { is: "sent", at: 20_000 },
        tokens: { input: 20_000, output: 7_000 },
      }),
      mk("a2", "Write the marketing home", {
        asks: { is: "sent", at: 20_000 },
        tokens: { input: 20_000, output: 7_000 },
      }),
      mk("a3", "collision.js", {
        end: "done",
        endedAt: 58_000,
        changed: new Set(["neon-district/collision.js"]),
        tokens: { input: 20_000, output: 6_000 },
      }),
      mk("a4", "police.js", {
        end: "failed",
        endedAt: 55_000,
        reason: "Too much for this model to read",
        tokens: { input: 8_000, output: 1_000 },
      }),
    ];
    const swarm: Job = {
      ...base!,
      name: "Make Neon District",
      about: "Make Neon District",
      numbers: {
        all: 4,
        working: 2,
        waiting: 0,
        done: 1,
        failed: 1,
        stopped: 0,
        stopping: 0,
        needsYou: 0,
      },
      agents: () => agents as never,
    };
    const room = sideRoom(221, 61)!;
    const { rows } = layOutSide(
      only([swarm]),
      { columns: room.columns, rows: 30 },
      undefined,
      new Map(),
      now,
    );
    const painted = paintSide(rows, room, 30, defaultTuiTheme);
    const rendered = text(await read(painted, 221));
    expect(rendered).toMatch(/1\/4 done · 1 failed +━+/u);
    expect(rendered).toMatch(/Physics +Thinking +45s · 27k/u);
    expect(rendered).toMatch(/Marketing +Thinking +45s · 27k/u);
    expect(rendered).toMatch(/Collision +collision\.js 43s 26k +done/u);
    expect(rendered).not.toContain("Wrote · 26k");
    expect(rendered).toMatch(/Police +40s · 9k +failed/u);
    // Razor-straight activity column alignment between short and long names:
    const lines = rendered.split("\n");
    const physLine = lines.find((l) => l.includes("Physics"))!;
    const mktLine = lines.find((l) => l.includes("Marketing"))!;
    expect(physLine.indexOf("Thinking")).toBe(mktLine.indexOf("Thinking"));
    // Monochrome fallback draws · for unfilled bar cells:
    const mono = text(await read(paintSide(rows, room, 30, plainTuiTheme), 221));
    expect(mono).toMatch(/1\/4 done · 1 failed +[━-]+·+/u);
  });

  it("never exceeds panelWidth at 221x61 after monochrome bar substitution even with wide ambiguous characters", async () => {
    const [base] = madeUpJobs("two swarms").jobs;
    const room = sideRoom(221, 61)!;
    expect(room.columns).toBe(48);
    countWideSigns({ isWide: () => true, isTold: false });
    try {
      for (const doneCount of [1, 2, 3]) {
        const swarm: Job = {
          ...base!,
          name: "Make Neon District",
          about: "Make Neon District",
          numbers: {
            all: 4,
            working: Math.max(0, 3 - doneCount),
            waiting: 0,
            done: doneCount,
            failed: 1,
            stopped: 0,
            stopping: 0,
            needsYou: 0,
          },
          agents: () => [],
        };
        const { rows } = layOutSide(
          only([swarm]),
          { columns: room.columns, rows: 30 },
          undefined,
          new Map(),
          60_000,
        );
        for (const theme of [plainTuiTheme, defaultTuiTheme]) {
          const painted = paintSide(rows, room, 30, theme);
          for (const row of painted) {
            expect(cellWidth(stripVTControlCharacters(row))).toBeLessThanOrEqual(room.columns);
          }
          const lines = await read(painted, 221);
          for (const line of lines) {
            expect(line.trimEnd().length).toBeLessThanOrEqual(room.from + room.columns);
          }
        }
      }
      // Even an explicitly over-wide barRest row containing 2-cell `·` clamps strictly within 48 cells.
      const forcedWide = paintSide(
        [
          {
            left: [{ text: "2/4 done · 1 failed", look: "soft" }],
            right: [
              { text: "---------", look: "barDone" },
              { text: "·········", look: "barRest" },
            ],
          },
        ],
        room,
        1,
        plainTuiTheme,
      );
      expect(cellWidth(stripVTControlCharacters(forcedWide[0]!))).toBeLessThanOrEqual(room.columns);
    } finally {
      countWideSigns(undefined);
    }
  });

  it("preserves distinct original names in right-side agent rows when shortened names collide", async () => {
    const [base] = madeUpJobs("two swarms").jobs;
    const [sample] = [...base!.agents()];
    const { end: _e, endedAt: _ea, queued: _q, ...running } = sample!;
    const agents = [
      { ...running, id: "h1", name: "Write tests", task: "Write tests" },
      { ...running, id: "h2", name: "Build tests", task: "Build tests" },
      { ...running, id: "h3", name: "Write physics", task: "Write physics" },
    ];
    const swarm: Job = {
      ...base!,
      name: "Verify release",
      about: "Verify release",
      numbers: {
        all: 3,
        working: 3,
        waiting: 0,
        done: 0,
        failed: 0,
        stopped: 0,
        stopping: 0,
        needsYou: 0,
      },
      agents: () => [...agents].reverse(),
    };
    const out = text(await shown(only([swarm]), [221, 61]));
    expect(out).toContain("Write tests");
    expect(out).toContain("Build tests");
    expect(out).toContain("Physics");
  });

  it("does not collide cached paints when pageKey delimiters or onTop elements differ", async () => {
    const [base] = madeUpJobs("two swarms").jobs;
    const [sample] = [...base!.agents()];
    const { end: _e, endedAt: _ea, queued: _q, ...running } = sample!;
    const jobA: Job = {
      ...base!,
      id: "a,b",
      name: "Alpha",
      open: { board: 1, group: "a:b" },
      agents: () => [{ ...running, id: "", name: "Physics", task: "Physics" }],
    };
    const jobB: Job = {
      ...base!,
      id: "a",
      name: "Beta",
      open: { board: 1, group: "a" },
      agents: () => [{ ...running, id: "b", name: "Lights", task: "Lights" }],
    };
    const jobs = only([jobA, jobB]);
    const picture = Array.from({ length: 40 }, () => "chat").join("\n");
    const at = { columns: 221, theme: defaultTuiTheme, isRead: false };
    let current: SideNow = {
      jobs,
      onTop: ["a,b"],
      marked: { board: 1, group: "a:b", agent: "" },
    };
    const side = new RightSide(
      () => {},
      () => 1_000_000,
    );
    side.take({ current: () => current, onOpen: () => {} });

    const first = side.paint(picture, at);
    // Delimiter collision case 1: `{ board: 1, group: "a:b", agent: "" }` vs `{ board: 1, group: "a", agent: "b" }`
    current = {
      jobs,
      onTop: ["a,b"],
      marked: { board: 1, group: "a", agent: "b" },
    };
    const second = side.paint(picture, at);
    expect(second).not.toBe(first);

    // Delimiter collision case 2: `agent: ""` vs `agent: undefined`
    current = {
      jobs,
      onTop: ["a,b"],
      marked: { board: 1, group: "a:b" },
    };
    const third = side.paint(picture, at);
    expect(third).not.toBe(first);

    // Delimiter collision case 3: `onTop: ["a,b"]` vs `onTop: ["a", "b"]`
    const fourthBefore = side.paint(picture, at);
    current = {
      jobs,
      onTop: ["a", "b"],
      marked: { board: 1, group: "a:b" },
    };
    const fourthAfter = side.paint(picture, at);
    const plainBefore = (await read(fourthBefore.split("\n"), 221)).join("\n");
    const plainAfter = (await read(fourthAfter.split("\n"), 221)).join("\n");
    expect(plainBefore.indexOf("Alpha")).toBeLessThan(plainBefore.indexOf("Beta"));
    expect(plainAfter.indexOf("Beta")).toBeLessThan(plainAfter.indexOf("Alpha"));
  });
});
