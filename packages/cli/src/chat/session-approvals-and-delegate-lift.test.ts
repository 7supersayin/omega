/**
 * Verifies that:
 * 1. Session ("Yes, for this chat") approvals hold cleanly across turns,
 *    beside-chat swarm holds, and trust upgrades, without leaking across trust/fence drops or to lanes.
 * 2. A plain Yes followed by a No forgets the seen-before memory for that command key.
 * 3. A No inside one `/delegate` blocks retries within that `/delegate` while a brand new `/delegate`
 *    lifts the single-turn refusal cleanly (matching a new chat message), while a double-No holds.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ToolApprovalRequest } from "@omega/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./shell-confinement-posture.js", async () => ({
  ...(await vi.importActual<object>("./shell-confinement-posture.js")),
}));
import { makeChatApproveTool } from "./approval-gate.js";
import { asBuiltInCall } from "./built-in-request.test-helper.js";
import { enforceDeclinedWrites, liftDeclinedWritesForNewUserTurn } from "./declined-write-gate.js";
import { askingAsLane } from "./lane-approval-origin.js";
import { createReadRootSandbox } from "./read-root-sandbox.js";
import { SessionToolApprovals } from "./session-tool-approvals.js";
import type { ChatConfirmRequest } from "./types.js";

let base = "";
let root = "";
beforeEach(() => {
  base = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-hold-del-")));
  root = path.join(base, "shop");
  mkdirSync(path.join(root, "src"), { recursive: true });
  writeFileSync(path.join(root, "notes.txt"), "hello\n");
  writeFileSync(path.join(root, "src", "a.js"), "export const a = 1;\n");
  writeFileSync(
    path.join(root, "package.json"),
    JSON.stringify({ name: "shop", scripts: { test: "vitest run", build: "tsc --noEmit" } }),
  );
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: root, stdio: "ignore" });
  vi.stubEnv("OMEGA_HOME", path.join(base, "omega-home"));
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(base, { recursive: true, force: true });
});

function makeGate({
  answers,
  declinedWritePaths = [],
  trusted = () => true,
  confined = () => true,
  onConfirm,
}: {
  readonly answers: SessionToolApprovals;
  readonly declinedWritePaths?: string[];
  readonly trusted?: () => boolean;
  readonly confined?: () => boolean;
  readonly onConfirm: (card: ChatConfirmRequest) => boolean | Promise<boolean>;
}) {
  const sandbox = createReadRootSandbox({
    primaryRoot: root,
    policyOptions: { confineShell: "off" },
  });
  Object.assign(sandbox, {
    describeConfinement: () => ({
      shell: confined()
        ? { writeConfinement: "enforced", mountNamespace: { enforced: true }, profile: "test" }
        : { writeConfinement: "unenforced", mountNamespace: { enforced: false }, profile: "test" },
    }),
  });
  const baseGate = makeChatApproveTool(
    {
      stdout: { write: () => true },
      sessionToolApprovals: answers,
      confirm: async (card: ChatConfirmRequest) => {
        const ok = await onConfirm(card);
        if (!ok) card.reportDecline?.("denied");
        return ok;
      },
    } as never,
    true,
    sandbox,
    false,
    () => [],
    undefined,
    true,
    () => "default",
    () => [],
    trusted,
  );
  return enforceDeclinedWrites({
    approveTool: baseGate,
    declinedWritePaths,
    workspaceRoot: root,
    permissionMode: () => "default",
    editsAllowed: () => answers.editFolders.length > 0,
  });
}

const shellReq = (command: string) =>
  asBuiltInCall({
    id: "r",
    callId: `c-${Math.random().toString(36).slice(2)}`,
    toolName: "shell",
    arguments: { command },
    reason: "test",
  } as unknown as ToolApprovalRequest);

const writeReq = (file: string, content: string) =>
  asBuiltInCall({
    id: "r",
    callId: `w-${Math.random().toString(36).slice(2)}`,
    toolName: "file_write",
    arguments: { path: file, content },
    reason: "test",
  } as unknown as ToolApprovalRequest);

const chatCtx = { agent: { id: "omega-chat", name: "Omega" } } as never;
const coderCtx = { agent: { id: "chat-sub-coder", name: "Coder" } } as never;

describe.skipIf(process.platform === "win32")("session approvals hold cleanly across turns", () => {
  it("keeps a session yes for scripts and edits across nextMessage, beside-chat hold/ownTurn, and trust upgrades, but not on fence drop or lanes", async () => {
    const answers = new SessionToolApprovals();
    let trusted = false;
    let confined = true;
    let cards = 0;
    const approve = makeGate({
      answers,
      trusted: () => trusted,
      confined: () => confined,
      onConfirm: (card) => {
        cards += 1;
        void card.onApprovalScope?.("session");
        return true;
      },
    });

    // Turn 1 (untrusted): asks once for `npm test` and remembers for session
    expect((await approve(shellReq("npm test"), chatCtx)).approved).toBe(true);
    expect(cards).toBe(1);

    // Turn 2 (after nextMessage): still holds without asking
    answers.nextMessage("run tests again");
    expect((await approve(shellReq("npm test"), chatCtx)).approved).toBe(true);
    expect(cards).toBe(1);

    // Turn 3 (beside-chat swarm hold + ownTurn + release): still holds
    const held = answers.hold();
    answers.ownTurn();
    expect((await approve(shellReq("npm test"), chatCtx)).approved).toBe(true);
    expect(cards).toBe(1);
    held.release();

    // A background lane gets its own answers and does not inherit the chat session approval
    const laneDecision = await askingAsLane(
      {
        io: {
          stdout: { write: () => true },
          confirm: async () => {
            cards += 1;
            return true;
          },
        } as never,
        isTty: true,
        confirm: (ask) => ask,
        answers: new SessionToolApprovals(),
        orchestration: { approved: false },
        grants: new WeakSet(),
      },
      () => approve(shellReq("npm test"), coderCtx),
    );
    expect(laneDecision.approved).toBe(true);
    expect(cards).toBe(2);

    // Upgrading to trusted keeps the session approval intact
    trusted = true;
    answers.nextMessage("one more time");
    expect((await approve(shellReq("npm test"), chatCtx)).approved).toBe(true);
    expect(cards).toBe(2);

    // Dropping confinement forces a fresh prompt even when trusted
    confined = false;
    expect((await approve(shellReq("npm test"), chatCtx)).approved).toBe(true);
    expect(cards).toBe(3);
  });

  it("forgets plain-yes seen history after a later No", async () => {
    const answers = new SessionToolApprovals();
    const offered: ChatConfirmRequest[] = [];
    let allowNext = true;
    const approve = makeGate({
      answers,
      onConfirm: (card) => {
        offered.push(card);
        return allowNext;
      },
    });

    // 1. Plain Yes (once) -> marks seen
    expect((await approve(shellReq("python3 -c \x27print(1)\x27"), chatCtx)).approved).toBe(true);
    expect(offered).toHaveLength(1);
    expect(offered[0]!.grants).toEqual([]);

    // 2. Second ask offers session grant because seen=true, user says No -> forgets seen
    allowNext = false;
    expect((await approve(shellReq("python3 -c \x27print(1)\x27"), chatCtx)).approved).toBe(false);
    expect(offered).toHaveLength(2);
    expect(offered[1]!.grants).toEqual(["session"]);

    // 3. New turn: asks again, and seen was cleared by the No so it starts fresh (once-only)
    answers.nextMessage("try python again");
    allowNext = true;
    expect((await approve(shellReq("python3 -c \x27print(1)\x27"), chatCtx)).approved).toBe(true);
    expect(offered).toHaveLength(3);
    expect(offered[2]!.grants).toEqual([]);
  });

  it("lifts a single No from an earlier /delegate on a brand new /delegate while keeping same-delegate refusal and double-No intact", async () => {
    const answers = new SessionToolApprovals();
    const declinedWritePaths: string[] = [];
    let cards = 0;
    let allowNext = false;
    const approve = makeGate({
      answers,
      declinedWritePaths,
      trusted: () => false,
      onConfirm: () => {
        cards += 1;
        return allowNext;
      },
    });

    // First /delegate: user says No to `npm run build` and to writing `src/a.js`
    expect((await approve(shellReq("npm run build"), coderCtx)).approved).toBe(false);
    expect(cards).toBe(1);
    // Retry inside the SAME /delegate is refused without showing a card again
    expect((await approve(shellReq("npm run build"), coderCtx)).approved).toBe(false);
    expect(cards).toBe(1);

    expect((await approve(writeReq("src/a.js", "export const a = 2;\n"), coderCtx)).approved).toBe(
      false,
    );
    expect(cards).toBe(2);
    // Same-turn declined write blocks a shell bypass inside the same /delegate without asking again
    expect((await approve(shellReq("echo x > src/a.js"), coderCtx)).approved).toBe(false);
    expect(cards).toBe(2);

    // Brand new /delegate starts: lifts single-turn declined writes and advances message turn
    liftDeclinedWritesForNewUserTurn(declinedWritePaths);
    answers.nextMessage("run build and update src/a.js");

    // Second No to `npm run build` now sticks across later /delegate turns unless explicitly named
    expect((await approve(shellReq("npm run build"), coderCtx)).approved).toBe(false);
    expect(cards).toBe(3);
    liftDeclinedWritesForNewUserTurn(declinedWritePaths);
    answers.nextMessage("something unrelated");
    allowNext = true;
    expect((await approve(shellReq("npm run build"), coderCtx)).approved).toBe(false);
    expect(cards).toBe(3);

    // Single No on `src/a.js` was lifted cleanly and asks again on the new /delegate (no longer stuck refused)
    expect((await approve(shellReq("echo x > src/a.js"), coderCtx)).approved).toBe(true);
    expect(cards).toBe(4);
  });
});
