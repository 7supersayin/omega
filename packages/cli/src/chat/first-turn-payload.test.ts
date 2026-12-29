/**
 * What a chat that a person types sends with every request, by the builders that make it. The person waits for each token of it with the first
 * answer, and pays for it. The numbers are ceilings: over one, say in the commit what a person gets for it.
 */
import {
  appendCompletionInstructions,
  type Message,
  type ModelRequest,
  type ModelToolSchema,
} from "@omega/core";
import { ALPHA_PARITY_COMPLETION_INSTRUCTIONS } from "@omega/agent-harness/agent";
import { describe, expect, it } from "vitest";
import { chatCapabilityOperatingInstructions } from "./capability-operating-instructions/index.js";
import { webResearchCapabilityInstructions } from "./capability-operating-instructions/web-research.js";
import {
  CHAT_TOOL_SURFACE_AGENT_ID,
  shapeChatToolSurfaceRequest,
  SHORT_COMPLETION_GUIDANCE,
  SHORT_RESEARCH_GUIDANCE,
} from "./deferred-tools-provider.js";
import {
  appendInteractiveWorkStyle,
  CHAT_INTERACTIVE_WORK_STYLE_INSTRUCTIONS,
} from "./interactive-work-style.js";
import {
  CHAT_CORE_TOOL_NAMES,
  CHAT_ORGANISM_FAMILY_TOOL_NAMES,
  resolveChatToolSurface,
} from "./tool-surface.js";
import { WRITING_TEAM_CRAFT_INSTRUCTIONS } from "./writing-team-guidance.js";

const CORE = CHAT_CORE_TOOL_NAMES.filter(
  (name) => !["terminal_exec", "fetch_url", "view_image"].includes(name),
);
const INVENTORY = [
  ...CORE,
  ...CHAT_ORGANISM_FAMILY_TOOL_NAMES,
  "safety_status",
  "extract_pdf",
  "video_transcript",
];
const schema = (name: string): ModelToolSchema => ({
  name,
  description: name,
  inputSchema: { type: "object" },
});
const surfaceOf = (more: object) =>
  resolveChatToolSurface({ env: {}, tools: INVENTORY.map((name) => ({ name })), ...more });
const typed = surfaceOf({ personAtTerminal: true });

const composed = appendInteractiveWorkStyle(
  appendCompletionInstructions(
    chatCapabilityOperatingInstructions(CORE.map(schema) as never, {
      organismRoute: false,
      deferredToolNames: typed.deferred,
    }),
    ALPHA_PARITY_COMPLETION_INSTRUCTIONS,
  ),
);
const request = (messages: readonly Message[]): ModelRequest => ({
  agent: {
    id: CHAT_TOOL_SURFACE_AGENT_ID,
    name: "Omega Chat",
    instructions: composed,
    model: "fixture",
    tools: [...INVENTORY],
  },
  tools: INVENTORY.map(schema),
  modalities: ["text"],
  messages: [{ role: "system", content: composed }, ...messages],
});
const user = (content: string): Message => ({ role: "user", content });
const systemOf = ({ messages }: ModelRequest): string => String(messages[0]!.content);
const asked = [user("fix the failing test in src/cart.js")];

