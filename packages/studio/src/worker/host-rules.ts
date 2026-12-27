// A company's rules for tools (`tools.deny` of its managed settings), for a project that runs in a worker: one concern. Core asks its host program
// before it runs a tool (`call-cannot-run.ts` there). That host is the omega command, and it is the parent here, so the worker hands the question on.
// The answer is as old as the call: a rule that comes in while the server runs holds for the next one.

interface HostToolRules {
  refusesCall?: (
    toolName: string,
    input: unknown,
    root?: string,
  ) => string | undefined | Promise<string | undefined>;
  refusesRedirect?: (to: string, from: string) => string | undefined | Promise<string | undefined>;
  /** Why a search may not run where nothing leaves a forbidden file out of what it shows: the sandbox here belongs to the project. */
  refusesSearch?: (
    toolName: string,
    input: unknown,
    root?: string,
  ) => string | undefined | Promise<string | undefined>;
}

/** May this tool run with this input, or may a page lead from one address to another? */
export type StudioHostRuleQuestion =
  /** `root`: the folder that a path in the input starts from. */
  | { readonly tool: string; readonly input: unknown; readonly root: string }
  | { readonly to: string; readonly from: string };

const hostRules = (): HostToolRules =>
  ((globalThis as Record<symbol, unknown>)[Symbol.for("omega.tools.host-rules")] ??=
    {}) as HostToolRules;

/** Whether the program that starts the worker has such rules. A server that somebody builds from the packages has none. */
export const hasHostRules = (): boolean => hostRules().refusesCall !== undefined;

/** In the parent: why it may not, or null. */
export async function answerHostRule(question: StudioHostRuleQuestion): Promise<string | null> {
  const rules = hostRules();
  const refusal =
    "tool" in question
      ? ((await rules.refusesCall?.(question.tool, question.input, question.root)) ??
        rules.refusesSearch?.(question.tool, question.input, question.root))
      : rules.refusesRedirect?.(question.to, question.from);
  return (await refusal) ?? null;
}

/** In the worker, before it loads the project. */
export function askParentForRules(
  ask: (question: StudioHostRuleQuestion) => Promise<string | null>,
): void {
  const rules = hostRules();
  rules.refusesCall = async (tool, input, root = process.cwd()) =>
    (await ask({ tool, input: whatRulesRead(input), root })) ?? undefined;
  rules.refusesRedirect = async (to, from) => (await ask({ to, from })) ?? undefined;
}

/** The input without what no rule reads: the text of a file can be long, and a value that is no JSON cannot cross the channel. */
function whatRulesRead(input: unknown): unknown {
  if (input === null || typeof input !== "object") return {};
  return Object.fromEntries(
    Object.entries(input).filter(([name, value]) => name !== "content" && crosses(value)),
  );
}

function crosses(value: unknown): boolean {
  if (value === null || typeof value !== "object") return typeof value !== "bigint";
  try {
    return JSON.stringify(value) !== undefined;
  } catch {
    return false;
  }
}
