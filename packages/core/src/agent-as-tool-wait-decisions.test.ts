// What a person did with a call of a waiting helper is there after every later wait: a call they changed, and one they
// answered in the tool's place. The measure is the same helper with every decision there from the start: its model reads
// the same, and each step runs once.
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createAgentTool, FileOmegaDurableTaskJournalStore, patternCheck } from "./index.js";
import type { DefineAgentOptions, RunAgentOptions } from "./framework.js";
import { withoutArtifacts } from "./paused-turn-calls.js";
import { NoopSandbox } from "./sandbox.js";
import { functionModel } from "./testing/scripted-model.js";
import { resetToolJournalDefaultsForTests } from "./tool-journal-default.js";
import { ToolSuspension } from "./tool-suspension.js";
import type {
  JsonObject,
  JsonValue,
  Message,
  ToolAnnotations,
  ToolApprovalDecision,
  ToolCall,
  ToolDefinition,
  ToolExecutionContext,
} from "./types.js";

const KINDS = ["own journal", "no journal"] as const;
type JournalKind = (typeof KINDS)[number];

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "omega-wait-decisions-"));
});
afterEach(() => {
  resetToolJournalDefaultsForTests();
  rmSync(dir, { recursive: true, force: true });
});

const always: ToolAnnotations = { approval: { mode: "always" } };
const call = (id: string, name: string, args: JsonObject = {}): ToolCall => ({
  id,
  name,
  arguments: args,
});

interface Shop {
  readonly name: string;
  readonly journal: JournalKind;
  readonly calls: readonly ToolCall[];
  readonly agent?: Partial<DefineAgentOptions>;
  readonly options?: Partial<Omit<RunAgentOptions, "run">>;
  /** Whom the tool cannot reach. */
  readonly fails?: readonly string[];
  /** The user whose run asks the helper. */
  readonly user?: string;
}

/** A helper with a file for its effects and one for what its model read. It is built anew each time, as after a restart. */
function shop({ name, journal, calls, agent = {}, options = {}, fails, user }: Shop) {
  const file = (what: string) => path.join(dir, `${name}-${what}`);
  const lines = (what: string): string[] =>
    existsSync(file(what)) ? readFileSync(file(what), "utf8").trim().split("\n") : [];
  const decisions = new Map<string, ToolApprovalDecision>();
  const helper = (): ToolDefinition => {
    const model = functionModel({
      id: "clerk-model",
      supports: ["text"],
      respond: ({ messages }) => {
        if (!messages.some(({ role }) => role === "tool")) return { toolCalls: [...calls] };
        appendFileSync(file("read"), `${JSON.stringify(messages)}\n`);
        return "Done.";
      },
    });
    const tools = [...new Set(calls.map((each) => each.name))].map(
      (tool): ToolDefinition => ({
        name: tool,
        description: tool,
        inputSchema: { type: "object" },
        annotations: always,
        execute: (args: JsonObject) => {
          appendFileSync(file("effects"), `${tool} ${String(args.to)}\n`);
          if (fails?.includes(String(args.to)) === true) throw new Error("No such address.");
          return { sent: String(args.to) };
        },
      }),
    );
    return createAgentTool({
      name: "ask_clerk",
      description: "Ask the clerk.",
      agent: {
        id: "clerk",
        name: "Clerk",
        model: model.id,
        instructions: "Work.",
        memory: false,
        tools,
        ...agent,
      },
      options: {
        providers: [model],
        autoTracing: false,
        approveTool: ({ callId }) => {
          const decision = decisions.get(callId);
          if (decision === undefined) throw new Error("Approval pending");
          return decision;
        },
        ...(journal === "own journal"
          ? {
              journal: {
                store: new FileOmegaDurableTaskJournalStore(file("journal.json")),
                runId: "clerk-run",
              },
            }
          : {}),
        ...options,
      },
      inputSchema: { type: "object", properties: {} },
      mapInput: () => "Write to them.",
      selectOutput: ({ content }) => String(content),
      annotations: { approval: { mode: "never" } },
    }) as ToolDefinition;
  };
  /** One call of the helper, as a journaled parent run makes it. */
  const drive = async (suspended?: JsonObject): Promise<JsonObject | undefined> => {
    const context: ToolExecutionContext = {
      runId: "parent-run",
      traceId: "parent-trace",
      sessionId: "parent-session",
      ...(user === undefined ? {} : { userId: user }),
      agent: { id: "parent", name: "Parent", model: "none", instructions: "Delegate." },
      sandbox: new NoopSandbox(),
      remember: async () => {
        throw new Error("not used");
      },
      learn: async () => undefined,
      ...(suspended === undefined ? {} : { suspended }),
    };
    try {
      await helper().execute(
        {},
        Object.assign(context, { [Symbol.for("omega.tool.suspension-journaled")]: true }),
      );
      return undefined;
    } catch (error) {
      if (!(error instanceof ToolSuspension)) throw error;
      return JSON.parse(JSON.stringify(error.state)) as JsonObject;
    }
  };
  return {
    decisions,
    drive,
    effects: () => lines("effects"),
    /** What the model read last. */
    read: () => JSON.parse(lines("read").at(-1) ?? "[]") as Message[],
  };
}

