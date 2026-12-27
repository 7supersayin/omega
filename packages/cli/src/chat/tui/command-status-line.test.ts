/**
 * What the status line of the full-screen chat says after `/delegate`, `/btw` and `/plan`. The cards come from the
 * commands themselves, so new words in a card that the line cannot read fail here.
 */
import type { AgentSpec, RunOutput } from "@omega/core";
import { describe, expect, it } from "vitest";
import { approvalDeclineReason } from "../approval-decline-copy.js";
import { createPlanSlashCommand } from "../plan-surface.js";
import { createSideQuestionSlashCommand, runSideQuestionTurn } from "../side-question-surface.js";
import { createTeamSlashCommands } from "../team-surface.js";
import { formatTurnSettle } from "./live-activity.js";
import { createLiveActivityTracker } from "./live-activity-tracker.js";
import { formatSlashCommandFailure } from "./slash-failure-copy.js";

type Model = (input: string) => RunOutput;

const agent = {
  id: "omega-chat",
  name: "Omega",
  model: "stub",
  instructions: "",
  tools: [],
} as AgentSpec;
const output = (content: string, more: object = {}): RunOutput =>
  ({ content, toolResults: [], ...more }) as unknown as RunOutput;
const answers: Model = () => output("All good.");
const circles: Model = () =>
  output("The door is locked.", {
    noProgress: {
      message:
        "The run was stopped before it finished: the model made the same file_read call 17 times.",
      repeatedCall: { toolName: "file_read", times: 17 },
    },
  });
const refuses: Model = () => {
  throw new Error('Model provider stub failed: 400 {"error":{"message":"no such option"}}');
};
const failedCall = (error: string, content: object) => ({
  toolResults: [{ id: "1", name: "book_room", ok: false, content, error }],
});
/** A tool that words its own error like a refusal. Nobody denied anything. */
const bookingDeclined = failedCall("Booking declined: the room is taken", {});
const DENIED = approvalDeclineReason("this tool request", "denied", "");
/** The record of a call that the person denied. */
const callDenied = failedCall(DENIED, {
  approval: "rejected",
  refusedBy: "operator",
  promptShown: true,
  reason: DENIED,
});
const PLAN = JSON.stringify({
  goal: "look",
  steps: [1, 2].map((id) => ({
    id,
    title: `part ${id}`,
    intent: "look",
    risk: "low",
    reversible: true,
  })),
});
const circlesAfter =
  (calls: object): Model =>
  (input) => ({ ...circles(input), ...calls });
/** Drafts a plan, and then does `step` for each of its steps. */
const plans =
  (step: Model): Model =>
  (input) =>
    input.includes("Execute ONLY this step") ? step(input) : output(PLAN);

/** What the controller posts for `line`: what the command wrote, or the card of the error it threw. */
async function card(line: string, model: Model, locale = "en"): Promise<string> {
  const written: string[] = [];
  const shared = {
    io: { stdout: { write: (text: string) => (written.push(text), true) } },
    json: false,
    tools: [],
    mcpToolNames: new Set<string>(),
    getHistory: () => [],
    persistTranscript: async () => {},
  };
  const commands = [
    createSideQuestionSlashCommand({
      ...shared,
      getTools: () => [],
      runSideQuestion: (request) =>
        runSideQuestionTurn({
          runtime: { run: async (_spec, input) => model(String(input.input)) },
          agent,
          request,
          sessionId: "session",
          workspaceId: "workspace",
        }),
    }),
    createPlanSlashCommand({
      ...shared,
      runModel: async (input) => model(input),
      confirmStep: async () => "approved",
    }),
    createTeamSlashCommands({
      ...shared,
      workspaceRoot: "/fixture",
      mainAgentId: agent.id,
      getModel: () => "stub",
      getBackgroundTasks: () => [],
      getAgentSpec: () => agent,
      runSubAgent: async (_spec, task) => model(task),
    }).delegate,
  ];
  try {
    await commands
      .find((command) => line.toLowerCase().startsWith(`${command.name} `))!
      .run(line, undefined as never);
  } catch (error) {
    return formatSlashCommandFailure(line, error, locale);
  }
  return written.join("").replace(/^\n+/, "");
}

const T0 = 1_700_000_000_000;
/** One busy period of the status line: it starts with `label`, and `posted` comes just before its end after `ms`. */
function period(tracker: ReturnType<typeof createLiveActivityTracker>) {
  let now = T0;
  return (label: string, posted: string, ms = 3_000, later = label): string | undefined => {
    tracker.status({ busy: true, statusLabel: label }, now);
    tracker.status({ statusLabel: later }, now + 1);
    now += ms;
    tracker.message("system", posted, now);
    const ended = tracker.status({ busy: false, statusLabel: "ready" }, now);
    now += 1_000;
    return ended === undefined ? undefined : formatTurnSettle(ended);
  };
}

