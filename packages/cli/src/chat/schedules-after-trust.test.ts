/**
 * What becomes of a chat's schedules when the folder is trusted, or no longer trusted, while the chat is open: it goes on
 * with another store. A condition that is being checked at that moment fires once, and a start that failed is put back in the
 * store that the task was taken from.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { recordDirectoryTrustDecision } from "./directory-trust.js";
import { resolveScheduledTaskStorePath, workspaceScheduledTaskStore } from "./scheduler-store.js";
import {
  drainDueScheduledTaskStore,
  ScheduledRuns,
  type ScheduledTask,
  SchedulerService,
  type SchedulerServiceDeps,
} from "./scheduler.js";

const START = Date.parse("2027-03-01T10:00:00Z");
let root: string;
let file: string;
let env: NodeJS.ProcessEnv;
let ran: string[];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: START });
  root = mkdtempSync(path.join(tmpdir(), "omega-schedules-trust-"));
  file = resolveScheduledTaskStorePath(root);
  env = { ...process.env, OMEGA_HOME: path.join(root, "home") };
  ran = [];
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(root, { recursive: true, force: true });
});

const decide = (decision: "trusted" | "reduced"): void =>
  void recordDirectoryTrustDecision({ workspaceRoot: root, decision, sessionId: "test", env });
/** The scheduler of this window for the folder as it is trusted now, in place of `previous`. */
const scheduler = (
  previous?: SchedulerService,
  deps: Partial<SchedulerServiceDeps> = {},
): SchedulerService =>
  new SchedulerService({
    now: () => Date.now(),
    run: (task) => void ran.push(task.prompt),
    store: workspaceScheduledTaskStore(root, env),
    ...(previous !== undefined ? { previous } : {}),
    ...deps,
  });
const once = (prompt: string) => ({ prompt, trigger: { kind: "once", at: Date.now() } }) as const;
const inFile = (): ScheduledTask[] =>
  existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as ScheduledTask[]) : [];
/** The file can be read and not written, until the returned switch is called. */
function cannotWrite(): () => void {
  mkdirSync(`${file}.lock`, { recursive: true });
  return () => rmdirSync(`${file}.lock`);
}

const FILE_IS_THERE = {
  prompt: "file is there",
  trigger: { kind: "monitor", check: { kind: "file-exists", path: "x" } },
} as const;

it("a condition that is being checked when the folder is trusted fires once", async () => {
  let answer = (_met: boolean): void => {};
  const before = scheduler(undefined, {
    evaluateMonitor: () => new Promise<boolean>((resolve) => (answer = resolve)),
  });
  before.add(FILE_IS_THERE);
  const checking = before.tickMonitors();
  decide("trusted");
  const after = scheduler(before, { evaluateMonitor: async () => true });
  answer(true);
  expect(await checking).toEqual([]);
  await after.tickMonitors();
  await after.tickMonitors();
  expect(ran).toEqual(["file is there"]);
  expect(inFile()).toMatchObject([{ status: "fired", fireCount: 1 }]);
});

it("a condition that a replaced scheduler may no longer check is left to the one in its place", async () => {
  let answer = (_stop: { readonly stop: string }): void => {};
  const stopped: string[] = [];
  const before = scheduler(undefined, {
    evaluateMonitor: () => new Promise((resolve) => (answer = resolve)),
    onMonitorStopped: (_task, reason) => void stopped.push(reason),
  });
  before.add(FILE_IS_THERE);
  const checking = before.tickMonitors();
  decide("trusted");
  const after = scheduler(before, { evaluateMonitor: async () => true });
  answer({ stop: "not in this folder" });
  await checking;
  await after.tickMonitors();
  expect([stopped, ran]).toEqual([[], ["file is there"]]);
});

it("a task whose start failed while the file could not be written is put back when the folder's trust changed since", () => {
  decide("trusted");
  let writable = (): void => {};
  let starts = false;
  const run = (task: ScheduledTask): void => {
    if (starts) return void ran.push(task.prompt);
    writable = cannotWrite();
    throw new Error("the turn did not start");
  };
  const before = scheduler(undefined, { run });
  before.add(once("one"));
  expect(before.tick()).toEqual([]);
  expect(inFile()).toMatchObject([{ status: "fired", fireCount: 1 }]);
  decide("reduced");
  const after = scheduler(before, { run });
  expect(after.isIdle(Date.now())).toBe(false);
  writable();
  vi.setSystemTime(START + 32_000);
  after.tick();
  expect(inFile()).toMatchObject([{ status: "pending", fireCount: 0 }]);
  expect(inFile()[0]).not.toHaveProperty("takenBy");
  expect(after.list()).toEqual([]); // the folder is not trusted, so its task is not this chat's
  starts = true;
  decide("trusted");
  scheduler(after, { run }).tick();
  expect(ran).toEqual(["one"]);
});

it("line mode puts such a task back in the file too", async () => {
  decide("trusted");
  scheduler().add(once("one"));
  const runs = new ScheduledRuns();
  let writable = (): void => {};
  await drainDueScheduledTaskStore({
    ...{ store: workspaceScheduledTaskStore(root, env), runs, now: Date.now() },
    fire: () => {
      writable = cannotWrite();
      throw new Error("the turn did not start");
    },
  });
  decide("reduced");
  writable();
  const fire = (task: ScheduledTask): void => void ran.push(task.prompt);
  const store = workspaceScheduledTaskStore(root, env);
  await drainDueScheduledTaskStore({ store, runs, now: Date.now(), fire });
  expect(ran).toEqual([]);
  expect(inFile()).toMatchObject([{ status: "pending", fireCount: 0 }]);
});
