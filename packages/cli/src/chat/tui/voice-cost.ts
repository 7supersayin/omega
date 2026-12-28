/** What a spoken reply costs is known only for some voices. A chat with a cost limit uses no other one, and says so. */
import { isLocalModelBaseUrl, type ModelUsage, OPENAI_REALTIME_SPEECH_MODEL } from "@omega/core";
import {
  baseUrlCharacterProblem,
  baseUrlProblem,
  isLoopbackHost,
  loadModelRegistry,
} from "../../connect/model-registry-overlay.js";
import { vendorAtAddress } from "../../connect/vendor-metadata.js";
import { quotedToCopy, wordToCopy } from "../../copy-line.js";
import { realtimePermitted } from "../../speech-rules.js";
import { sanitizeExternalTerminalText } from "../terminal-text-sanitizer.js";
import { estimateChatTurnCostUsd, nameModelCommand, priceInModelsFile } from "../turn-cost.js";

export interface SpokenVoice {
  readonly address: string;
  readonly model: string;
  /** Where the model is set: `--speech-model` or `OMEGA_SPEECH_MODEL`. */
  readonly modelSetting: string;
}

/** The server of an address, `localhost` and `127.0.0.1` being the same one. Undefined for a text that is no address. */
function serverAt(address: string): { readonly name: string; readonly same: string } | undefined {
  try {
    const { protocol, hostname, port, host } = new URL(address);
    return {
      name: host,
      same: `${protocol}//${isLoopbackHost(hostname) ? "here" : hostname}:${port}`,
    };
  } catch {
    return undefined;
  }
}

/** Whether `omega providers add` takes this address: without encryption only one on this computer. */
const canBeAdded = (address: string): boolean =>
  (baseUrlCharacterProblem(address) ?? baseUrlProblem(address)) === undefined;

/** The person's own models.json. A project's file says nothing about money. */
function ownFile() {
  const own = loadModelRegistry().files.find(({ layer }) => layer === "global");
  return own === undefined || own.errors.length > 0 ? undefined : own.doc;
}

/** The providers that the person added at the address of the voice, by id. */
const providersAt = (address: string): readonly string[] => {
  const server = serverAt(address)?.same;
  return Object.entries(ownFile()?.providers ?? {}).flatMap(([id, { baseUrl }]) =>
    server !== undefined && serverAt(baseUrl)?.same === server ? [id] : [],
  );
};

/**
 * Whether the person said that the voice costs nothing: a price of 0 for its model, at a provider of theirs with this
 * address. An address on this computer is not enough, because a program there can pass the text on to a paid service.
 */
export function isFreeVoice({ address, model }: SpokenVoice): boolean {
  const ids = providersAt(address);
  return (ownFile()?.models ?? []).some(
    ({ id, provider, pricing }) =>
      id === model && ids.includes(provider) && pricing?.input === 0 && pricing.output === 0,
  );
}

/** The commands with which a person says that the voice costs nothing. */
function sayItIsFree({ address, model }: SpokenVoice): string {
  const id = providersAt(address)[0];
  const isKnown = (ownFile()?.models ?? []).some(
    (each) => each.id === model && each.provider === id,
  );
  const price = `omega models ${isKnown ? "edit" : "add"} ${wordToCopy(model, "MODEL")} --provider ${wordToCopy(id ?? "my-voice", "PROVIDER")} --input-price 0 --output-price 0`;
  return id !== undefined
    ? price
    : `omega providers add --openai-compatible ${quotedToCopy(address) ?? "ADDRESS"} --id my-voice --keyless, then ${price}`;
}

/** OpenAI's Realtime voices tell their tokens, so a price that the person named for one can be counted. No other voice does. */
const tellsTokens = (model: string): boolean => model.startsWith("gpt-realtime");

/** What a spoken reply cost at the price that the person named; undefined without one. */
export const spokenCostUsd = (model: string, usage: ModelUsage | undefined): number | undefined =>
  tellsTokens(model) && priceInModelsFile(model, "openai") !== undefined
    ? estimateChatTurnCostUsd(model, usage, undefined, "openai")
    : undefined;

/** Why a chat with a cost limit does not use this voice, and the way out; undefined for a voice whose price is known. */
export function silentUnderLimit(
  voice: SpokenVoice,
  env: Readonly<Record<string, string | undefined>>,
): string | undefined {
  const { model, address, modelSetting } = voice;
  const openai = vendorAtAddress(address) === "openai";
  if ((openai && model === OPENAI_REALTIME_SPEECH_MODEL) || isFreeVoice(voice)) return undefined;
  const isTelling = openai && tellsTokens(model);
  if (isTelling && priceInModelsFile(model, "openai") !== undefined) return undefined;
  const shown = (text: string): string => sanitizeExternalTerminalText(text).slice(0, 80);
  const silent = "Not read aloud: this chat has a cost limit, and";
  const again = "To hear replies, start Omega again";
  if (!openai) {
    // Only a server of one's own is likely to be free, and only one that can be added can be named so.
    const free =
      isLocalModelBaseUrl(address) && canBeAdded(address)
        ? ` Or, if it costs nothing, say so once: ${sayItIsFree(voice)}`
        : "";
    return `${silent} the voice at ${shown(serverAt(address)?.name ?? address)} does not tell what it costs. ${again} without the limit.${free}`;
  }
  // The price of this one is known. A managed rule can forbid it.
  const other = realtimePermitted(env, address, undefined)
    ? `with ${modelSetting}${modelSetting.startsWith("--") ? " " : "="}${OPENAI_REALTIME_SPEECH_MODEL}, or `
    : "";
  const unknown = `${silent} Omega does not know what ${shown(model)} costs.`;
  return isTelling
    ? `${unknown} To hear replies, name its price in dollars for a million tokens, the output price for sound: omega models ${nameModelCommand(model, "openai")} ${wordToCopy(model, "MODEL")} --provider openai --input-price <n> --output-price <n>. Or start Omega again ${other}without the limit.`
    : `${unknown} ${again} ${other}without the limit.`;
}
