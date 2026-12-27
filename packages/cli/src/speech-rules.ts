/**
 * The managed rules for speech. A speech server is given by its address, so `auth.allowedProviders` knows it as `gateway`,
 * and at the server of a provider Omega knows the rules for that provider hold too. Each use asks about the model it sends,
 * before anything is sent, and the refusal reaches whoever asked for the text or the sound.
 */
import { OPENAI_REALTIME_SPEECH_MODEL, type OmegaSpeechProvider } from "@omega/core";
import { loadManagedSettings } from "./chat/managed-settings.js";
import { vendorAtAddress } from "./connect/vendor-metadata.js";
import { ModelPolicyRefusedError, modelRuleRefusal } from "./model-policy.js";
import { commandSignInRefusal, keyMethodWayOut, withPermittedOrg } from "./sign-in-policy.js";

type Env = Readonly<Record<string, string | undefined>>;

/** What core asks for speech to text when nobody named a model: at OpenAI's own server the first, and the other one when that is refused. */
const OPENAI_HEARS_WITH = "gpt-transcribe";
const HEARS_WITH = "whisper-1";

/** Models of OpenAI's Realtime API. Once OpenAI has ended another speech model, core goes on with one of them. */
const ofRealtime = (model: string | undefined): boolean =>
  model?.startsWith("gpt-realtime") === true;

/** Why the managed rules keep `model` from the speech server at `address`, and the way out; undefined when they do not. */
export function speechRefusal(
  env: Env,
  address: string,
  model: string,
  variable: string,
): string | undefined {
  const host = URL.canParse(address) ? new URL(address).hostname : address;
  const managed = loadManagedSettings(env as NodeJS.ProcessEnv);
  if (managed.failClosed)
    return `Speech at ${host} is blocked because managed settings failed closed. ${managed.errors.join("; ")}`.trim();
  const file = managed.sourcePath ?? "the managed settings";
  const refused = commandSignInRefusal(withPermittedOrg(env), "gateway", { address })
    // Speech has a key of its own, so another key in the shell is no way out.
    ?.replace(/ \S+ is a key the rules allow: name its provider, with --backend \S+\./u, "");
  if (refused !== undefined) {
    if (refused.includes("Future AGI")) return refused;
    const byMethod = keyMethodWayOut(refused, file);
    if (byMethod !== undefined)
      return `${refused} Speech goes to ${host} with a key: to permit that, ${byMethod}.`;
    if (!refused.includes("Provider ")) return refused;
    return `${refused} Speech goes to ${host}: to permit that, an administrator adds "gateway" to auth.allowedProviders in ${file}.`;
  }
  const rule = modelRuleRefusal(env, model, "gateway", undefined, address);
  if (rule === undefined) return undefined;
  const permits = rule.includes("models.denylist")
    ? "ask your administrator"
    : `an administrator adds "gateway/${model}" to models.allowlist in ${file}`;
  return `Blocked by managed settings: ${rule} Speech goes to ${host}: name a permitted model in ${variable}, or ${permits}.`;
}

/** `provider`, which sends to `address`, held to the rules as they are at each use. */
export function underSpeechRules(
  provider: OmegaSpeechProvider,
  env: Env,
  address: string,
  models: {
    /** The model that was named, if any. */
    readonly transcribe: string | undefined;
    readonly speak: string;
    readonly realtime: boolean;
    /** Where each of the two models is named: the option that was typed, or the variable. */
    readonly transcribeIn: string;
    readonly speakIn: string;
  },
): OmegaSpeechProvider {
  const { transcribeStream, synthesizeStream } = provider;
  const admit = (model: string, variable: string): void => {
    const refusal = speechRefusal(env, address, model, variable);
    if (refusal !== undefined) throw new ModelPolicyRefusedError(refusal);
  };
  /** `input`, with a model named where the rules permit only one of the two that core would ask. */
  const heard = <Input extends { readonly model?: string }>(input: Input): Input => {
    const variable = models.transcribeIn;
    const refused = (model: string): boolean =>
      speechRefusal(env, address, model, variable) !== undefined;
    const named = input.model ?? models.transcribe;
    if (named !== undefined || vendorAtAddress(address) !== "openai") {
      admit(named ?? HEARS_WITH, variable);
      return input;
    }
    if (!refused(OPENAI_HEARS_WITH))
      return refused(HEARS_WITH) ? { ...input, model: OPENAI_HEARS_WITH } : input;
    if (refused(HEARS_WITH)) admit(OPENAI_HEARS_WITH, variable);
    return { ...input, model: HEARS_WITH };
  };
  const speaks = (model = models.speak): void => {
    admit(model, models.speakIn);
    if (models.realtime && !ofRealtime(model)) admit(OPENAI_REALTIME_SPEECH_MODEL, models.speakIn);
  };
  /** Once OpenAI has ended a model, and a rule keeps core from the one after it, the answer names that rule too. */
  const withTheRule = (error: unknown): unknown => {
    if (models.realtime || !(error instanceof Error)) return error;
    const ends = /OpenAI's own API stops serving (\S+) on (\d{4}-\d\d-\d\d)/u.exec(error.message);
    if (ends?.[2] === undefined || new Date().toISOString() < ends[2]) return error;
    const rule = speechRefusal(env, address, OPENAI_REALTIME_SPEECH_MODEL, models.speakIn);
    if (rule === undefined) return error;
    const refused = new ModelPolicyRefusedError(
      `OpenAI has ended its voice model ${ends[1]}. ${rule}`,
    );
    return Object.assign(refused, { cause: error });
  };
  return {
    ...provider,
    transcribe: async (input) => await provider.transcribe(heard(input)),
    synthesize: async (input) => {
      speaks(input.model);
      try {
        return await provider.synthesize(input);
      } catch (error) {
        throw withTheRule(error);
      }
    },
    ...(transcribeStream === undefined
      ? {}
      : {
          async *transcribeStream(input) {
            yield* Reflect.apply(transcribeStream, provider, [heard(input)]);
          },
        }),
    ...(synthesizeStream === undefined
      ? {}
      : {
          async *synthesizeStream(input) {
            speaks(input.model);
            try {
              yield* Reflect.apply(synthesizeStream, provider, [input]);
            } catch (error) {
              throw withTheRule(error);
            }
          },
        }),
  };
}

/** Whether core may use OpenAI's Realtime API: `model` is one of its models, or the one after an ended model is permitted. */
export function realtimePermitted(env: Env, address: string, model: string | undefined): boolean {
  if (vendorAtAddress(address) !== "openai") return false;
  const after = OPENAI_REALTIME_SPEECH_MODEL;
  return (
    ofRealtime(model) || speechRefusal(env, address, after, "OMEGA_SPEECH_MODEL") === undefined
  );
}
