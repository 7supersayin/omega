// `omega workflow approve` on a run that waits for two approvals: both take the ids of the first listing.

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  AgentWorkflowRunner,
  EchoModelProvider,
  FileWorkflowRunStore,
  OmegaRuntime,
  ProviderRegistry,
  workflowRunApprovalRequests,
  type AgentWorkflow,
} from "@omega/core";
import { main } from "./index.js";

const workflow: AgentWorkflow = {
  id: "cli-two-questions",
  name: "CLI two questions",
  entryNodeIds: ["input"],
  outputNodeId: "final",
  nodes: [
    { id: "input", kind: "input" },
    { id: "refund", kind: "approval" },
    { id: "discount", kind: "approval" },
    { id: "final", kind: "output" },
  ],
  edges: ["refund", "discount"].flatMap((id) => [
    { id: `in-${id}`, source: "input", target: id },
    { id: `out-${id}`, source: id, target: "final" },
  ]),
};

let dir: string;
let home: string | undefined;
let printed: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "omega-cli-two-questions-"));
  home = process.env.OMEGA_HOME;
  process.env.OMEGA_HOME = path.join(dir, "home");
  printed = "";
  vi.spyOn(process.stdout, "write").mockImplementation((text) => {
    printed += String(text);
    return true;
  });
  process.exitCode = undefined;
});
afterEach(async () => {
  vi.restoreAllMocks();
  if (home === undefined) delete process.env.OMEGA_HOME;
  else process.env.OMEGA_HOME = home;
  process.exitCode = undefined;
  await rm(dir, { recursive: true, force: true });
});

it("takes both answers by the ids listed before the first, and neither twice", async () => {
  const storePath = path.join(dir, "runs.json");
  const store = new FileWorkflowRunStore(storePath);
  const input = { input: { order: "A-1" } };
  const runtime = new OmegaRuntime({
    providers: new ProviderRegistry().register(new EchoModelProvider()),
  });
  const record = await store.save({
    workflow,
    input,
    run: await new AgentWorkflowRunner({ runtime }).run(workflow, input),
  });
  const [refund, discount] = workflowRunApprovalRequests(record);
  expect([refund?.nodeId, discount?.nodeId]).toEqual(["refund", "discount"]);
  const approve = (id: string) =>
    main([
      "workflow",
      "approve",
      record.id,
      "--approval",
      id,
      "--reason",
      "Checked",
      "--run-store",
      storePath,
      "--provider",
      "echo",
    ]);

  await approve(refund!.id);
  expect(process.exitCode ?? 0).toBe(0);
  expect(
    workflowRunApprovalRequests((await store.get(record.id))!).map((gate) => gate.nodeId),
  ).toEqual(["discount"]);
  printed = "";
  await approve(refund!.id); // decided already: it must not count for the question that is still open
  expect(printed).toContain("Nothing changed.");
  expect((await store.get(record.id))?.status).toBe("waiting");
  expect(
    workflowRunApprovalRequests((await store.get(record.id))!).map((gate) => gate.nodeId),
  ).toEqual(["discount"]);
  process.exitCode = undefined;
  await approve(discount!.id);
  expect(process.exitCode ?? 0).toBe(0);
  expect((await store.get(record.id))?.status).toBe("succeeded");
});
