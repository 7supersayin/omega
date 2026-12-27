import { sumOf, sumWords } from "./agent-groups.js";
import { expect, it } from "vitest";
import { formatBackgroundTasks } from "../background-tasks.js";
import {
  aggregateProcesses,
  COMMAND_OF_A_STEP,
  latestProcessOutput,
  type ProcessSnapshot,
} from "../process-registry.js";
import { advanceTray, EMPTY_TRAY, trayEntriesFromProcesses } from "./background-tray.js";
import { NOTHING_RUNS, runningNow } from "./bottom-rows.js";
import { commandsForTasks, endLine, stoppedWithChat } from "./work-beside.js";

/** No agent works. */
const NOBODY = sumOf([]);

const NOW = Date.parse("2026-12-26T12:00:00Z");
const ago = (seconds: number): string => new Date(NOW - seconds * 1_000).toISOString();
const SNAPSHOT: ProcessSnapshot = {
  shellJobs: [
    {
      id: "job_1",
      command: "npm",
      commandLine: "npm run dev",
      state: "running",
      startedAt: ago(720),
    },
    {
      id: "job_2",
      command: "npm",
      commandLine: "npm run build",
      state: "exited",
      exitCode: 0,
      startedAt: ago(100),
      endedAt: ago(7),
    },
    {
      id: "job_3",
      command: "node",
      commandLine: "node worker.mjs",
      state: "exited",
      exitCode: 1,
      startedAt: ago(30),
      endedAt: ago(16),
      output:
        "ready\nError: the queue is gone\nomega: .git changed while this command ran, by it or by another program.\n",
    },
    {
      id: "job_4",
      command: "node",
      commandLine: "node old.mjs",
      state: "killed",
      startedAt: ago(90),
      endedAt: ago(80),
    },
    { id: "pid-9", command: "npm test", detail: COMMAND_OF_A_STEP },
    { id: "qs-1", command: "git log", detail: "! shell" },
  ],
  backgroundTasks: [{ id: "bg-1", label: "check the tests", state: "running", startedAt: ago(60) }],
};
const processes = aggregateProcesses(SNAPSHOT);

it("/tasks names the commands beside the chat: what runs, and how the others ended", () => {
  const commands = commandsForTasks(processes, NOW);
  expect(formatBackgroundTasks([], false, { commands })).toBe(
    [
      "",
      "  Running now",
      "    npm run dev · 12m 00s",
      "  Ended",
      "    npm run build · done after 1m 33s",
      "    node worker.mjs · failed after 14s",
      "    node old.mjs · stopped after 10s",
      "",
    ].join("\n"),
  );
  expect(formatBackgroundTasks([], false, { commands: [] })).toContain(
    "No background tasks in this session.",
  );
  const json = JSON.parse(formatBackgroundTasks([], true, { commands })) as {
    readonly commands: readonly object[];
  };
  expect(json.commands[0]).toEqual({
    id: "job_1",
    command: "npm run dev",
    status: "running",
    startedAt: ago(720),
  });
  expect(JSON.parse(formatBackgroundTasks([], true))).not.toHaveProperty("commands");
});

it("the row, /tasks and the goodbye name the same commands", () => {
  const tray = advanceTray(EMPTY_TRAY, trayEntriesFromProcesses(processes, NOW), NOW);
  const { works } = runningNow({
    tray,
    onBoard: () => false,
    numbers: NOBODY.numbers,
    sum: sumWords(NOBODY),
    teams: [],
    cardsHidden: 0,
    cardShown: false,
    scheduled: 0,
    broken: [],
  });
  expect(NOTHING_RUNS.works).toEqual([]);
  expect(works.map(({ label }) => label)).toEqual(["npm run dev", "check the tests", "git log"]);
  expect(stoppedWithChat(processes, NOW)).toBe(
    "Stopped with this chat: npm run dev and the task “check the tests”. What the task did so far is kept: open the chat again, and /tasks shows how to go on with it.\n",
  );
});

it("the goodbye is silent when nothing ends with the window", () => {
  expect(stoppedWithChat([])).toBe("");
  expect(
    stoppedWithChat(aggregateProcesses({ shellJobs: SNAPSHOT.shellJobs!.slice(1) }), NOW),
  ).toBe("");
  expect(
    stoppedWithChat(aggregateProcesses({ shellJobs: SNAPSHOT.shellJobs!.slice(0, 1) }), NOW),
  ).toBe("Stopped with this chat: npm run dev.\n");
});

it("one line says how a command ended that nobody stopped", () => {
  const lines = trayEntriesFromProcesses(processes, NOW).map((entry) => endLine(entry)?.line);
  expect(lines.filter((line) => line !== undefined)).toEqual([
    "npm run build is done, after 1m 33s.",
    "node worker.mjs failed after 14s: Error: the queue is gone",
  ]);
  // Nobody knows how a process ended that is only gone.
  expect(
    endLine({
      id: "shell:pid-7",
      kind: "shell",
      label: "npm start",
      since: 0,
      status: "done",
      endedAt: 5,
    }),
  ).toBeUndefined();
});

it.each([
  "omega: .git and 2 more protected paths changed while this command ran, by it or by another program.",
  "Omega: this command or another program changed .omega.",
  "Omega may miss changes that commands make behind links in .git.",
  "Omega may miss changes that commands make in .git: not all of it was searched.",
])("the reason is the last line of the program itself, not: %s", (notice) => {
  expect(latestProcessOutput(`ready\nomega: no such file\n${notice}\n`)).toBe(
    "omega: no such file",
  );
});
