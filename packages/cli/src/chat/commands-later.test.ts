import { expect, it } from "vitest";
import { createCapabilitySlashCommands } from "./capability-surface.js";
import {
  capabilityCommandsLater,
  externalPlatformCommandsLater,
  readinessCommandsLater,
  realtimeCommandLater,
  workflowGuideCommandLater,
  workflowsCommandLater,
} from "./commands-later.js";
import { createExternalPlatformSlashCommands } from "./external-platform-surface.js";
import * as readiness from "./readiness-surface.js";
import { createRealtimeSlashCommand } from "./realtime-surface.js";
import {
  createWorkflowGuideSlashCommand,
  createWorkflowsSlashCommand,
} from "./workflow-guide-surface.js";

const words: string[] = [];
const input = {
  json: false,
  io: { stdout: { write: (text: string) => words.push(text) } },
} as never;
/** A list as the chat shows it. A function counts by being there. */
const shown = (commands: unknown): unknown =>
  JSON.parse(
    JSON.stringify(commands, (_key, value: unknown) =>
      typeof value === "function" ? "runs" : value,
    ),
  );

it("lists each command as its module does", () => {
  expect(shown(externalPlatformCommandsLater(input))).toEqual(
    shown(createExternalPlatformSlashCommands(input)),
  );
  expect(shown(capabilityCommandsLater(input))).toEqual(
    shown(createCapabilitySlashCommands(input)),
  );
  expect(shown(readinessCommandsLater(input))).toEqual(
    shown([
      readiness.createM1ReleaseSlashCommand(input),
      readiness.createM1ReleaseNotesSlashCommand(input),
      readiness.createComponentRoutesSlashCommand(input),
      readiness.createM1ProgressSlashCommand(input),
      readiness.createTodosSlashCommand(input),
      readiness.createM1BlockersSlashCommand(input),
      readiness.createReadinessSlashCommand(input),
    ]),
  );
  expect(shown(realtimeCommandLater(input))).toEqual(shown(createRealtimeSlashCommand(input)));
  expect(shown(workflowsCommandLater(input))).toEqual(shown(createWorkflowsSlashCommand(input)));
  expect(shown(workflowGuideCommandLater(input))).toEqual(
    shown(createWorkflowGuideSlashCommand(input)),
  );
});

it("runs the command of the module", async () => {
  await externalPlatformCommandsLater(input)
    .find(({ name }) => name === "/platforms")!
    .run("/platforms", undefined as never);
  const first = words.splice(0).join("");
  await createExternalPlatformSlashCommands(input)
    .find(({ name }) => name === "/platforms")!
    .run("/platforms", undefined as never);
  expect(first).not.toBe("");
  expect(first).toBe(words.splice(0).join(""));
});
