import { stripVTControlCharacters } from "node:util";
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
  it("two swarms, a workflow and a command: every agent and step by name", async () => {
    expect(text(await shown(madeUpJobs("two swarms"), [200, 50]))).toBe(
      `
2 swarms, 1 workflow
13 agents working

checkout                5 agents
  mail      Reading mail.js
  security  Reading checkout.js
  tax       Reading tax.js
  tests                     done
  search    Searching for fetch(

languages              12 agents
  polish    Reading pl.json
  german    Reading de.json
  french    Reading fr.json
  czech     Reading cs.json
  danish    Reading da.json
  dutch     Reading nl.json
  greek     Reading el.json
  spanish   Reading es.json
  3 waiting
  1 done

release check            5 steps
  version                   done
  links                     done
  tests     Running npm test
  notes                  waiting
  publish                waiting

npm start                running`.trim(),
    );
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
    expect(rows).toContain("9 agents working");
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
    expect(text(await shown(madeUpJobs("300"), [200, 50]))).toBe(
      `
1 swarm
31 agents working

whole shop            300 agents
  rates                needs you
  safety           58 of 80 done
  speed            45 of 70 done
  tests            34 of 60 done
  words            24 of 40 done
  links            17 of 30 done
  prices            9 of 20 done
  3 failed

npm start                running`.trim(),
    );
  });

  it("a plan with all its steps, and a page that is open is only its name", async () => {
    const plan = madeUpJobs("plan");
    expect(text(await shown(plan, [221, 61]))).toBe(
      `
1 plan
1 agent working

create the game                     5 steps
  Look at what is                      done
  Decide how to build                  done
  Write the game  Reading map.js
  Check it                          waiting
  Bring it together                 waiting`.trim(),
    );
    expect(text(await shown(plan, [221, 61], plan.jobs[0]))).toBe(
      `
1 plan
1 agent working

create the game                you are here`.trim(),
    );
  });

  it("when all have ended it says so, and who failed stands first", async () => {
    const rows = text(await shown(madeUpJobs("all done"), [200, 50]));
    expect(rows).toContain("2 swarms, 1 workflow\nall ended\n");
    expect(rows).toContain(
      "languages              12 agents\n  greek                   failed\n  11 done",
    );
  });

  it("has no room below 200 columns and 30 rows, and never takes the last column", () => {
    expect(sideRoom(199, 61)).toBeUndefined();
    expect(sideRoom(221, 29)).toBeUndefined();
    expect(sideRoom(200, 50)).toEqual({ from: 163, columns: 36 });
    expect(sideRoom(221, 61)).toEqual({ from: 173, columns: 47 });
    expect(sideRoom(260, 60)).toEqual({ from: 193, columns: 48 });
    expect(sideRoom(400, 60)).toEqual({ from: 263, columns: 48 });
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
    expect(text(await shown(only([bad]), [221, 61]))).toContain("5 agents");
  });

  it("a sign of two cells moves nothing: the state still ends at the edge", async () => {
    const [checkout] = madeUpJobs("two swarms").jobs;
    const wide = { ...checkout!, name: "\u6771\u4EAC \u5927\u962A" };
    const room = sideRoom(200, 50)!;
    const { rows } = layOutSide(only([wide]), { columns: room.columns, rows: 50 });
    const terminal = new Terminal({ cols: 200, rows: 50, allowProposedApi: true });
    const painted = paintSide(rows, room, 50, defaultTuiTheme);
    await new Promise<void>((done) => terminal.write(painted.join("\r\n"), done));
    const cell = (x: number): string => terminal.buffer.active.getLine(4)!.getCell(x)!.getChars();
    expect([cell(room.from + 2), cell(room.from + 33), cell(room.from + 34)]).toEqual([
      "\u6771",
      "s",
      " ",
    ]);
  });

  it("behind a sign whose width nobody knows every column is told", () => {
    const [checkout] = madeUpJobs("two swarms").jobs;
    const room = sideRoom(200, 50)!;
    const rowOf = (name: string): string =>
      paintSide(
        layOutSide(only([{ ...checkout!, name }]), { columns: room.columns, rows: 50 }).rows,
        room,
        50,
        defaultTuiTheme,
      )[4]!;
    const columns = (row: string): readonly string[] => row.match(/\u001B\[\d+G/gu) ?? [];
    expect(columns(rowOf("checkout"))).toEqual(["\u001B[164G"]);
    expect(columns(rowOf("\u2764\uFE0F checkout"))).toEqual([
      "\u001B[164G",
      "\u001B[190G",
      "\u001B[199G",
    ]);
  });

  it("without colours no surface is written, only words", () => {
    const room = sideRoom(200, 50)!;
    const { rows } = layOutSide(madeUpJobs("plan"), { columns: room.columns, rows: 50 });
    const painted = paintSide(rows, room, 50, plainTuiTheme);
    expect(painted.join("")).not.toMatch(/\u001B\[[34]8/u);
    expect(painted[0]).toBe("");
    expect(painted[1]).toContain("1 plan");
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
  expect(names(low)).toEqual(["e", "f", "g", "h", "i", "j"]);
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
    expect(paints[0]).toContain("1 agent working");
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
    // The name of the swarm, one of its agents, an empty row, and what lies below the list.
    expect([click(5), click(6), click(1), click(40)].flat()).toEqual(Array(8).fill(true));
    expect(opened).toEqual([page, { ...page, agent: "one" }]);
    expect(click(5, false)).toEqual([true, true]);
    expect(click(5, true, 100)).toEqual([false, false]);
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
