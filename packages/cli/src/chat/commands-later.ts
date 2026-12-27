/**
 * Commands that few people send, as the chat lists them. What they do is loaded when one of them is sent: a chat starts without it.
 * commands-later.test.ts holds the lists together with the modules.
 */
import type { ChatSlashCommand } from "../chat-slash-registry.js";
import type {
  ChatCapabilitySlashCommandInput,
  ChatCapabilitySlashCommands,
} from "./capability-surface.js";
import type { ExternalPlatformSlashCommandInput } from "./external-platform-surface.js";
import type { ReadinessSlashCommandInput } from "./readiness-surface.js";
import type { RealtimeSlashCommandInput } from "./realtime-surface.js";
import type { WorkflowGuideSlashCommandInput } from "./workflow-guide-surface.js";

type Listed = Omit<ChatSlashCommand<never>, "run" | "match">;

/** `load` gives the commands of the module; the one with this name runs. */
const later = <Ctx>(
  listed: Listed,
  load: () => Promise<readonly ChatSlashCommand<Ctx>[]>,
): ChatSlashCommand<Ctx> => ({
  ...listed,
  run: async (...given) => {
    const command = (await load()).find(({ name }) => name === listed.name);
    if (command === undefined) throw new Error(`${listed.name} is not in its module`);
    return await command.run(...given);
  },
});

export function externalPlatformCommandsLater<Ctx>(
  input: ExternalPlatformSlashCommandInput,
): readonly ChatSlashCommand<Ctx>[] {
  return EXTERNAL_PLATFORM.map((listed) =>
    later<Ctx>(listed, async () =>
      (await import("./external-platform-surface.js")).createExternalPlatformSlashCommands<Ctx>(
        input,
      ),
    ),
  );
}

export function capabilityCommandsLater<Ctx>(
  input: ChatCapabilitySlashCommandInput,
): ChatCapabilitySlashCommands<Ctx> {
  const load = async (): Promise<readonly ChatSlashCommand<Ctx>[]> => {
    const all = (await import("./capability-surface.js")).createCapabilitySlashCommands<Ctx>(input);
    return [...all.early, ...all.mcp, all.skills, ...all.integrations];
  };
  const listed = (commands: readonly Listed[]) => commands.map((one) => later<Ctx>(one, load));
  return {
    early: listed(CAPABILITY_EARLY),
    mcp: listed(CAPABILITY_MCP),
    skills: later<Ctx>(SKILLS, load),
    integrations: listed(CAPABILITY_INTEGRATIONS),
  };
}

/** `/release` and its family, in the order of the menu. */
export function readinessCommandsLater<Ctx>(
  input: ReadinessSlashCommandInput<Ctx>,
): readonly ChatSlashCommand<Ctx>[] {
  const load = async (): Promise<readonly ChatSlashCommand<Ctx>[]> => {
    const surface = await import("./readiness-surface.js");
    return [
      surface.createM1ReleaseSlashCommand<Ctx>(input),
      surface.createM1ReleaseNotesSlashCommand<Ctx>(input),
      surface.createComponentRoutesSlashCommand<Ctx>(input),
      surface.createM1ProgressSlashCommand<Ctx>(input),
      surface.createTodosSlashCommand<Ctx>(input),
      surface.createM1BlockersSlashCommand<Ctx>(input),
      surface.createReadinessSlashCommand<Ctx>(input),
    ];
  };
  return READINESS.map((listed) => later<Ctx>(listed, load));
}

export const realtimeCommandLater = <Ctx>(
  input: RealtimeSlashCommandInput,
): ChatSlashCommand<Ctx> =>
  later<Ctx>(REALTIME, async () => [
    (await import("./realtime-surface.js")).createRealtimeSlashCommand<Ctx>(input),
  ]);

export const workflowsCommandLater = <Ctx>(
  input: WorkflowGuideSlashCommandInput,
): ChatSlashCommand<Ctx> =>
  later<Ctx>(WORKFLOWS, async () => [
    (await import("./workflow-guide-surface.js")).createWorkflowsSlashCommand<Ctx>(input),
  ]);

