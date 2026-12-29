/**
 * A chat whose teams write, for tests: a real `OmegaRuntime` with the chat's own file tools, its approval gate, the rules of a
 * profile, its hooks and a scripted model, in a real folder. No network.
 */
import { readdirSync } from "node:fs";
import path from "node:path";
import {
  type AgentSpec,
  type JsonObject,
  LocalSandbox,
  type ModelRequest,
  type SocietyTreeStreamEvent,
  OmegaRuntime,
  ProviderRegistry,
  type ToolExecutionContext,
  ToolRegistry,
} from "@omega/core";
import { functionModel } from "@omega/core/testing";
import type { TeamWatch } from "../society/member-watch.js";
import { chatTools } from "./agent-runtime.js";
import { makeChatApproveTool } from "./approval-gate.js";
import {
  createCooperativeDelegateSocietyTool,
  createDelegateSocietyWiring,
} from "./delegate-society-wiring.js";
import type { BesideTheChat } from "./swarm-beside.js";
import { copyPathMiddleware, levelInTheCopy } from "./in-the-copy.js";
import { createChatLifecycleHooksMiddleware } from "./lifecycle-hooks.js";
import type { ChatPermissionMode } from "./operator-state.js";
import type { PermissionProfile } from "./permission-profiles.js";
import { chatSandboxPolicy } from "./sandbox-policy.js";
import { teamWriting } from "./society-member-copies.js";
import type { TeamWriting } from "./writing-team.js";
import { resolveSwarmWorktreePolicy } from "./swarm-worktree-policy.js";
import type { TeamPlaces } from "./team-folder.js";
import { holdToolCallsToRules, toolRuleRequirement } from "./tool-rules-in-force.js";
import type { ChatConfirmRequest, ChatEditDelta } from "./types.js";

export type Step = { readonly name: string; readonly arguments: JsonObject };
export const write = (file: string, content = `// ${file}\n`): Step => ({
  name: "file_write",
  arguments: { path: file, content },
});
export const writer = (name: string, more: object = {}): object => ({
  id: name,
  goal: `Write src/${name}.js`,
  role: "implement",
  independent: true,
  scope: [`src/${name}.js`],
  successCriterion: `exactly "something the model thought of"`,
  ...more,
});

export interface Chat {
  /** What the agent of a part does: one step for each request, then it says that it is done. */
  readonly steps?: (
    part: string,
    request: ModelRequest,
  ) => readonly Step[] | Promise<readonly Step[]>;
  readonly answers?: (request: ChatConfirmRequest) => boolean;
  /** The level of the chat, which can change while the agents work. */
  readonly level?: ChatPermissionMode | (() => ChatPermissionMode);
  /** The rules of the person's own profile. */
  readonly tools?: PermissionProfile["tools"];
  /** The hooks of the folder run. */
  readonly hasHooks?: boolean;
  /** The model of a part fails with this. */
  readonly fails?: (part: string) => string | Error | undefined;
  readonly canWrite?: boolean;
  readonly places?: TeamPlaces;
  /** `OMEGA_SWARM_WORKTREE`. */
  readonly worktrees?: string;
  /** What the screen hears of the agents. */
  readonly watch?: TeamWatch;
  readonly onEvent?: (event: SocietyTreeStreamEvent) => void;
  /** As in the full-screen chat, where agents can join a team that works. */
  readonly canGrow?: true;
  /** Whether this computer keeps the commands of an agent in its worktree. */
  readonly keepsCommands?: boolean;
}

/** One call of the tool as the chat makes it. */
/** Omega's own home for the hooks, inside the folder of the test. */
const homeIn = (folder: string): NodeJS.ProcessEnv => ({
  PATH: process.env["PATH"] ?? "",
  HOME: path.join(folder, ".omega/home"),
  OMEGA_HOME: path.join(folder, ".omega/home"),
});
const LOOKS = "looks";
/** A part beside one that writes: a team has two parts at least. It only answers. */
export const looks = writer(LOOKS, { role: "review", scope: ["src"] });