/** What a model reads, without what differs from run to run. */
const words = (messages: readonly Message[]): JsonValue =>
  messages.map(({ role, content, name, toolCallId }) => ({
    role,
    content: content as JsonValue,
    ...(name === undefined ? {} : { name }),
    ...(toolCallId === undefined ? {} : { toolCallId }),
  }));

const yes: ToolApprovalDecision = { approved: true };
const three = [
  call("a", "mail", { to: "ada" }),
  call("b", "mail", { to: "bob" }),
  call("c", "mail", { to: "cid" }),
];

describe.each(KINDS)(
  "what a person did with a call before the helper waited again, with %s",
  (journal) => {
    const redacts: Partial<Shop> = {
      agent: { guardrails: [{ id: "names", description: "names", severity: "block" }] },
      options: {
        guardrailChecks: [
          {
            id: "names",
            stages: ["tool_result"],
            check: patternCheck(/dan/u, { action: "redact", replacement: "[gone]" }),
          },
        ],
      },
    };

    it.each<[string, ToolApprovalDecision, readonly string[], RegExp, Partial<Shop>?]>([
      [
        "a changed call",
        { approved: true, arguments: { to: "dan" }, reason: "Ada is away" },
        ["mail dan", "mail bob", "mail cid"],
        /The person changed the call before allowing it\. What ran: mail \{"to":"dan"\}/u,
      ],
      [
        "a changed call of somebody else",
        { approved: true, arguments: { to: "dan" }, reviewerId: "eve" },
        ["mail dan", "mail bob", "mail cid"],
        /A reviewer changed the call before allowing it/u,
        { user: "ann" },
      ],
      [
        "a changed call whose result a guardrail redacted",
        { approved: true, arguments: { to: "dan" } },
        ["mail dan", "mail bob", "mail cid"],
        /changed the call before allowing it/u,
        redacts,
      ],
      [
        "an answer in words",
        { approved: false, response: "Ada knows already." },
        ["mail bob", "mail cid"],
        /^Ada knows already\.$/u,
      ],
      [
        "an answer in words of somebody else",
        { approved: false, response: "Ada knows already.", reviewerId: "eve" },
        ["mail bob", "mail cid"],
        /^Ada knows already\.$/u,
        { user: "ann" },
      ],
    ])("%s: the model reads it as without a wait", async (_what, first, ran, note, more = {}) => {
      const shared = { journal, calls: three, ...more };
      const decided: readonly [string, ToolApprovalDecision][] = [
        ["a", first],
        ["b", yes],
        ["c", yes],
      ];
      const atOnce = shop({ name: "at-once", ...shared });
      for (const [id, decision] of decided) atOnce.decisions.set(id, decision);
      expect(await atOnce.drive()).toBeUndefined();

      const waits = shop({ name: "waits", ...shared });
      let state = await waits.drive();
      for (const [id, decision] of decided) {
        expect(state).toBeDefined();
        waits.decisions.set(id, decision);
        state = await waits.drive(state);
      }
      expect(state).toBeUndefined();

      expect(atOnce.effects()).toEqual(ran);
      expect(waits.effects()).toEqual(ran);
      const said = waits
        .read()
        .filter(({ role }) => role === "user")
        .slice(1);
      expect(said).toHaveLength(1);
      expect(said[0]!.content).toMatch(note);
      expect(words(waits.read())).toEqual(words(atOnce.read()));
      expect(said[0]!.metadata?.omegaApproval).toEqual(
        atOnce.read().filter(({ role }) => role === "user")[1]!.metadata?.omegaApproval,
      );
    });

    it.each([
      [
        "no hint on a call made twice, when the person changed one of the two",
        "ada",
        "ada",
        "dan",
        false,
      ],
      [
        "the hint on a call made twice, when the person made two calls the same",
        "ada",
        "bob",
        "bob",
        true,
      ],
    ])("the runtime gives %s", async (_what, to, second, changed, isHinted) => {
      const calls = [
        call("a", "mail", { to }),
        call("b", "mail", { to: second }),
        call("c", "look"),
      ];
      const first: ToolApprovalDecision = { approved: true, arguments: { to: changed } };
      const read: JsonValue[] = [];
      for (const name of ["at-once", "waits"]) {
        const helper = shop({ name, journal, calls, fails: ["ada", "bob", "dan"] });
        if (name === "at-once") helper.decisions.set("a", first).set("b", yes).set("c", yes);
        let state = await helper.drive();
        for (const [id, decision] of [
          ["a", first],
          ["b", yes],
          ["c", yes],
        ] as const) {
          if (state === undefined) break;
          helper.decisions.set(id, decision);
          state = await helper.drive(state);
        }
        expect(state).toBeUndefined();
        read.push(words(helper.read()));
      }
      expect(read[1]).toEqual(read[0]);
      expect(JSON.stringify(read[1]).includes("exact same arguments")).toBe(isHinted);
    });

    it("a changed text stands in the saved wait once, also a whole file", async () => {
      const text = "line ".repeat(20_000);
      const waits = shop({ name: "waits", journal, calls: three });
      const state = await waits.drive();
      waits.decisions.set("a", { approved: true, arguments: { to: "dan", text } });
      expect(JSON.stringify(await waits.drive(state)).split(text)).toHaveLength(2);
    });

    it("an answer that is no text stands in the tool's place, and nobody's words follow it", async () => {
      const waits = shop({ name: "waits", journal, calls: three });
      let state = await waits.drive();
      waits.decisions.set("a", { approved: false, result: { sent: "by hand" } });
      state = await waits.drive(state);
      waits.decisions.set("b", yes).set("c", yes);
      expect(await waits.drive(state)).toBeUndefined();
      expect(waits.effects()).toEqual(["mail bob", "mail cid"]);
      expect(waits.read().filter(({ role }) => role === "user")).toHaveLength(1);
      expect(JSON.stringify(waits.read())).toContain("by hand");
    });

    it("a tool cannot say it itself: its own mark brings no words into the person's place", async () => {
      const own = shop({ name: "own", journal, calls: three });
      let state = await own.drive();
      own.decisions.set("a", yes);
      state = await own.drive(state);
      // As a tool of the helper's would like it: a result with the marks of an answered and a changed call.
      const saved = state as unknown as {
        readonly calls: { finished: { toolResult: { metadata?: JsonObject } } }[];
      };
      saved.calls[0]!.finished.toolResult.metadata = {
        ...saved.calls[0]!.finished.toolResult.metadata,
        reviewerResponded: true,
        approval: { responded: true, changedArgumentKeys: ["to"] },
      };
      own.decisions.set("b", yes).set("c", yes);
      expect(await own.drive(state)).toBeUndefined();
      expect(own.read().filter(({ role }) => role === "user")).toHaveLength(1);
    });
  },
);

it("is kept when a large wait leaves the artifacts of the call out", () => {
  const finished = {
    message: { role: "tool", name: "mail", toolCallId: "a", content: "{}" },
    toolResult: {
      id: "a",
      name: "mail",
      ok: true,
      content: {},
      artifacts: [{ id: "x", kind: "text", content: "long" }],
    },
    ran: { to: "dan" },
    answered: true,
  };
  const { finished: kept } = withoutArtifacts({ index: 0, finished }) as {
    readonly finished: JsonObject;
  };
  expect(kept).toMatchObject({ ran: { to: "dan" }, answered: true, restLacks: true });
  expect(JSON.stringify(kept)).not.toContain("long");
});
