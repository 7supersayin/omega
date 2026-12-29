import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { recordDirectoryTrustDecision } from "./directory-trust.js";
import {
  createScheduledContinuations,
  runLineModeSchedule,
  saySchedulesNotSaved,
  scheduledContinuationsStorePath,
  type ScheduledContinuationScope
} from "./schedule-surface.js";
import type { ScheduledTask } from "./scheduler.js";
import { taskTreeBackgroundContinuationPrompt } from "./task-tree-continuation-hint.js";
import { InMemoryDurableRunStore, InMemoryMemoryStore } from "@omega/core";
import { chatCommand } from "../chat-command.js";

/** The on-disk store is read and written only in a trusted folder: record `trusted` for `dir` in a scratch Omega home. */
function trustedEnv(dir: string): NodeJS.ProcessEnv {
  const env = { ...process.env, OMEGA_HOME: join(dir, ".omega-home") };
  recordDirectoryTrustDecision({ workspaceRoot: dir, decision: "trusted", sessionId: "schedule-surface", env });
  return env;
}

const NOW = Date.parse("2026-10-01T00:00:00Z");
const tasks = (dir: string) => JSON.parse(readFileSync(join(dir, ".omega", "scheduled-tasks.json"), "utf8")) as { id: string; status: string; trigger: { kind: string } }[];

describe("runLineModeSchedule (on-disk)", () => {
  it("create, list, cancel round-trip through the file; ids come back from list", () => {
    const dir = mkdtempSync(join(tmpdir(), "el-l03-surf-"));
    const env = trustedEnv(dir);
    expect(runLineModeSchedule(dir, "/schedule in 5m review", false, NOW, env)).toMatch(/^scheduled sch_/);
    expect(runLineModeSchedule(dir, "/schedule on-event deploy notify team", false, NOW, env)).toContain("on event deploy");
    const [a, b] = tasks(dir);
    expect(a!.trigger.kind).toBe("once");
    expect(b).toMatchObject({ status: "waiting", trigger: { kind: "event" } });
    expect(runLineModeSchedule(dir, "/schedule list", false, NOW, env)).toContain(a!.id);
    expect(runLineModeSchedule(dir, `/schedule cancel ${a!.id}`, false, NOW, env)).toBe(`cancelled ${a!.id}\n`);
    expect(tasks(dir)[0]!.status).toBe("cancelled");
    expect(runLineModeSchedule(dir, "/schedule cancel nope", false, NOW, env)).toContain("no task nope");
  });
  it("accepts a validated saved workflow target and persists its input", () => {
    const dir = mkdtempSync(join(tmpdir(), "el-l03-workflow-"));
    const env = trustedEnv(dir);
    mkdirSync(join(dir, ".omega", "workflows"), { recursive: true });
    writeFileSync(join(dir, ".omega", "workflows", "nightly.workflow.json"), JSON.stringify({
      id: "nightly", name: "Nightly", entryNodeIds: ["input"], outputNodeId: "output",
      nodes: [{ id: "input", kind: "input" }, { id: "output", kind: "output" }],
      edges: [{ id: "input-output", source: "input", target: "output" }]
    }));
    const result = runLineModeSchedule(dir, "/schedule every 1d workflow /nightly release notes", false, NOW, env);
    expect(result).toContain("workflow /nightly release notes");
    expect(tasks(dir)[0]).toMatchObject({ workflow: { command: "/nightly", args: "release notes" }, status: "recurring" });
  });

  it("rejects a missing saved workflow without writing a task", () => {
    const dir = mkdtempSync(join(tmpdir(), "el-l03-missing-workflow-"));
    const env = trustedEnv(dir);
    expect(runLineModeSchedule(dir, "/schedule in 5m workflow /nightly", false, NOW, env)).toContain("not found or is invalid");
    expect(runLineModeSchedule(dir, "/schedule list", false, NOW, env)).toBe("no scheduled tasks\n");
  });

  it("a duration past the last date is refused and writes nothing", () => {
    const dir = mkdtempSync(join(tmpdir(), "el-l03-surf-"));
    const env = trustedEnv(dir);
    for (const line of ["/schedule in 99999999d x", "/schedule every 99999999d x", "/schedule in 100000000d x"]) {
      expect(runLineModeSchedule(dir, line, false, NOW, env)).toContain("bad duration");
    }
    expect(runLineModeSchedule(dir, "/schedule list", false, NOW, env)).toBe("no scheduled tasks\n");
  });

  it("a stored task whose time is not a date is skipped, kept in the file, and does not hide the others", () => {
    const dir = mkdtempSync(join(tmpdir(), "el-l03-surf-"));
    const env = trustedEnv(dir);
    runLineModeSchedule(dir, "/schedule in 5m review", false, NOW, env);
    const file = join(dir, ".omega", "scheduled-tasks.json");
    const unusable = { ...tasks(dir)[0]!, id: "sch_far", trigger: { kind: "once", at: 8_641_797_813_678_379 } };
    writeFileSync(file, JSON.stringify([unusable, ...tasks(dir)]));
    const listed = runLineModeSchedule(dir, "/schedule list", false, NOW, env, undefined, undefined, "dana");
    expect(listed).toContain("review");
    expect(listed).toContain("1 stored task was skipped: it has no usable time or trigger. Fix or remove it in .omega/scheduled-tasks.json.");
    expect(JSON.parse(runLineModeSchedule(dir, "/schedule list", true, NOW, env)).schedule).toMatchObject({ skipped: 1 });
    runLineModeSchedule(dir, "/schedule in 6m second", false, NOW, env);
    expect(tasks(dir)).toHaveLength(3);
    expect(tasks(dir)).toContainEqual(unusable);
  });

  it("json mode, bad duration, past time and monitors do not write", () => {
    const dir = mkdtempSync(join(tmpdir(), "el-l03-surf-"));
    const env = trustedEnv(dir);
    expect(JSON.parse(runLineModeSchedule(dir, "/schedule every 1h x --json", true, NOW, env)).schedule.scheduled.status).toBe("recurring");
    expect(runLineModeSchedule(dir, "/schedule in banana x", false, NOW, env)).toContain("bad duration");
    expect(runLineModeSchedule(dir, "/schedule at 2020-01-01T00:00 x", false, NOW, env)).toContain("past");
    expect(runLineModeSchedule(dir, "/schedule when-url https://example.com x", false, NOW, env)).toContain("interactive");
    expect(runLineModeSchedule(dir, "/schedule fire-event deploy", false, NOW, env)).toContain("interactive");
    expect(tasks(dir)).toHaveLength(1);
  });
});