export const workflowGuideCommandLater = <Ctx>(
  input: WorkflowGuideSlashCommandInput,
): ChatSlashCommand<Ctx> =>
  later<Ctx>(WORKFLOW_GUIDE, async () => [
    (await import("./workflow-guide-surface.js")).createWorkflowGuideSlashCommand<Ctx>(input),
  ]);

const EXTERNAL_PLATFORM: readonly Listed[] = [
  {
    name: "/platforms",
    aliases: ["/compat", "/parity"],
    summary: "external platform compatibility inventory",
    acceptsArgs: true,
    source: "builtin",
  },
  {
    name: "/deep-research",
    summary: "run a cited local research brief in the background - /deep-research <question>",
    acceptsArgs: true,
    source: "builtin",
    resultChannel: { surface: "the background task list", inspect: "/tasks" },
  },
  {
    name: "/desktop",
    aliases: ["/app"],
    summary: "does not change session state; receipt-only desktop continuation/export guidance",
    acceptsArgs: true,
    source: "builtin",
    hidden: true,
  },
  {
    name: "/teleport",
    aliases: ["/tp"],
    summary:
      "does not change session state; receipt-only hosted web-to-terminal continuation guidance",
    acceptsArgs: true,
    source: "builtin",
    hidden: true,
  },
  {
    name: "/remote-control",
    aliases: ["/rc"],
    summary:
      "does not change session state; receipt-only remote-control setup guidance; no hosted control plane is opened",
    acceptsArgs: true,
    source: "builtin",
    hidden: true,
  },
  {
    name: "/mobile",
    aliases: ["/ios", "/android"],
    summary: "does not change session state; receipt-only mobile continuation/export guidance",
    acceptsArgs: true,
    source: "builtin",
    hidden: true,
  },
  {
    name: "/remote",
    summary:
      "does not change session state; receipt-only remote app-server handoff guidance - /remote <endpoint>",
    acceptsArgs: true,
    source: "builtin",
    hidden: true,
  },
  {
    name: "/unarchive",
    summary:
      "does not change session state; archived-session restore receipt - /unarchive <session>",
    acceptsArgs: true,
    source: "builtin",
    hidden: true,
  },
  {
    name: "/setup-bedrock",
    summary:
      "does not change session state; Bedrock chat setup posture: use the SDK route with static AWS auth",
    acceptsArgs: true,
    source: "builtin",
    hidden: true,
  },
  {
    name: "/setup-vertex",
    summary: "does not change session state; Google Vertex AI setup posture",
    acceptsArgs: true,
    source: "builtin",
    hidden: true,
  },
  {
    name: "/usage-credits",
    aliases: ["/extra-usage"],
    summary: "does not change session state; usage-credit and billing posture",
    acceptsArgs: true,
    source: "builtin",
    hidden: true,
  },
  {
    name: "/reload-plugins",
    summary: "does not change session state; plugin reload posture - /reload-plugins [--force]",
    acceptsArgs: true,
    source: "builtin",
    hidden: true,
  },
  {
    name: "/reload-skills",
    summary: "does not change session state; skill reload posture",
    acceptsArgs: true,
    source: "builtin",
    hidden: true,
  },
  {
    name: "/upgrade",
    summary: "does not change session state; account upgrade posture",
    acceptsArgs: true,
    source: "builtin",
    hidden: true,
  },
  {
    name: "/privacy-settings",
    summary: "does not change session state; privacy settings posture",
    acceptsArgs: true,
    source: "builtin",
    hidden: true,
  },
  {
    name: "/claude-api",
    summary: "does not change session state; provider API reference posture",
    acceptsArgs: true,
    source: "builtin",
    hidden: true,
  },
  {
    name: "/experimental",
    summary:
      "does not change session state; experimental feature posture - /experimental [feature]",
    acceptsArgs: true,
    source: "builtin",
    hidden: true,
  },
  {
    name: "/enable",
    summary: "does not change session state; feature-flag enable posture - /enable <feature>",
    acceptsArgs: true,
    source: "builtin",
    hidden: true,
  },
  {
    name: "/disable",
    summary: "does not change session state; feature-flag disable posture - /disable <feature>",
    acceptsArgs: true,
    source: "builtin",
    hidden: true,
  },
  {
    name: "/profile",
    summary: "does not change session state; configuration profile posture - /profile <name>",
    acceptsArgs: true,
    source: "builtin",
    hidden: true,
  },
  {
    name: "/voice",
    summary: "does not change session state; voice input setup - /voice [hold|tap|off]",
    acceptsArgs: true,
    source: "builtin",
  },
  {
    name: "/keybindings",
    summary: "does not change session state; keyboard shortcut setup posture",
    acceptsArgs: true,
    source: "builtin",
    hidden: true,
  },
  {
    name: "/image",
    summary: "does not change session state; image attachment posture - /image <path>",
    acceptsArgs: true,
    source: "builtin",
    hidden: true,
  },
  {
    name: "/chrome",
    summary: "does not change session state; browser integration posture",
    acceptsArgs: true,
    source: "builtin",
    hidden: true,
  },
  {
    name: "/plugin",
    summary:
      "does not change session state; singular plugin-management posture - /plugin [subcommand]",
    acceptsArgs: true,
    source: "builtin",
    hidden: true,
  },
  {
    name: "/tui",
    summary: "does not change session state; terminal renderer posture - /tui [default|fullscreen]",
    acceptsArgs: true,
    source: "builtin",
    hidden: true,
  },
  {
    name: "/fewer-permission-prompts",
    summary: "does not change session state; permission-prompt tuning posture",
    acceptsArgs: true,
    source: "builtin",
    hidden: true,
  },
  {
    name: "/yolo",
    summary: "does not change session state; dangerous bypass posture",
    acceptsArgs: true,
    source: "builtin",
    hidden: true,
  },
  {
    name: "/color",
    summary: "does not change session state; prompt color posture - /color [color|default]",
    acceptsArgs: true,
    source: "builtin",
    hidden: true,
  },
  {
    name: "/focus",
    summary: "does not change session state; focus-view posture",
    acceptsArgs: true,
    source: "builtin",
    hidden: true,
  },
  {
    name: "/scroll-speed",
    summary: "does not change session state; fullscreen scroll-speed posture",
    acceptsArgs: true,
    source: "builtin",
    hidden: true,
  },
  {
    name: "/heapdump",
    summary: "does not change session state; runtime heap diagnostic posture",
    acceptsArgs: true,
    source: "builtin",
    hidden: true,
  },
  {
    name: "/powerup",
    summary: "does not change session state; first-run powerup onboarding receipt",
    acceptsArgs: true,
    source: "builtin",
    hidden: true,
  },
  {
    name: "/passes",
    summary: "does not change session state; account pass/credit posture",
    acceptsArgs: true,
    source: "builtin",
    hidden: true,
  },
  {
    name: "/stickers",
    summary: "does not change session state; account extras posture",
    acceptsArgs: true,
    source: "builtin",
    hidden: true,
  },
  {
    name: "/team-onboarding",
    summary: "does not change session state; team onboarding guide receipt",
    acceptsArgs: true,
    source: "builtin",
    hidden: true,
  },
];

