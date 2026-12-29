import { createHash } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  InMemoryDurableRunStore,
  InMemoryMemoryStore,
  LocalSandbox,
  type ModelProvider,
  type ToolApprovalRequest,
} from "@omega/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chatCommand } from "../chat-command.js";
import { getTelemetryClient, resetTelemetryClientForTests } from "../telemetry/client.js";
import { makeChatApproveTool } from "./approval-gate.js";
import { asBuiltInCall } from "./built-in-request.test-helper.js";
import { directoryTrustAutoApprovalGate, recordDirectoryTrustDecision } from "./directory-trust.js";
import {
  buildScriptTool,
  fixtureSandbox,
  GATE_CHAT,
  PRIMES_SCRIPT,
  scriptApprovalRequest,
} from "./orchestration-script-sbux2.test-helper.js";
import { TEST_ROSTER } from "./orchestration-script.test-helper.js";
import { chatSandboxPolicy } from "./sandbox-policy.js";
import type { ChatCommandIo, ChatConfirmDeclineCause, ChatConfirmRequest } from "./types.js";

let folder: string;
beforeEach(() => {
  folder = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-approval-counts-")));
  vi.stubEnv("HOME", folder);
  vi.stubEnv("OMEGA_HOME", path.join(folder, ".omega-home"));
  resetTelemetryClientForTests();
});
afterEach(() => {
  resetTelemetryClientForTests();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(folder, { recursive: true, force: true, maxRetries: 3 });
});

/** What would be sent, whether usage data is on here or not. Nothing is: the call ends at this stand-in. */
function sent() {
  const capture = vi.spyOn(getTelemetryClient(), "capture").mockReturnValue(undefined);
  capture.mockClear();
  return capture.mock.calls;
}

type Call = Pick<ToolApprovalRequest, "toolName" | "arguments">;
const commandCall = (line: string): Call => {
  const [command, ...args] = line.split(" ");
  return { toolName: "terminal_exec", arguments: { command: command!, args } };
};

/** Runs one call through the gate: what the event says about it, and what is told to the counts of the turn. */
async function decide(
  call: string | Call,
  io: ChatCommandIo = {},
  options: {
    readonly trusted?: boolean;
    readonly session?: readonly string[];
    readonly saved?: string;
  } = {},
) {
  const calls = sent();
  vi.spyOn(getTelemetryClient(), "isEnabled").mockReturnValue(true);
  const seen: { asked: boolean; outcome: string }[] = [];
  const env = { ...process.env };
  const rules = options.saved === undefined ? [] : [{ id: 1, pattern: options.saved } as never];
  const approve = makeChatApproveTool(
    {
      env,
      stdout: { write: () => true },
      ...io,
      onToolApprovalDecision: ({ asked, outcome }) => seen.push({ asked, outcome }),
    },
    io.confirm !== undefined || io.stdin !== undefined,
    new LocalSandbox(chatSandboxPolicy(folder, { confineShell: "off", env })),
    false,
    () => options.session ?? [],
    undefined,
    undefined,
    undefined,
    () => rules,
    () => options.trusted ?? true,
  );
  await approve(
    asBuiltInCall({
      id: "approval",
      callId: "call",
      reason: "test",
      ...(typeof call === "string" ? commandCall(call) : call),
    }),
  );
  const events = calls.filter(([event]) => event === "tui_tool_approval");
  expect(events.map(([, properties]) => properties?.decision)).toEqual(
    seen.map(({ outcome }) => outcome),
  );
  expect(seen).toHaveLength(1);
  return seen[0]!;
}
const answering = (approved: boolean, cause?: ChatConfirmDeclineCause): ChatCommandIo => ({
  confirm: async (request: ChatConfirmRequest) => {
    if (cause !== undefined) request.reportDecline?.(cause);
    return approved;
  },
});
/** A person at a terminal who types this line at the question. */
const typing = (line: string): ChatCommandIo => ({
  stdin: (async function* () {
    yield `${line}\n`;
  })(),
});
const ASKS = "npm install left-pad";
const WRITE: Call = { toolName: "file_write", arguments: { path: "a.txt", content: "new" } };
const DELETE: Call = { toolName: "file_delete", arguments: { path: "a.txt" } };