describe("/schedule in line mode on a scheduled-task file that cannot be written", () => {
  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("keeps the schedules for this chat and says so once on stderr", () => {
    const dir = mkdtempSync(join(tmpdir(), "omega-sched-unwritable-"));
    const env = trustedEnv(dir);
    let err = "";
    const sayNotSaved = saySchedulesNotSaved({ stdout: { write: () => true }, stderr: { write: (text: string) => { err += text; return true; } } });
    const run = (line: string) => runLineModeSchedule(dir, line, false, NOW, env, undefined, sayNotSaved);
    mkdirSync(join(dir, ".omega"), { mode: 0o555 });
    try {
      expect(run("/schedule every 2h say x")).toContain("scheduled sch_");
      run("/schedule every 3h say y");
      expect(run("/schedule list")).toMatch(/say x\n.*say y\n$/u);
      expect(err).toBe(`Schedules can not be saved in ${join(dir, ".omega", "scheduled-tasks.json")} (EACCES). New ones and changes hold for this chat only.\n`);
    } finally {
      chmodSync(join(dir, ".omega"), 0o755);
    }
  });
});

describe("/schedule in line mode on a scheduled-task file that cannot be read", () => {
  /** Runs a real line chat on a project with a folder in the place of the file. */
  async function chat(args: readonly string[], typed: { readonly lines: readonly string[]; readonly terminal: boolean; readonly folder?: string }) {
    const dir = mkdtempSync(join(tmpdir(), `omega-sched-line-${typed.folder ?? ""}`));
    const env = { ...trustedEnv(dir), OMEGA_TELEMETRY: "0" };
    mkdirSync(join(dir, ".omega", "scheduled-tasks.json"), { recursive: true });
    let out = "";
    let err = "";
    const stream = { write: (text: string) => { out += text; return true; } };
    const status = await chatCommand([...args, "--backend", "echo"], {
      stdout: stream,
      stderr: { write: (text: string) => { err += text; return stream.write(text); } },
      isTty: typed.terminal,
      stdinIsTty: typed.terminal,
      workspace: dir,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      env,
      stdin: (async function* () { yield* typed.lines; })(),
    });
    return { status, out, err };
  }
  const reason = /^the scheduled tasks can not be read: E.*scheduled-tasks\.json/mu;

  it.each(["/schedule every 2h say x", "/schedule list", "/schedule cancel all"])("a script that runs %s gets the reason and exit status 1", async (line) => {
    const { status, out, err } = await chat([line], { lines: [], terminal: false });
    expect(out).toMatch(reason);
    expect(err).toMatch(/^omega chat: \/schedule: the scheduled tasks can not be read: E/mu);
    expect(status).toBe(1);
  }, 60_000);

  it("piped input goes on with the next line and ends with exit status 1", async () => {
    const { status, out } = await chat([], { lines: ["/schedule list --json", "hello after", "/exit"], terminal: false });
    const answer = out.split("\n").find((text) => text.startsWith('{"schedule"'));
    expect((JSON.parse(answer ?? "{}") as { schedule?: { error?: string } }).schedule?.error).toMatch(reason);
    expect(out).toContain("Echo: hello after");
    expect(status).toBe(1);
  }, 60_000);

  it("at a terminal the chat goes on and ends with exit status 0", async () => {
    const { status, out, err } = await chat(["--no-tui"], { lines: ["/schedule list", "hello after", "/exit"], terminal: true });
    expect(out).toMatch(reason);
    expect(err).not.toContain("omega chat: /schedule");
    expect(out).toContain("hello after");
    expect(status).toBe(0);
  }, 60_000);

  it.skipIf(process.platform === "win32")("prints the path without its control characters", async () => {
    const { out } = await chat(["--no-tui"], { lines: ["/schedule list", "/exit"], terminal: true, folder: "a\u001b]0;title\u0007b" });
    expect(out).toMatch(reason);
    expect(out).not.toContain("\u001b]0;title");
  }, 60_000);
});