const CAPABILITY_EARLY: readonly Listed[] = [
  {
    name: "/tools",
    summary: "what I can do — governed tools + risk (built-in + MCP)",
    acceptsArgs: true,
    source: "builtin",
  },
  {
    name: "/capabilities",
    aliases: ["/capability"],
    summary: "one governed inventory for tools, MCP, apps, plugins, and skills",
    acceptsArgs: true,
    source: "builtin",
  },
  {
    name: "/autonomy",
    summary: "autonomous organs + safety rails currently wired into this chat",
    acceptsArgs: true,
    source: "builtin",
  },
];

const CAPABILITY_MCP: readonly Listed[] = [
  {
    name: "/mcp",
    summary: "MCP servers + their bridged tools (manage with: omega mcp)",
    acceptsArgs: true,
    source: "builtin",
  },
  {
    name: "/resources",
    summary: "reviewable MCP resource posture without probing servers",
    acceptsArgs: true,
    source: "builtin",
  },
  {
    name: "/prompts",
    summary: "reviewable MCP prompt-template posture without probing servers",
    acceptsArgs: true,
    source: "builtin",
  },
];

const CAPABILITY_INTEGRATIONS: readonly Listed[] = [
  {
    name: "/apps",
    summary: "show app/integration surfaces visible to this chat",
    acceptsArgs: true,
    source: "builtin",
  },
  {
    name: "/plugins",
    summary: "show plugin/tool extension surfaces",
    acceptsArgs: true,
    source: "builtin",
  },
  {
    name: "/hooks",
    summary: "show active safety/runtime hooks",
    acceptsArgs: true,
    source: "builtin",
  },
  { name: "/ide", summary: "show IDE/editor bridge status", acceptsArgs: true, source: "builtin" },
];

