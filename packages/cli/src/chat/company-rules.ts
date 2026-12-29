/**
 * What a company's settings say about a call, in the programs that run tools without the chat's gate: `omega web`,
 * `omega code-worker` and `omega run`. The rules are read by the chat's own readers, so one means the same everywhere.
 */
import {
  withBuiltInToolIdentity,
  type LocalSandbox,
  type RuntimeContext,
  type RuntimeMiddleware,
  type ToolApprovalDecision,
  type ToolApprovalRequest,
  type ToolCall,
  type ToolDefinition,
} from "@omega/core";
import { ownField, ownJsonCopy } from "../own-fields.js";
import { printableText } from "./directory-trust-inventory.js";
import { parseLifecycleHooksConfig } from "./lifecycle-hooks.js";
import { loadManagedSettings, type ManagedToolPolicy } from "./managed-settings.js";
import { type CallRule, commandsOfCall, ruleForCall } from "./tool-rule-commands.js";
import { isToldElsewhere } from "./tool-rules-in-force.js";
import { stringField } from "./utils.js";

export type CompanysCall = Pick<ToolApprovalRequest, "toolName" | "arguments" | "annotations">;
export interface CompanysWord {
  readonly decision: "deny" | "ask";
  readonly reason: string;
  readonly rule?: CallRule;
}

/** The names by which a company knows the tools of `omega code-worker`. `terminal.exec` gives its line to a shell on every system, as `shell` does and `terminal_exec` does not on Windows. */
const KNOWN_AS: Readonly<Record<string, string>> = {
  "terminal.exec": "shell",
  "terminal.read_file": "file_read",
  "terminal.write_file": "file_write",
  "terminal.list_files": "file_list",
  "terminal.view_image": "view_image",
};
/** What those tools read of a call. `terminal.exec` has its line under `cmd`; whatever else stands in a call changes nothing there, so it changes nothing here. */
const THEY_READ = { cmd: "command", cwd: "cwd", stdin: "stdin", path: "path" } as const;

/** The call under its own name and, for such a tool, as the chat's tool of the same kind. */
function namesOf(call: CompanysCall): readonly CompanysCall[] {
  const known = ownField(KNOWN_AS, call.toolName);
  if (known === undefined) return [call];
  const args = Object.fromEntries(
    Object.entries(THEY_READ).flatMap(([name, asChat]) => {
      const value = stringField(call.arguments, name);
      return value === undefined ? [] : [[asChat, value]];
    }),
  );
  return [
    { ...call, arguments: args },
    { toolName: known, arguments: args, annotations: withBuiltInToolIdentity(known, {}) },
  ];
}

function wordOf(
  rules: ManagedToolPolicy,
  { toolName, arguments: args }: CompanysCall,
  root: string,
  commands: Parameters<typeof ruleForCall>[2],
): CallRule | undefined {
  return ruleForCall({ toolName, arguments: args, root }, { company: rules }, commands);
}

const strictest = (words: readonly (CallRule | undefined)[]): CompanysWord | undefined => {
  const rule = words.find((word) => word?.decision === "deny") ?? words.find(Boolean);
  return rule === undefined ? undefined : { decision: rule.decision, reason: rule.reason, rule };
};

interface Place {
  readonly root: string;
  readonly env?: NodeJS.ProcessEnv;
  /** What the commands run in: it knows which variables they get. */
  readonly sandbox?: Partial<Pick<LocalSandbox, "environmentOf">>;
}

/** What the company says about a call that is about to run; undefined when it says nothing. Settings that cannot be read forbid every call, as in the chat. */
async function readWord(call: CompanysCall, place: Place): Promise<CompanysWord | undefined> {
  const { failClosed, errors, settings } = loadManagedSettings(place.env ?? process.env);
  if (failClosed === true)
    return {
      decision: "deny",
      reason: `managed settings failed closed (${errors.join("; ") || "unreadable or malformed admin file"}).`,
    };
  const rules = settings.tools;
  if (rules === undefined) return undefined;
  return strictest(
    await Promise.all(
      namesOf(call).map(async (one) =>
        wordOf(
          rules,
          one,
          place.root,
          await commandsOfCall(one, [rules], place.sandbox ?? {}, place.root),
        ),
      ),
    ),
  );
}

/** The words for a call that Omega could not read: no rule names it, and the reason says all of it. */
const notRead = new WeakSet<CompanysWord>();
const denied = (word: CompanysWord): string =>
  notRead.has(word)
    ? word.reason
    : `Blocked by managed settings: ${word.reason} It is a rule of the company: do not try to do the same in another way.`;
const wantsQuestion = ({ reason }: CompanysWord): string =>
  `Managed settings require approval: ${reason}`;

