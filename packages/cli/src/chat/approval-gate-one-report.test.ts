import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { LocalSandbox, type ToolApprovalRequest } from "@omega/core";
import { afterEach, expect, it, vi } from "vitest";
import { makeChatApproveTool } from "./approval-gate.js";
import { asBuiltInCall } from "./built-in-request.test-helper.js";
import { chatSandboxPolicy } from "./sandbox-policy.js";

// vitest.setup.ts pins a confined host for the rest of the suite; this file counts the questions to a real sandbox.
vi.mock(
  "./shell-confinement-posture.js",
  async () => await vi.importActual("./shell-confinement-posture.js"),
);

let root: string | undefined;
afterEach(() => {
  if (root !== undefined) rmSync(root, { recursive: true, force: true });
});

const call = (name: string, args: Record<string, string>): ToolApprovalRequest =>
  asBuiltInCall({
    id: `approval-${name}`,
    toolName: name as ToolApprovalRequest["toolName"],
    callId: `call-${name}`,
    arguments: args,
    reason: "test approval",
  });

// On Linux each description of the sandbox looks for every host socket and every credential store, about 17 ms.
it("judges one command by one description of the sandbox, and the next one by a new one", async () => {
  root = mkdtempSync(path.join(tmpdir(), "omega-one-report-"));
  const sandbox = new LocalSandbox(chatSandboxPolicy(root)),
    describeConfinement = vi.spyOn(sandbox, "describeConfinement");
  const approve = makeChatApproveTool(
    { confirm: async () => false },
    false,
    sandbox,
    true,
    () => [],
    undefined,
    undefined,
    undefined,
    undefined,
    () => true,
  );
  await approve(call("shell", { command: "echo one" }));
  expect(describeConfinement).toHaveBeenCalledTimes(1);

  await approve(call("shell", { command: "echo two" }));
  expect(describeConfinement).toHaveBeenCalledTimes(2);
});
