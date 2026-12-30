/** Words that the chat's model says to a swarm after it has read a secret: the swarm counts as one that has read it too. */
import type { ToolDefinition } from "@omega/core";
import { expect, it } from "vitest";
import { createUntrustedTurnReadTracker } from "./approval-gate.js";
import { type BesideScope, runBeside } from "./beside-scope.js";
import { noteSecretRead } from "./swarm-live-controls.js";

it("marks the swarm that hears it, and neither the chat nor another swarm", () => {
  const reads = createUntrustedTurnReadTracker([] as ToolDefinition[]);
  const swarm = (): BesideScope => ({
    signal: new AbortController().signal,
    level: "default",
    trusted: true,
    held: new Map([[reads.keeper, reads.keeper.hold().held]]),
    room: (wanted) => wanted,
    wiring: undefined,
  });
  const begins = (runId: string): void =>
    void reads.middleware.beforeAgent?.({
      agentId: "omega-chat",
      context: { runId },
    } as unknown as Parameters<NonNullable<typeof reads.middleware.beforeAgent>>[0]);
  begins("answer-1");
  const one = swarm();
  // The answer that started the first one is over: the next has a state of its own.
  begins("answer-2");
  const other = swarm();
  runBeside(one, () => noteSecretRead(reads, ".env"));
  expect(runBeside(one, () => reads.turnReadEvidence().sensitiveSource)).toBe(".env");
  expect(runBeside(other, () => reads.turnReadEvidence().sensitiveSource)).toBeUndefined();
  expect(reads.turnReadEvidence().sensitiveSource).toBeUndefined();
});