interface CompanysRules extends Place {
  readonly surface: string;
  readonly toolOf?: (name: string) => Pick<ToolDefinition, "annotations"> | undefined;
  /** What a rule under `ask` does: the program puts the question, the page cannot and refuses, or nobody sits there and the call goes on. */
  readonly ask: "is put" | "is a no" | "goes on";
  /** Hears of each call that such a rule wants a question for, unless it goes on. */
  readonly onAsk?: (call: CompanysCall, why: string, id: string) => void;
}

/** Before each call, and before any approval: `deny` is no. */
export function companysRules(options: CompanysRules): RuntimeMiddleware {
  const said = new Set<string>();
  const refused = (call: ToolCall, error: string) => ({
    result: { id: call.id, name: call.name, ok: false, content: { ok: false, error }, error },
  });
  return {
    name: "company-rules",
    editsArguments: false,
    async beforeTool(call) {
      const tool = options.toolOf?.(call.name);
      const annotations = tool === undefined ? undefined : ownField(tool, "annotations");
      const one = {
        toolName: call.name,
        arguments: call.arguments,
        ...(annotations === undefined ? {} : { annotations }),
      };
      const word = await companysWord(one, options);
      if (word === undefined) return undefined;
      if (word.decision === "deny") return refused(call, denied(word));
      if (word.rule !== undefined) isToldElsewhere(word.rule);
      if (options.ask !== "goes on") {
        options.onAsk?.(one, wantsQuestion(word), keyOf(call));
        return options.ask === "is put"
          ? undefined
          : refused(
              call,
              `${wantsQuestion(word)} This page cannot ask, so it did not run. Do not try to do the same in another way.`,
            );
      }
      if (!said.has(word.reason))
        process.stderr.write(
          `${printableText(`${options.surface}: ${word.reason} Nobody can be asked here, so the rule does not stop it.`)}\n`,
        );
      said.add(word.reason);
      return undefined;
    },
  };
}

/** A model may give two calls one id. */
const keyOf = ({ id, name, arguments: args }: ToolCall): string =>
  JSON.stringify(ownJsonCopy([id, name, args]));

/** One line for the start of a program that does not run a check that the company has before each step or message; "" without one. */
export function companysChecksLine(surface: string, env: NodeJS.ProcessEnv = process.env): string {
  const { disableHooks, hooks } = loadManagedSettings(env).settings;
  if (disableHooks === true || hooks === undefined) return "";
  const events = parseLifecycleHooksConfig(hooks, true).hooksByEvent;
  const checks = (["PreToolUse", "UserPromptSubmit"] as const).flatMap(
    (event) => events?.get(event)?.filter(({ enabled }) => enabled) ?? [],
  );
  return checks.length === 0
    ? ""
    : `${surface}: your company's check before each step or message does not run here.\n`;
}

type Approve = (
  request: ToolApprovalRequest,
  context: RuntimeContext,
) => Promise<ToolApprovalDecision>;

/** For `omega run`: the rules, and with `--review` the question to the person who approves. */
export function companysRulesOfRun(
  tools: { readonly get: (name: string) => ToolDefinition | undefined },
  isReviewed: boolean,
): {
  readonly options: {
    readonly middleware: readonly RuntimeMiddleware[];
    readonly approvalRequired?: (
      tool: ToolDefinition | undefined,
      call: ToolCall,
    ) => string | undefined;
  };
  /** Who approves can change the call: the company's no holds for what then would run. */
  readonly withRules: (approve: Approve) => Approve;
} {
  const place = { root: process.cwd() };
  // The look before the call is the only one. What it found is asked right behind it.
  const questions = new Map<string, string>();
  const middleware = [
    companysRules({
      ...place,
      surface: "omega run",
      toolOf: (name) => tools.get(name),
      ask: isReviewed ? "is put" : "goes on",
      onAsk: (_, why, id) => void questions.set(id, why),
    }),
  ];
  return {
    options: isReviewed
      ? { middleware, approvalRequired: (_, call) => questions.get(keyOf(call)) }
      : { middleware },
    withRules: (approve) => async (request, context) => {
      const decision = await approve(request, context);
      const changed = ownField(decision, "arguments");
      if (!decision.approved || changed === undefined) return decision;
      const word = await companysWord({ ...request, arguments: changed }, place);
      return word?.decision === "deny" ? { approved: false, reason: denied(word) } : decision;
    },
  };
}

/** What the company says about a call; a call that cannot be read is forbidden. */
export const companysWord: typeof readWord = async (...given) => {
  try {
    return await readWord(...given);
  } catch (error) {
    const word: CompanysWord = { decision: "deny", reason: whyNotRead(error) };
    notRead.add(word);
    return word;
  }
};
import { whyNotRead } from "./tool-rule-commands.js"; // last, so the lines above keep their numbers
