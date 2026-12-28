/** The card for a line with a program in it names the real place outside, and the question stays. */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { LocalSandbox, type ToolApprovalRequest } from "@omega/core";
import { afterEach, beforeEach, expect, it } from "vitest";
import { makeChatApproveTool } from "./approval-gate.js";
import { asBuiltInCall } from "./built-in-request.test-helper.js";
import { chatSandboxPolicy } from "./sandbox-policy.js";
import { SessionToolApprovals } from "./session-tool-approvals.js";
import type { ChatConfirmRequest } from "./types.js";

let base: string;
let shop: string;
beforeEach(() => {
  base = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-place-")));
  shop = path.join(base, "shop");
  mkdirSync(shop);
  writeFileSync(path.join(base, "notes.txt"), "n");
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

async function placesOn(command: string): Promise<readonly string[] | undefined> {
  let card: ChatConfirmRequest | undefined;
  const approve = makeChatApproveTool(
    {
      stdout: { write: () => true } as unknown as NodeJS.WritableStream,
      sessionToolApprovals: new SessionToolApprovals(),
      confirm: async (asked) => {
        card = asked;
        return false;
      },
    },
    true,
    new LocalSandbox(chatSandboxPolicy(shop, { confineShell: "off" })),
    false,
    () => [],
    undefined,
    true,
    undefined,
    () => [],
    () => true,
  );
  const request = {
    id: "r",
    callId: "x",
    toolName: "shell",
    arguments: { command },
    reason: "asks",
  };
  await approve(asBuiltInCall(request as unknown as ToolApprovalRequest));
  return (
    card?.detail?.split("\n").filter((line) => line.startsWith("outside workspace: ")) ??
    (card && [])
  );
}

it("names no place for a program that only divides, and asks", async () => {
  expect(await placesOn("python3 - <<'PY'\nprint(7 / 10)\nPY")).toEqual([]);
});

it("names the top of the disk behind the text of a program, where the line itself does", async () => {
  expect(await placesOn("node -e 'fetch(\"/api/users\")'; ls /")).toEqual(["outside workspace: /"]);
  expect(await placesOn("node -e 'fetch(\"/api/users\") / 2'")).toEqual([]);
});

it("names the file that the line reads behind such a program", async () => {
  const file = path.join(base, "notes.txt");
  expect(await placesOn(`python3 -c 'print(7 / 10)'; cat ${file}`)).toEqual([
    `outside workspace: ${file}`,
  ]);
});
