import { type ModelProvider, withShippedModelLimits } from "@omega/core";
import {
  claudeOutputLimit,
  type OutputLimit,
  setChatOutputOption,
} from "../connect/claude-output-limit.js";
import { keepRoomForQuestion } from "./answer-room.js";
import { resolvePositiveIntLaunchOption } from "./atif-trajectory.js";

/**
 * Some model services take no output limit (a ChatGPT sign-in), so a limit the person set is left out of the request.
 * Returns a check for one chat: the first time the active provider is such a service it gives one line that names the
 * setting, afterwards and in every other case `undefined`.
 */
export function createLeftOutOutputLimitNote(
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
): (provider: Pick<ModelProvider, "honorsMaxOutputTokens"> | undefined) => string | undefined {
  const flag = resolvePositiveIntLaunchOption(args, "--max-output-tokens", {}, []);
  const variable = resolvePositiveIntLaunchOption([], "--max-output-tokens", env, [
    "OMEGA_MAX_OUTPUT_TOKENS",
  ]);
  const setting =
    flag !== undefined
      ? `--max-output-tokens ${flag}`
      : variable !== undefined
        ? `OMEGA_MAX_OUTPUT_TOKENS=${variable}`
        : undefined;
  let said = false;
  return (provider) => {
    if (said || setting === undefined || provider?.honorsMaxOutputTokens !== false)
      return undefined;
    said = true;
    return `${setting} is not used: the model service of this chat takes no output limit.`;
  };
}

/** The service and the model a chat is on. */
interface InUse {
  readonly provider: ModelProvider | undefined;
  readonly vendor: string | undefined;
  readonly model: string;
}

/**
 * The output limit a person set (`--max-output-tokens`, OMEGA_MAX_OUTPUT_TOKENS, for Claude also `maxOutputTokens` in
 * models.json) in one chat. `tokens`: what the chat's own turns carry. `note`: the line about a limit that is not used as
 * it was set, once for each model.
 */
export function createChatOutputLimit(
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
): {
  readonly tokens: (inUse: InUse) => number | undefined;
  readonly note: (inUse: InUse) => string | undefined;
} {
  setChatOutputOption(resolvePositiveIntLaunchOption(args, "--max-output-tokens", {}, []));
  const option = resolvePositiveIntLaunchOption(args, "--max-output-tokens", env, [
    "OMEGA_MAX_OUTPUT_TOKENS",
  ]);
  const leftOut = createLeftOutOutputLimitNote(args, env);
  const said = new Set<string>();
  const modelOf = ({ provider, model }: InUse): string =>
    provider?.route?.modelId ?? provider?.requestModel ?? model;
  const limitOf = (inUse: InUse): OutputLimit | undefined => {
    const { provider, vendor = "" } = inUse;
    if (vendor === "anthropic") return claudeOutputLimit(modelOf(inUse), env);
    if (option === undefined || provider?.honorsMaxOutputTokens === false) return undefined;
    const known = withShippedModelLimits(provider?.limits, vendor, modelOf(inUse));
    const most = known?.outputTokens?.value ?? Number.POSITIVE_INFINITY;
    return { tokens: Math.min(option, most), lowered: option > most };
  };
  return {
    tokens: (inUse) => limitOf(inUse)?.tokens,
    note: (inUse) => {
      const limit = limitOf(inUse);
      const model = modelOf(inUse);
      if (limit?.lowered !== true || said.has(model)) return leftOut(inUse.provider);
      said.add(model);
      return `${model} writes at most ${limit.tokens.toLocaleString("en-US")} tokens in one answer; Omega uses that.`;
    },
  };
}

/** The services that do not know the setting, each with its model, once the person was told: a chat and its helpers each have a `leaf`. */
const toldFor = new Set<string>();

/**
 * Fits the limit a person set to each question sent through `leaf` (answer-room.ts). Without one the calls stay as they are.
 * `say` is for a chat: there Omega goes on without a limit that the service does not know, and says so once. A script's call
 * fails then, because nobody reads the line.
 */
export function fitOutputLimit(
  leaf: ModelProvider,
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
  say?: (line: string) => void,
): void {
  const option = resolvePositiveIntLaunchOption(args, "--max-output-tokens", env, [
    "OMEGA_MAX_OUTPUT_TOKENS",
  ]);
  // Claude has its own rule for the length of an answer, with room to think.
  if (option === undefined || leaf.route?.providerId === "anthropic") return;
  const tell = (): void => {
    const service = `${leaf.route?.providerId ?? leaf.id} ${leaf.route?.modelId ?? leaf.requestModel ?? ""}`;
    const line = createLeftOutOutputLimitNote(args, env)({ honorsMaxOutputTokens: false });
    if (line !== undefined && !toldFor.has(service)) say?.(line);
    toldFor.add(service);
  };
  keepRoomForQuestion(leaf, say === undefined ? undefined : tell);
}