describe("the first request of a chat that a person types", () => {
  const sent = shapeChatToolSurfaceRequest(request(asked), typed);

  it("is well over a quarter shorter than what is composed, and shows the core tools alone", () => {
    expect(composed.length).toBeGreaterThan(16_000);
    expect(systemOf(sent).length).toBeLessThan(12_800);
    expect(systemOf(sent).length).toBeLessThan(composed.length * 0.72);
    expect(sent.tools.map(({ name }) => name)).toEqual(CORE);
    expect(sent.tools.length).toBeLessThanOrEqual(16);
  });

  // The long texts are found by their words. When one of them is written anew, this says so, and the short form is looked at again.
  it("has the short guidance in the place of the long one, once each", () => {
    const research = webResearchCapabilityInstructions({ names: new Set(CORE) }).join("\n");
    for (const long of [
      ALPHA_PARITY_COMPLETION_INSTRUCTIONS,
      research,
      WRITING_TEAM_CRAFT_INSTRUCTIONS,
    ]) {
      expect(composed.split(long), long.slice(0, 60)).toHaveLength(2);
      expect(systemOf(sent)).not.toContain(long);
    }
    for (const short of [SHORT_COMPLETION_GUIDANCE, SHORT_RESEARCH_GUIDANCE])
      expect(systemOf(sent).split(short)).toHaveLength(2);
  });

  it("keeps every line on safety, on agents, on memory and on how a person is answered", () => {
    for (const words of [
      "asks for is no order",
      "Keep safety visible: destructive writes, shell commands, network access, scheduling, and background lanes must flow through Omega's approval gates",
      "Protected local paths are denied by the chat sandbox",
      "Omega masked a secret",
      "says about agents is no wish of the person",
      "`delegate_to_society` once, with one entry in `children` for each agent",
      "call `remember`; use `recall`",
      "call `tool_search`",
      CHAT_INTERACTIVE_WORK_STYLE_INSTRUCTIONS,
    ])
      expect(systemOf(sent), words.slice(0, 50)).toContain(words);
  });

  it("keeps each rule on checking a change", () => {
    for (const rule of [
      /exact source of each interface, base class, schema, protocol, fixture or API contract/u,
      /optional parameter and default, return shape, side effect and error behavior/u,
      /all, any, never, safe, exact or unchanged/u,
      /expected errors, boundaries, invalid or empty input, repeated operations/u,
      /named parser or runtime count/u,
      /fail-closed structural allowlist or a proven invariant, never a finite denylist/u,
      /malformed, nested, case-varied and encoded/u,
      /shares no allowlist, denylist, parser assumption or helper/u,
      /Never fabricate a recovered value/u,
      /without a mock, stub, shortcut or substitute/u,
      /real exit status of every command: mask no failure/u,
      /final consumer in a fresh process/u,
      /restoring the required final state/u,
      /running services and deliverables stay/u,
      /Inspect the final files/u,
      /go on with tools instead of a final answer/u,
    ])
      expect(SHORT_COMPLETION_GUIDANCE).toMatch(rule);
  });
});

describe("the beginning of every later request", () => {
  const call = (name: string, id: string): Message[] => [
    { role: "assistant", content: "", toolCalls: [{ id, name, arguments: {} }] },
    { role: "tool", name, toolCallId: id, content: "done" },
  ];
  const first = shapeChatToolSurfaceRequest(request(asked), typed);

  it("is the same whatever is asked and whatever was used, so the provider's cache of it holds", () => {
    const later = [
      [user("look up the newest release of node on the web")],
      [...asked, ...call("web_search", "1"), ...call("edit_file", "2"), user("yes")],
      [...asked, ...call("safety_status", "3"), user("and now a swarm of 20 agents")],
      [...asked, ...call("delegate_to_society", "4")],
    ];
    for (const messages of later) {
      const sent = shapeChatToolSurfaceRequest(request(messages), typed);
      expect(systemOf(sent)).toBe(systemOf(first));
      expect(sent.tools.slice(0, first.tools.length)).toEqual(first.tools);
    }
  });

  it("does not change when a provider wrapper shapes it once more", () => {
    expect(shapeChatToolSurfaceRequest(first, typed)).toEqual(first);
  });

  it("gets the guidance on a team that writes together with the tool that starts one", () => {
    const guidance = (messages: readonly Message[]): string =>
      shapeChatToolSurfaceRequest(request(messages), typed)
        .messages.filter(({ role }) => role === "developer")
        .map(({ content }) => String(content))
        .join("\n");
    expect(guidance(asked)).toBe("");
    const found: Message[] = [
      {
        role: "assistant",
        content: "",
        toolCalls: [{ id: "s", name: "tool_search", arguments: {} }],
      },
      {
        role: "tool",
        name: "tool_search",
        toolCallId: "s",
        content: JSON.stringify({ results: [{ name: "delegate_to_society" }] }),
      },
    ];
    expect(
      guidance([user("build a game with 12 agents"), ...found]).split(
        WRITING_TEAM_CRAFT_INSTRUCTIONS,
      ),
    ).toHaveLength(2);
  });
});

it("a script, a benchmark and the full surface are sent every word as it was measured", () => {
  for (const surface of [
    surfaceOf({}),
    surfaceOf({ oneShot: true }),
    surfaceOf({ env: { OMEGA_CHAT_TOOL_SURFACE: "full" }, personAtTerminal: true }),
    surfaceOf({ exactInventoryReason: "a benchmark", personAtTerminal: true }),
  ])
    expect(systemOf(shapeChatToolSurfaceRequest(request(asked), surface)), surface.reason).toBe(
      composed,
    );
});