const READINESS: readonly Listed[] = [
  {
    name: "/release",
    aliases: ["/ship", "/m1-release", "/release-status"],
    summary:
      "first releasable chat-layer phase status plus release-proof, feature matrix, deployment readiness, checklist, release-run, persisted evidence, package verdict, package proof, package evidence, and notes receipts - /release [--json] | /release matrix --json | /release deployment --json | /release checklist --json | /release run --json | /release evidence --json | /release package --json | /release package-proof --json | /release package-evidence --json | /release notes --json",
    acceptsArgs: true,
    source: "builtin",
  },
  {
    name: "/release-notes",
    aliases: [],
    summary: "show M-1 release notes from local release/package evidence - /release-notes [--json]",
    acceptsArgs: true,
    source: "builtin",
  },
  {
    name: "/components",
    aliases: ["/routes", "/wiring"],
    summary:
      "component route coverage for setup, memory, tools, realtime, team, safety, and handoff",
    acceptsArgs: true,
    source: "builtin",
  },
  {
    name: "/progress",
    aliases: ["/left", "/remaining", "/todo", "/m1-progress"],
    summary: "show how much M-1 terminal chat work is left - /progress [--json]",
    acceptsArgs: true,
    source: "builtin",
  },
  {
    name: "/todos",
    aliases: [],
    summary:
      "show deterministic local M-1 todos from readiness and task evidence - /todos [--json]",
    acceptsArgs: true,
    source: "builtin",
  },
  {
    name: "/blockers",
    aliases: ["/blocked", "/m1-blockers", "/next"],
    summary: "show blocking M-1 checks and exact remediation commands - /blockers [--json]",
    acceptsArgs: true,
    source: "builtin",
  },
  {
    name: "/readiness",
    aliases: ["/m1", "/daily-driver"],
    summary: "show the M-1 terminal readiness checklist - /readiness [--json]",
    acceptsArgs: true,
    source: "builtin",
  },
];

const SKILLS: Listed = {
  name: "/skills",
  summary: "learning, skills, and capability-growth surfaces",
  acceptsArgs: true,
  source: "builtin",
};

const REALTIME: Listed = {
  name: "/realtime",
  summary:
    "realtime receipt inspection; --server selects an endpoint, live network only with explicit --live or --probe",
  acceptsArgs: true,
  source: "builtin",
};

const WORKFLOWS: Listed = {
  name: "/workflows",
  aliases: [],
  summary: "list saved workflows and their last runs; /workflows help to save or fix one",
  acceptsArgs: true,
  source: "builtin",
};

const WORKFLOW_GUIDE: Listed = {
  name: "/workflow",
  aliases: ["/recipe", "/first-task", "/acceptance"],
  summary: "show reproducible terminal workflow recipes - /workflow [context-diff|m1]",
  acceptsArgs: true,
  source: "builtin",
};