export function chatIn(
  folder: string,
  {
    steps = (part) => [write(`src/${part}.js`)],
    answers = () => true,
    level = "default",
    canWrite = true,
    tools: ruled,
    hasHooks = false,
    fails = () => undefined,
    places,
    worktrees,
    watch,
    onEvent,
    canGrow,
    keepsCommands = true,
  }: Chat = {},
) {
  const files = (): string[] => readdirSync(path.join(folder, "src")).sort();
  const results: string[] = [];
  const cards: ChatConfirmRequest[] = [],
    said: string[] = [],
    told: string[] = [],
    changed: unknown[] = [],
    offered = new Set<string>(),
    refusals: string[] = [];
  const undoStack: ChatEditDelta[] = [],
    history = { undoStack, redoStack: [], reply: () => ({ turn: 1 }) };
  let working = 0,
    most = 0,
    before: string[] = [];
  const model = functionModel({
    id: "writers",
    async respond(request) {
      working += 1;
      most = Math.max(most, working);
      await new Promise((done) => setTimeout(done, 20));
      working -= 1;
      for (const tool of request.tools) offered.add(tool.name);
      const text = JSON.stringify(request.messages),
        part = /Subtask contract:\\nid: ([\w-]+)/u.exec(text)?.[1] ?? "";
      const seen = request.messages.filter(({ role }) => role === "tool");
      for (const result of seen)
        if (
          JSON.stringify(result).includes("belongs to another") ||
          JSON.stringify(result).includes("was not assigned to this agent")
        )
          refusals.push(JSON.stringify(result));
      if (seen.length > 0 && part !== LOOKS) results.push(JSON.stringify(seen.at(-1)));
      if (part === LOOKS) return "I have looked.";
      const fault = fails(part);
      if (fault !== undefined) throw fault instanceof Error ? fault : new Error(fault);
      const step = (await steps(part, request))[seen.length];
      return step === undefined
        ? "It is written."
        : {
            content: "",
            toolCalls: [{ id: `${part}-${seen.length}-${request.messages.length}`, ...step }],
          };
    },
  });
  const sandbox = new LocalSandbox(chatSandboxPolicy(folder));
  /** The person has trusted the folder of the test. */
  const trustAllowsAutoApprovals = (): boolean => true;
  const levelNow = (): ChatPermissionMode =>
    levelInTheCopy(typeof level === "function" ? level() : level);
  const profile: PermissionProfile | undefined =
    ruled === undefined
      ? undefined
      : { name: "own", description: "", source: "user", mode: "default", tools: ruled };
  holdToolCallsToRules(process.env, { hasGate: true, profile: () => profile, canAsk: () => true });
  const confirm = async (request: ChatConfirmRequest): Promise<boolean> => {
    cards.push(request);
    before = files();
    return answers(request);
  };
  const tools = chatTools(model);
  const registry = new ToolRegistry();
  for (const tool of tools) registry.register(tool);
  const runtime = new OmegaRuntime({
    providers: new ProviderRegistry().register(model),
    tools: registry,
    middleware: [
      copyPathMiddleware(tools),
      ...(hasHooks
        ? [
            createChatLifecycleHooksMiddleware({
              workspaceRoot: folder,
              trusted: true,
              env: homeIn(folder),
            }),
          ]
        : []),
    ],
    approvalRequired: toolRuleRequirement(
      process.env,
      () => profile,
      () => folder,
    ),
    sandboxFactory: () => new LocalSandbox(chatSandboxPolicy(folder)),
    approveTool: makeChatApproveTool(
      { confirm, getPermissionProfile: () => profile },
      true,
      sandbox,
      false,
      () => [],
      undefined,
      undefined,
      levelNow,
      () => [],
      trustAllowsAutoApprovals,
    ),
  });
  const baseAgent: AgentSpec = {
    id: "omega-chat",
    name: "Omega",
    instructions: "base",
    model: "writers",
    tools: [],
  };
  const wiring = createDelegateSocietyWiring();
  // The tool of this test is not the one that goes beside a chat, so nothing here is ever called.
  if (canGrow === true) wiring.attachBeside({} as BesideTheChat);
  wiring.attachMemberToolResultSink(({ result }) => {
    told.push(result.name);
    changed.push(result.content);
  });
  if (watch !== undefined) wiring.attachTeamWatchSink(watch);
  if (onEvent !== undefined) wiring.attachSocietyStreamSink(onEvent);
  wiring.attachMemberBinding({
    runtime,
    baseAgent,
    tools,
    sessionId: "s",
    workspaceId: "w",
    ...(canWrite
      ? {
          writing: withCommands(
            keepsCommands,
            teamWriting({
              workspaceRoot: folder,
              tools,
              level: levelNow,
              history,
              confirm,
              say: (line) => said.push(line),
              ...(places === undefined ? {} : { places }),
              worktrees: () => resolveSwarmWorktreePolicy({ OMEGA_SWARM_WORKTREE: worktrees }),
            }),
          ),
        }
      : {}),
  });
  const tool = createCooperativeDelegateSocietyTool({ provider: model, wiring });
  const call = async (children: readonly object[], signal?: AbortSignal): Promise<JsonObject> =>
    (await tool.execute(
      { task: "Build the game", children } as unknown as JsonObject,
      (signal === undefined ? {} : { signal }) as ToolExecutionContext,
    )) as JsonObject;
  /** The same tool with these arguments alone. */
  const callWith = async (args: JsonObject): Promise<JsonObject> =>
    (await tool.execute(args, {} as ToolExecutionContext)) as JsonObject;
  return {
    call,
    /** Lets more agents join the team that works now. */
    join: wiring.controls.join,
    /** The swarms that work now, as `/swarm add` and `add_swarm_agents` find them. */
    live: wiring.live!,
    callWith,
    tool,
    cards,
    said,
    told,
    changed,
    offered,
    refusals,
    /** What the agents read back, one for each request. */
    results,
    undoStack,
    most: () => most,
    before: () => before,
  };
}

/** What the chat gives a team, on a computer that keeps commands where they belong, or does not. */
const withCommands = (areKept: boolean, writing: TeamWriting): TeamWriting => ({
  ...writing,
  copyTools: { ...writing.copyTools, keepsCommandsOutOf: () => areKept },
});