describe("the yes to a scheduled continuation of a task tree", () => {
  const PROMPT = taskTreeBackgroundContinuationPrompt({ route: "direct", waitMs: 100, maxSteps: 1 });
  type Tree = NonNullable<ScheduledContinuationScope["tree"]>;
  const tree = (id: string, step = "read") => ({ id, receipt: { steps: [step] } }) as unknown as Tree;
  const task = (over: Partial<ScheduledTask> = {}): ScheduledTask => ({
    ...{ id: "sch_1", prompt: PROMPT, trigger: { kind: "event", event: "later" } },
    ...{ status: "waiting", createdAt: 1, fireCount: 0 },
    ...over
  });
  const HERE: ReadonlySet<string> = new Set(["first", "second"]);

  function chat(dir = mkdtempSync(join(tmpdir(), "omega-continuation-")), home = join(dir, "home")) {
    const env = { OMEGA_HOME: home } as NodeJS.ProcessEnv;
    let scope: ScheduledContinuationScope = { tree: tree("first"), permissions: "default", unasked: false };
    const yes = createScheduledContinuations({ workspaceRoot: dir, env, now: () => scope });
    const change = (over: Partial<ScheduledContinuationScope>): void => { scope = { ...scope, ...over }; };
    /** The turn of a task that has fired. */
    const start = (one: ScheduledTask) => { yes.handOver(one); return yes.startTurn([one.id]); };
    return { dir, home, env, yes, change, start };
  }

  it("drives the tree it was given for with no card, once, and that tree only", () => {
    const { yes, start, change } = chat();
    yes.allow(task());
    expect(yes.refusal(task())).toBeUndefined();
    expect(start(task())).toEqual([]);
    expect(yes.drivableTrees(new Set())).toEqual(new Set(["first"]));
    change({ tree: tree("second") }); // started in this turn
    expect(yes.drivableTrees(HERE)).toBeUndefined();
    change({ tree: tree("first") });
    expect(yes.startTurn([])).toEqual([]); // a turn of the person
    expect(yes.drivableTrees(HERE)).toBe(HERE);
    expect(start(task())).toEqual([]); // the yes was for that one run: this one gets the card
    expect(yes.drivableTrees(HERE)).toBeUndefined();
  });

  it("holds for each run of a repeating schedule, whatever its next time is", () => {
    const { yes, start } = chat();
    const every = (nextAt: number) => task({ trigger: { kind: "every", intervalMs: 1_000, nextAt } });
    yes.allow(every(1_000));
    for (const at of [1_000, 2_000]) {
      expect(start(every(at))).toEqual([]);
      expect(yes.drivableTrees(new Set())).toEqual(new Set(["first"]));
    }
  });

  it.each([
    ["another tree", { tree: tree("second") }, "other-tree"],
    ["the same tree with other steps", { tree: tree("first", "write") }, "other-tree"],
    ["no tree any more", { tree: undefined }, "other-tree"],
    ["other permission settings", { permissions: "auto-edit" }, "permissions"]
  ] as const)("does not run with %s", (_, now, reason) => {
    const { yes, change } = chat();
    yes.allow(task());
    change(now);
    expect(yes.refusal(task())).toBe(reason);
    change({ unasked: true }); // in full access nothing is asked about
    expect(yes.refusal(task())).toBeUndefined();
  });

  it("is looked at again when the turn starts: another tree can have started while the prompt waited", () => {
    const { yes, change } = chat();
    yes.allow(task());
    yes.handOver(task());
    change({ tree: tree("second") });
    expect(yes.startTurn(["sch_1"])).toEqual([{ id: "sch_1", reason: "other-tree" }]);
    expect(yes.drivableTrees(HERE)).toBeUndefined();
  });

  it("asks when no yes fits: an edited schedule, one of an older version, one that was cancelled", () => {
    const { yes, start } = chat();
    yes.allow(task());
    const edited = task({ prompt: taskTreeBackgroundContinuationPrompt({ route: "society", waitMs: 100, maxSteps: 9 }) });
    for (const one of [edited, task({ id: "sch_old" }), task({ trigger: { kind: "event", event: "background:done" } })]) {
      expect(yes.refusal(one)).toBeUndefined();
      yes.startTurn([]);
      expect(start(one)).toEqual([]);
      expect(yes.drivableTrees(HERE)).toBeUndefined();
    }
    yes.allow(task({ id: "sch_2" }));
    yes.forget("sch_2");
    start(task({ id: "sch_2" }));
    expect(yes.drivableTrees(HERE)).toBeUndefined();
  });

  it("goes on when the chat is opened again in the folder, and not in a copy of the folder", () => {
    const first = chat();
    first.yes.allow(task());
    const text = readFileSync(scheduledContinuationsStorePath(first.env), "utf8");
    expect(text).not.toMatch(/drive_task_tree|"default"|"first"/u); // digests only
    const copy = chat(undefined, first.home);
    copy.start(task());
    expect(copy.yes.drivableTrees(HERE)).toBeUndefined();
    const again = chat(first.dir, first.home);
    again.start(task());
    expect(again.yes.drivableTrees(new Set())).toEqual(new Set(["first"]));
    const third = chat(first.dir, first.home); // a task file that is set back
    third.start(task());
    expect(third.yes.drivableTrees(HERE)).toBeUndefined();
  });

  it("holds for this chat when it cannot be saved, and a broken file allows nothing", () => {
    const { yes, start, env, dir, home } = chat();
    mkdirSync(scheduledContinuationsStorePath(env), { recursive: true });
    yes.allow(task());
    start(task());
    expect(yes.drivableTrees(new Set())).toEqual(new Set(["first"]));
    const later = chat(dir, home);
    later.start(task());
    expect(later.yes.drivableTrees(HERE)).toBeUndefined();
  });

  it("has nothing to say about any other prompt", () => {
    const { yes, start, change } = chat();
    const other = task({ prompt: "check the mail" });
    yes.allow(other);
    change({ tree: tree("second") });
    expect(yes.refusal(other)).toBeUndefined();
    expect(start(other)).toEqual([]);
    expect(yes.drivableTrees(HERE)).toBe(HERE);
  });

  it("the list says why a schedule did not run", () => {
    const dir = mkdtempSync(join(tmpdir(), "el-l03-surf-"));
    const env = trustedEnv(dir);
    mkdirSync(join(dir, ".omega"), { recursive: true });
    writeFileSync(join(dir, ".omega", "scheduled-tasks.json"), JSON.stringify([task({ status: "fired", notRun: "permissions" })]));
    expect(runLineModeSchedule(dir, "/schedule list", false, NOW, env)).toContain("not run: the permission settings changed after it was scheduled");
  });
});