const WHY = "the last steps brought nothing new, so Omega stopped";
const REFUSED = 'Model provider stub failed: 400 {"error":{"message":"no such option"}}';

describe("the status line after a command that asks a model", () => {
  it.each<[string, Model, string]>([
    [
      "/delegate coder watch it",
      refuses,
      'Model provider stub failed: 400 {"error":{"message":"no such option"}}',
    ],
    ["/BTW what is it?", refuses, REFUSED],
    [
      "/btw what is it?",
      refuses,
      'Model provider stub failed: 400 {"error":{"message":"no such option"}}',
    ],
    ["/btw what is it? --json", refuses, "no answer"],
    ["/plan look", circles, WHY],
    [
      "/plan look",
      refuses,
      'Model provider stub failed: 400 {"error":{"message":"no such option"}}',
    ],
    ["/plan look", answers, "no runnable plan"],
    ["/plan look --json", circles, "no runnable plan"],
    ["/plan look --json", answers, "no runnable plan"],
    ["/plan look", plans(circles), "a step of the plan failed"],
    ["/plan look --json", plans(circles), "a step of the plan failed"],
    ["/plan book", plans(circlesAfter(bookingDeclined)), "a step of the plan failed"],
    ["/plan book --json", plans(circlesAfter(bookingDeclined)), "a step of the plan failed"],
    ["/plan book", plans(circlesAfter(callDenied)), "a step of the plan is not finished"],
    ["/plan book --json", plans(circlesAfter(callDenied)), "a step of the plan is not finished"],
  ])("says that %s failed, and why", async (line, model, why) => {
    const label = `running ${line.split(" ")[0]}`;
    const say = period(createLiveActivityTracker(T0));
    expect(say(label, await card(line, model))).toBe(`✗ failed after 3s — ${why}`);
    // The label carries the last line of the command's output once there is one.
    expect(say(`${label} · asking`, await card(line, model))).toBe(`✗ failed after 3s — ${why}`);
    // A sign-out meanwhile puts its own label there.
    const signedOut = "signed out — /login to reconnect";
    expect(say(label, await card(line, model), 3_000, signedOut)).toBe(
      `✗ failed after 3s — ${why}`,
    );
  });

  it.each<[string, Model]>([
    ["/delegate coder watch it", answers],
    ["/delegate coder watch it --json", answers],
    ["/btw what is it?", answers],
    // It ends with an answer that says what is missing, as a message does.
    ["/delegate coder watch it", circles],
    ["/delegate coder watch it --json", circles],
    ["/btw what is it?", circles],
    ["/btw what is it? --json", circles],
    ["/btw what is it?", () => output("It prints:\nSide question failed: no key.")],
    ["/btw what is it? --json", () => output('{"ok":false}')],
    ["/btw what is it?", () => output('It prints {"sideAnswer":{"ok":false}}')],
    ["/plan look", plans(answers)],
    ["/plan look --json", plans(() => output('{"status":"failed"}'))],
    // The person denied a call, and the model ended the step by itself.
    ["/plan book", plans(() => output("This step is not finished. You said no.", callDenied))],
    [
      "/plan book --json",
      plans(() => output("This step is not finished. You said no.", callDenied)),
    ],
  ])("says that %s is done when there is a result", async (line, model) => {
    const say = period(createLiveActivityTracker(T0));
    expect(say(`running ${line.split(" ")[0]}`, await card(line, model))).toBe("✓ done in 3s");
  });
});