describe("what the usage data says about a call", () => {
  it("that ran without a question: nobody was asked", async () => {
    const auto = { asked: false, outcome: "auto_approved" };
    expect(await decide("git status", answering(false))).toEqual(auto);
    expect(await decide(ASKS, answering(false), { session: [ASKS] })).toEqual(auto);
    expect(await decide(ASKS, answering(false), { saved: ASKS })).toEqual(auto);
  });

  it("that a person decided: asked once, with their answer", async () => {
    expect(await decide(ASKS, answering(true))).toEqual({ asked: true, outcome: "granted" });
    expect(await decide(ASKS, answering(false))).toEqual({ asked: true, outcome: "denied" });
    expect(await decide(ASKS, answering(false, "denied"))).toEqual({
      asked: true,
      outcome: "denied",
    });
  });

  it.each([
    ["a command", ASKS, "o", "d"],
    ["a write", WRITE, "y", "n"],
    ["a delete", DELETE, "o", "d"],
  ] as const)(
    "%s that a person decided, on a card and in a typed line",
    async (_, call, yes, no) => {
      writeFileSync(path.join(folder, "a.txt"), "old");
      for (const io of [answering(true), typing(yes)])
        expect(await decide(call, io)).toEqual({ asked: true, outcome: "granted" });
      for (const io of [answering(false), answering(false, "denied"), typing(no), typing("no")])
        expect(await decide(call, io)).toEqual({ asked: true, outcome: "denied" });
    },
  );

  it("whose typed line is no answer to the question: asked, and no person's no", async () => {
    for (const line of ["", "maybe", "yes"])
      expect(await decide(ASKS, typing(line)), line).toEqual({
        asked: true,
        outcome: "policy_denied",
      });
  });

  it("that an answer saved earlier decided on the way to the card: nobody was asked", async () => {
    const io: ChatCommandIo = {
      confirm: async (request) => {
        request.reportSavedRule?.();
        return true;
      },
    };
    expect(await decide(ASKS, io)).toEqual({ asked: false, outcome: "auto_approved" });
  });

  it.each(["interrupted", "timed_out"] as const)(
    "whose question was %s: asked, and no person's no",
    async (cause) => {
      expect(await decide(ASKS, answering(false, cause))).toEqual({
        asked: true,
        outcome: "policy_denied",
      });
    },
  );

  it("whose card failed: no person's no", async () => {
    const io = { confirm: async () => Promise.reject(new Error("closed")) };
    expect((await decide(ASKS, io)).outcome).toBe("policy_denied");
  });

  it("that Omega refused itself: nobody was asked", async () => {
    const refused = { asked: false, outcome: "policy_denied" };
    expect(await decide("sudo ls", answering(true))).toEqual(refused); // the sandbox refuses it
    expect(await decide(ASKS)).toEqual(refused); // nobody can be asked
    expect(await decide(ASKS, answering(false, "no_interactive_channel"))).toEqual(refused);
  });

  it.each([
    ["approve", "console", "granted"],
    ["deny", "console", "denied"],
    ["approve", "terminal", "granted"],
    ["deny", "terminal", "denied"],
  ] as const)(
    "that somebody else decided (%s, at another %s) while the card was open: %s",
    async (decision, surface, outcome) => {
      const trust = { workspaceRoot: folder, env: process.env };
      recordDirectoryTrustDecision({ ...trust, decision: "trusted", sessionId: "example" });
      const register = async ({ script }: { readonly script: string }) => {
        const subjectSha256 = createHash("sha256").update(script, "utf8").digest("hex");
        return {
          id: "example",
          ttlMs: 60_000,
          subjectSha256,
          waitForDecision: async () => ({
            approvalId: "example",
            subjectSha256,
            decision,
            surface,
            display: "Ada",
          }),
          decideFromTerminal: async () => ({ disconnected: true }) as const,
          withdraw: async () => undefined,
        };
      };
      const seen: string[] = [];
      const approve = makeChatApproveTool(
        {
          env: { OMEGA_RUNS_SERVER: "http://127.0.0.1:1", OMEGA_RUNS_TOKEN_FILE: "/example" },
          stdout: { write: () => true },
          confirm: (request) =>
            new Promise((resolve) => {
              request.signal?.addEventListener("abort", () => {
                request.reportDecline?.("interrupted");
                resolve(false);
              });
            }),
          onToolApprovalDecision: (event) => seen.push(event.outcome),
        },
        true,
        fixtureSandbox(),
        false,
        () => [],
        undefined,
        undefined,
        () => "default",
        undefined,
        directoryTrustAutoApprovalGate(trust),
        undefined,
        undefined,
        () => TEST_ROSTER,
        undefined,
        {
          remoteApprovals: { register, close: async () => undefined },
          startRun: () => ({}) as never,
          recordRefusal: () => undefined,
        },
      );
      const script = scriptApprovalRequest(buildScriptTool(), "call", { script: PRIMES_SCRIPT });
      await approve(script, GATE_CHAT);
      expect(seen).toEqual([outcome]);
    },
  );

  it("does not change with the wording of a reason", async () => {
    const named = "npm install auto-approved-by-managed";
    expect(await decide(named, answering(true))).toEqual({ asked: true, outcome: "granted" });
    expect(await decide(named, answering(false))).toEqual({ asked: true, outcome: "denied" });
  });
});

it("a turn counts the questions and a person's answers, and not what Omega refused or ran by itself", async () => {
  const files = ["a.txt", "b.txt"].map((name) => path.join(folder, name));
  for (const file of files) writeFileSync(file, "", { mode: 0o600 });
  const commands = ["ls", "chmod 777 a.txt", "sudo ls", "chmod 777 b.txt"];
  const answers = [true, false];
  const events = sent();
  let requests = 0;
  const provider: ModelProvider = {
    id: "local-stub",
    supports: ["text"],
    generate: async () => {
      const command = commands[requests++];
      if (command === undefined) return { content: "done" };
      const [program, ...args] = command.split(" ");
      const call = { command: program!, args };
      return {
        content: "",
        toolCalls: [{ id: `call-${requests}`, name: "terminal_exec", arguments: call }],
      };
    },
  };
  const code = await chatCommand(["--lean", "--no-learning", "--trust-directory", "trusted"], {
    workspace: folder,
    isTty: false,
    provider,
    memory: new InMemoryMemoryStore(),
    sessionStore: new InMemoryDurableRunStore(),
    stdout: { write: () => true },
    confirm: async () => answers.shift() === true,
    stdin: (async function* () {
      yield "look around\n";
    })(),
  });
  expect([code, requests, answers]).toEqual([0, commands.length + 1, []]);
  expect(files.map((file) => statSync(file).mode & 0o777)).toEqual([0o777, 0o600]);
  const turns = events.filter(([event]) => event === "tui_turn_completed");
  expect(turns.map(([, properties]) => properties)).toEqual([
    expect.objectContaining({ approvals_asked: 2, approvals_granted: 1, approvals_denied: 1 }),
  ]);
});
