import {
  createBaselineBashTools,
  createRunShellJobs,
  LocalSandbox,
  RUN_SHELL_JOBS,
  type ToolExecutionContext,
} from "@omega/core";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  aggregateProcesses,
  type RunningProcess,
  type SnapshotShellJob,
} from "../process-registry.js";
import { besideTheAnswer, trayEntriesFromProcesses } from "./background-tray.js";
import { fitBottomRow, NOTHING_RUNS, runningParts, workWords } from "./bottom-rows.js";
import { commandRow, linesOfJobs } from "./commands-beside.js";
import type { GovernedCommandRow } from "./governed-process-groups.js";
import { safeTuiCommand } from "./error-safety.js";

// A made-up key, put together here so that no scanner takes it for a real one.
const KEY = ["ghp", "aB3dE5fG7hJ9kL2mN4pQ6rS8tU1vW3xY5zA7"].join("_");
const FRONT = "(part hidden) ";
/** A running command as it reaches the rows below the input. */
const running = (command: string, id = "job_1"): RunningProcess =>
  ({ id, kind: "shell", status: "running", label: safeTuiCommand(command) }) as RunningProcess;
const rowOf = (command: string): string =>
  trayEntriesFromProcesses([running(command)], 0)[0]!.label;

describe("a command that runs beside the chat", () => {
  it("says in front of its name when more than a key is hidden", () => {
    for (const command of [
      `curl "https://a.test/v1?token=${KEY}&page=2"`,
      `cd shop && TOKEN=${KEY}; $TOKEN x; npm start`,
      `nohup curl "https://a.test/v1?token=${KEY}&page=2" > log.txt 2>&1 &`,
    ]) {
      expect(rowOf(command).startsWith(FRONT), rowOf(command)).toBe(true);
      expect(rowOf(command)).not.toContain(KEY.slice(4));
      expect(rowOf(command).split("hidden")).toHaveLength(2);
    }
  });

  it("keeps the name of an ordinary one", () => {
    expect(rowOf(`TOKEN=${KEY} npm start`)).toBe("npm start");
    expect(rowOf("npm run dev # the shop")).not.toContain("hidden");
  });

  it("says it of a command that a step has started and left running", () => {
    const left = (command: string): string => {
      const row = { pid: 501, pgid: 500, ppid: 1, command: "node" } as GovernedCommandRow;
      const { command: known } = commandRow(row, {
        expectedCommand: `bash -lc ${command}`,
        ended: true,
        group: 500,
      });
      const [process] = aggregateProcesses({
        shellJobs: [{ id: "pid-501", command: known, state: "running" } as SnapshotShellJob],
      });
      return trayEntriesFromProcesses(
        [{ ...process!, label: safeTuiCommand(process!.label) }],
        0,
      )[0]!.label;
    };
    expect(left(`node s.js "https://a.test/v1?token=${KEY}&page=2" > log.txt 2>&1 &`)).toBe(
      `${FRONT}node s.js https://a.test/v1?token=[redacted]`,
    );
    expect(left(`TOKEN=${KEY}; node s.js $TOKEN &`)).toMatch(/^\(part hidden\) node s\.js/u);
    expect(left(`TOKEN=${KEY} node s.js > log.txt &`)).toBe("node s.js");
  });

  it("says it of a command that was started to run on", async () => {
    const root = mkdtempSync(join(tmpdir(), "omega-line-"));
    const table = createRunShellJobs({ persistent: true });
    const lineOf = linesOfJobs(table);
    const shell = createBaselineBashTools({ backgroundJobs: true, allowNetwork: false }).find(
      ({ name }) => name === "shell",
    )!;
    const context = {
      sandbox: new LocalSandbox({ mode: "local", root }),
      [RUN_SHELL_JOBS]: table,
    } as unknown as ToolExecutionContext;
    try {
      await Promise.all(
        [`TOKEN=${KEY};sleep 30`, `TOKEN=${KEY} sleep 30`, "sleep 30"].map((command) =>
          shell.execute({ command, background: true }, context),
        ),
      );
      const shellJobs = table.list().map((job): SnapshotShellJob => {
        const { jobId: id, state, startedAt } = job;
        return { id, state, startedAt, command: lineOf(job) };
      });
      const running = aggregateProcesses({ shellJobs }).map((one) => ({
        ...one,
        label: safeTuiCommand(one.label),
      }));
      const rows = trayEntriesFromProcesses(running, 0).map(({ label }) => label);
      expect(rows).toHaveLength(3);
      expect(rows.filter((row) => row.startsWith(FRONT))).toHaveLength(1);
      expect(rows.filter((row) => row === "sleep 30")).toHaveLength(2);
      expect(JSON.stringify(rows)).not.toContain(KEY.slice(4));
    } finally {
      await table.reap();
      rmSync(root, { recursive: true, force: true });
    }
  }, 20_000);

  it("keeps its name in the bottom row in a narrow window, and says it where there is room", () => {
    const [work] = trayEntriesFromProcesses(
      [running(`sleep 25; echo "https://a.test/v1?token=${KEY}&page=2"`)],
      0,
    );
    for (const [columns, front] of [
      [120, FRONT],
      [40, FRONT],
      [16, ""],
    ] as const)
      expect(
        fitBottomRow(runningParts({ ...NOTHING_RUNS, works: [work!] }, 9_000), columns)
          .map(({ text }) => text)
          .join(""),
      ).toBe(`${front}sleep 25, 9s`);
    expect(workWords(work!, 9_000)).toBe(`${FRONT}sleep 25 · 9s`);

    const [long] = trayEntriesFromProcesses(
      [running(`bash -lc "$TOKEN; npm run ${"a".repeat(70)}"`)],
      0,
    );
    expect(workWords(long!, 9_000)).not.toContain("bash -lc");
  });

  it("stands there once while the answer waits for it", () => {
    for (const command of [
      `curl "https://a.test/v1?token=${KEY}&page=2"`,
      `curl -H "x-api-key: ${KEY}" https://a.test`,
      "npm test",
    ]) {
      const rows = trayEntriesFromProcesses([running(command, "pid-7")], 0);
      expect(rows).toHaveLength(1);
      expect(besideTheAnswer(rows, [safeTuiCommand(command)]), command).toHaveLength(0);
    }
  });
});