describe("the status line after any command that threw", () => {
  const failure = (error: unknown, locale = "en") =>
    formatSlashCommandFailure("/compact now", error, locale);

  it.each<[string, string, string]>([
    ["its cause", failure(new Error("no room on the disk.")), "no room on the disk"],
    [
      "it in another language",
      failure(new Error("no room on the disk."), "ja"),
      "no room on the disk",
    ],
    [
      "the headline of a failed model call",
      failure(new Error("Model provider stub failed: 401 invalid api key")),
      "Model provider stub failed: 401 invalid api key",
    ],
    [
      "that it could not finish when the card names no cause",
      failure(new Error("")),
      "the command could not finish",
    ],
  ])("names %s", (_what, posted, why) => {
    const say = period(createLiveActivityTracker(T0));
    expect(say("running /compact", posted)).toBe(`✗ failed after 3s — ${why}`);
  });

  it("does not fail the turn or the other command it ran beside", async () => {
    const aside = await card("/btw what is it?", refuses);
    const say = period(createLiveActivityTracker(T0));
    expect(say("thinking", aside)).toBe("✓ done in 3s");
    expect(say("thinking", failure(new Error("no room")))).toBe("✓ done in 3s");
    expect(say("running /delegate", aside)).toBe("✓ done in 3s");
    expect(say("running /delegate", failure(new Error("no room")))).toBe("✓ done in 3s");
    // The first command was answered, and the one that goes on is refused.
    expect(say("running /delegate", aside, 3_000, "running /btw")).toMatch(
      /^✗ failed after 3s — /u,
    );
    expect(say("thinking", aside, 3_000, "thinking · running /btw")).toBe("✓ done in 3s");
    // Only the card with the code says that a command failed.
    expect(say("running /compact", "/compact folded 3 messages.\nno room")).toBe("✓ done in 3s");
    // The compaction after a turn says itself that it failed, and leaves the line to the turn.
    expect(say("compacting context", `Not compacted.\n${failure(new Error("no room"))}`)).toBe(
      undefined,
    );
  });

  it.each([
    ["/delegate", "/delegate coder watch it"],
    ["/btw", "/btw what else is it?"],
  ])("tells of a %s that ends after a /btw that failed beside it", async (command, line) => {
    const aside = await card("/btw what is it?", refuses);
    const ends = async (model: Model) => {
      const t = createLiveActivityTracker(T0);
      t.status({ busy: true, statusLabel: `running ${command}` }, T0);
      t.status({ busy: true, statusLabel: "running /btw" }, T0 + 1_000);
      t.message("system", aside, T0 + 2_000);
      // The chat hands the line back to the command that still runs.
      t.status({ busy: true, statusLabel: `running ${command}` }, T0 + 2_000);
      t.message("system", await card(line, model), T0 + 6_000);
      return formatTurnSettle(t.status({ busy: false, statusLabel: "ready" }, T0 + 6_000)!);
    };
    expect(await ends(answers)).toBe("✓ done in 6s");
    expect(await ends(refuses)).toBe(`✗ failed after 6s — ${REFUSED}`);
  });

  it("leaves the line to a message that failed when a command goes on beside it", () => {
    const t = createLiveActivityTracker(T0);
    t.status({ busy: true, statusLabel: "thinking" }, T0);
    t.message("system", "Message failed: the provider is down.\n[TUI-TURN-001]", T0 + 1_000);
    t.status({ busy: true, statusLabel: "running /btw" }, T0 + 1_000);
    expect(formatTurnSettle(t.status({ busy: false, statusLabel: "ready" }, T0 + 3_000)!)).toBe(
      "✗ failed after 3s — the provider is down",
    );
  });

  it("does not stay under the next command, however quick that one is", async () => {
    const say = period(createLiveActivityTracker(T0));
    const answered = await card("/btw what is it?", answers);
    expect(say("running /btw", answered, 400)).toBe(undefined);
    expect(say("running /btw", await card("/btw what is it?", refuses), 400)).toBe(
      `✗ failed after 0s — ${REFUSED}`,
    );
    // A compaction has no line of its own.
    expect(say("compacting context", "", 400)).toBe(undefined);
    expect(say("running /btw", answered, 400)).toBe("✓ done in 0s");
    expect(say("running /btw", answered, 400)).toBe(undefined);
    // How a message ended does stay there, as `/status` says nothing about it.
    expect(say("thinking", "Message failed: the provider is down.\n[TUI-TURN-001]")).toBe(
      "✗ failed after 3s — the provider is down",
    );
    expect(say("running /status", "model: stub", 400)).toBe(undefined);
  });

  it("is one line for `!` commands too: each replaces the failure of the other", async () => {
    const t = createLiveActivityTracker(T0);
    const ends = (label: string, posted: string, closing = "ready"): string | undefined => {
      t.status({ busy: true, statusLabel: label }, T0);
      t.message("system", posted, T0 + 400);
      const ended = t.status({ busy: false, statusLabel: closing }, T0 + 400);
      return ended === undefined ? undefined : formatTurnSettle(ended);
    };
    const answered = await card("/btw what is it?", answers);
    expect(ends("shell: make", "", "command failed")).toBe("✗ command failed");
    expect(ends("running /btw", answered)).toBe("✓ done in 0s");
    expect(ends("running /btw", await card("/btw what is it?", refuses))).toBe(
      `✗ failed after 0s — ${REFUSED}`,
    );
    expect(ends("shell: true", "")).toBe("✓ done in 0s");
    expect(ends("running /btw", answered)).toBe(undefined);
  });
});
