import type { ModelProvider } from "@omega/core";
import { defaultModelForVendor } from "../connect/backend.js";
import type { ConnectVendor } from "../connect/store.js";
import { VENDOR_PROFILES } from "../connect/vendor-metadata.js";
import { costsMore } from "./durable-turn.js";
import { isAuthError, isModelUnavailableError, withoutQuotedText } from "./auth-error-hint.js";
import { goOnCommand } from "./go-on-command.js";
import { asksOwnServer } from "./config.js";
import { checkManagedModelPolicy, loadManagedSettings } from "./managed-settings.js";
import { namesModelRefusal, saysNvidiaHasNoPage } from "./model-refusals.js";
import { oldDefaultModel } from "./old-default-models.js";
import { otherModels, typedAt, type UnnamedDefault, unnamedDefaultOf } from "./other-models.js";
import type { OneShotTurnFailure } from "./one-shot-turn-failure.js";
import { chatProviderCatalogEntryForBackend } from "./provider-catalog.js";
import { safeTuiDetailText } from "./tui/error-safety.js";
import { wordToCopy } from "../copy-line.js";

/** The model a failed call asked for, and the provider it asked: a backend name, or the name of a provider the person added. */
export interface AskedModel {
  readonly model: string;
  readonly provider: string | undefined;
  readonly env: NodeJS.ProcessEnv;
  /** For a model that nobody named. */
  readonly unnamed?: UnnamedDefault | undefined;
}

/**
 * What `provider` asks for. `named` is what the chat calls them, for a provider that does not say. `inner` is the provider
 * without the chat's own wrappers.
 */
export function askedModel(
  provider: ModelProvider | undefined,
  named: { readonly model: string; readonly provider: string | undefined },
  env: NodeJS.ProcessEnv,
  inner: ModelProvider | undefined = provider,
): AskedModel {
  const route = provider?.route;
  return {
    model: route?.modelId ?? named.model,
    provider: route?.providerId ?? named.provider,
    env,
    unnamed: unnamedDefaultOf(inner),
  };
}

export interface RefusedModelAdvice {
  /** Which model, and at which provider. */
  readonly what: string;
  /** The way out where `/model` can be typed. */
  readonly inChat: string;
  /** The way out for a command that has ended. */
  readonly again: string;
  /** A model that works there, when there is one to name. */
  readonly next?: { readonly backend: string; readonly model: string };
  /** The provider that has ended the model: the full screen asks how to go on (refused-default.ts). */
  readonly ended?: ConnectVendor;
  /**
   * The same in the full screen, whose `/model` reads a provider's name in front: without one, a model called `openai/…` would move the
   * chat to OpenAI. Line mode stays at the provider and reads such a name as a part of the model at most of them.
   */
  readonly inScreen?: string;
}

/**
 * A provider that says it has ended the model, and not only that it knows none of that name. Google writes "no longer available to new
 * users" of a model that it still serves to those who used it before.
 */
const ENDED =
  /\b(?:deprecated|decommissioned|retired|discontinued|shut down|no longer (?:available|supported)(?! (?:to|for) new\b))\b/iu;

/**
 * What to say when the provider answered that the model does not exist or that this account may not use it, and undefined
 * for every other failure. The words are Omega's own, never the provider's. The model stays the one the person chose.
 */
export function refusedModelAdvice(
  message: string,
  asked: AskedModel | undefined,
): RefusedModelAdvice | undefined {
  if (asked === undefined) return undefined;
  const said = withoutQuotedText(message);
  const entry = chatProviderCatalogEntryForBackend(asked.provider);
  const own = entry?.vendor !== undefined && asksOwnServer(entry.vendor, asked.env);
  const hasNoPage = entry?.vendor === "nvidia" && saysNvidiaHasNoPage(said);
  if (
    !hasNoPage &&
    !namesModelRefusal(said) &&
    (isAuthError(said) || !isModelUnavailableError(said))
  )
    return undefined;
  const inPlan = entry?.vendor !== undefined && !own && isNotInPlan(said) ? defaultModelForVendor(entry.vendor) : undefined;
  // The key has no free plan at all: that is about the account, and ended-access.ts asks for another key. The reply names the model.
  if (inPlan !== undefined && (inPlan === asked.model || /\bmodel: ([\w.-]+)/iu.exec(said)?.[1] === inPlan)) return undefined;
  const model = safeTuiDetailText(asked.model, 120);
  const name = own
    ? "Your model server"
    : (entry?.label ?? safeTuiDetailText(asked.provider ?? "The provider", 60));
  if (entry?.backend === "ollama") {
    const first = firstOllamaModel(asked.model);
    if (first !== undefined) return first;
    const pull = `Download it with \`ollama pull ${wordToCopy(model, "MODEL")}\``;
    return {
      what: `${name} has no model "${model}", or this account may not use it.`,
      inChat: `${pull}, or choose another with /model.`,
      again: `${pull}, or name one that \`ollama list\` shows with --model, then run this command again.`,
    };
  }
  if (entry?.vendor !== undefined && /\bwith a ChatGPT account\b/u.test(said))
    return chatGptAdvice(entry.vendor, model, asked.env);
  const vendor =
    own || entry?.vendor === undefined || VENDOR_PROFILES[entry.vendor].keyless === true
      ? undefined
      : entry.vendor;
  const old = vendor === undefined ? undefined : oldDefaultModel(vendor, asked.model);
  // Without the model's own name, which can hold one of the words.
  const words = said.replaceAll(asked.model.trim() || " ", " ");
  const hasEnded = vendor !== undefined && (old?.ended === true || ENDED.test(words));
  // The default is the provider's newest model for a chat, so it is a way on from any other model there.
  // At Azure and GitLab the default only stands for a name that the person's own account decides.
  const found =
    vendor === undefined || vendor === "azure" || vendor === "gitlab"
      ? undefined
      : allowedDefault(vendor, "apiKey", asked.env);
  const next = found === asked.model.trim() ? undefined : found;
  const backend = entry?.backend ?? "";
  const isNow = old === undefined ? "is" : "is now";
  const dearer =
    vendor !== undefined && next !== undefined && costsMore(vendor, next, asked.model.trim())
      ? ", which costs more"
      : "";
  const what = hasEnded
    ? `${name} has ended the model "${model}".`
    : `${name} has no model "${model}", or this account may not use it.`;
  if (inPlan !== undefined && entry !== undefined && allowedDefault(entry.vendor!, "apiKey", asked.env) !== undefined) {
    return {
      what: `Your ${name.replace(/ \(.*\)$/u, "")} plan does not include ${model}.`,
      inChat: `Go on with ${inPlan}: /model ${inPlan}. It is on the free plan.`,
      again: `Run this command again with --model ${inPlan}, which is on the free plan.`,
      next: { backend: entry.backend, model: inPlan },
    };
  }
  if (own && asked.unnamed !== undefined && entry !== undefined) {
    const names = (modelsOfOwnServer(entry.vendor!, asked.env) ?? []).map((id) => safeTuiDetailText(id, 80));
    const { modelEnv } = VENDOR_PROFILES[entry.vendor!];
    const some = someOf(names);
    return names.length > 0
      ? {
          what,
          inChat: `It has ${some}. Choose one with /model.`,
          again: `It has ${some}. Run this command again with one of them behind --model, or set ${modelEnv}.`,
        }
      : {
          what,
          inChat: `Which model does it have? Type /model ${entry.backend} and its name.`,
          again: `Run this command again with --model and the name of a model that it has, or set ${modelEnv}.`,
        };
  }
  if (asked.unnamed !== undefined) {
    const { standard } = asked.unnamed;
    const [other] = own ? [] : otherModels(asked.unnamed, [standard, asked.model], asked.env);
    if (other !== undefined) {
      const name = wordToCopy(typedAt(asked.unnamed.vendor, other), "MODEL");
      return {
        what,
        inChat: `Go on with another one there: /model ${name}. \`omega models\` lists others.`,
        again: `Run this command again with --model ${name}. \`omega models\` lists others.`,
        ...(entry === undefined ? {} : { next: { backend: entry.backend, model: other } }),
      };
    }
  }
  return next === undefined
    ? {
        what,
        inChat: "Choose another with /model. `omega models` lists the ones Omega knows.",
        again:
          "Run this command again with another --model. `omega models` lists the ones Omega knows.",
      }
    : {
        what,
        inChat: `Omega's default there ${isNow} ${next}${dearer}: type \`/model ${wordToCopy(next, "MODEL")}\`. \`omega models\` lists others.`,
        inScreen: `Omega's default there ${isNow} ${next}${dearer}: type \`/model ${wordToCopy(backend, "BACKEND")}/${wordToCopy(next, "MODEL")}\`. \`omega models\` lists others.`,
        again: `Omega's default there ${isNow} ${next}${dearer}: run this command again with \`--backend ${wordToCopy(backend, "BACKEND")} --model ${wordToCopy(next, "MODEL")}\`. \`omega models\` lists others.`,
        ...(entry === undefined ? {} : { next: { backend: entry.backend, model: next } }),
        ...(hasEnded ? { ended: vendor } : {}),
      };
}

/** The command that opens the session of a script again, on the model that works and not on the one that was refused. */
export function reopenedOnNext(
  sessionId: string | undefined,
  advice: RefusedModelAdvice | undefined,
): { readonly resume?: string; readonly resumeNote?: string } {
  if (sessionId === undefined || advice?.next === undefined) return {};
  const { command, note } = goOnCommand({ session: sessionId, route: advice.next });
  return { resume: command, ...(note === "" ? {} : { resumeNote: note }) };
}

/** The same in one line on the stderr of a script: with the way out for a model that the script did not name. */
export function refusedModelInOneLine(message: string, asked: AskedModel): string | undefined {
  const advice = refusedModelAdvice(message, asked);
  return asked.unnamed === undefined || advice === undefined
    ? advice?.what
    : `${advice.what} ${advice.again}`;
}

/** For an Ollama without any model that was asked when nobody named one: which model to download first. */
function firstOllamaModel(model: string): RefusedModelAdvice | undefined {
  const server = rememberedLocalServerProbe("ollama");
  if (server?.listed !== true || server.models.length > 0) return undefined;
  if (model !== defaultModelForVendor("ollama")) return undefined;
  const suggested = suggestedOllamaModel(server.origin);
  const pull = `Download one with \`ollama pull ${suggested.model}\` (${suggested.note})`;
  return {
    what: "Ollama has no model yet.",
    inChat: `${pull}, then choose it with /model.`,
    again: `${pull}, then run this command again.`,
  };
}

/** A ChatGPT sign-in has a list of models of its own, and most of OpenAI's other models work with a key. */
function chatGptAdvice(
  vendor: ConnectVendor,
  model: string,
  env: NodeJS.ProcessEnv,
): RefusedModelAdvice {
  const what = `${model} is not available with your ChatGPT sign-in.`;
  const next = allowedDefault(vendor, "oauth", env);
  const key = `or sign in with an OpenAI API key for ${model}.`;
  return next === undefined || next === model
    ? {
        what,
        inChat: `Choose another with /model, ${key}`,
        again: `Run this command again with another --model, ${key}`,
      }
    : {
        what,
        inChat: `Type /model ${next}, ${key}`,
        again: `Run this command again with the model ${next}, ${key}`,
      };
}

/** Omega's default for `vendor`, unless the managed settings of this machine do not allow it. */
export function allowedDefault(
  vendor: ConnectVendor,
  authMode: "apiKey" | "oauth",
  env: NodeJS.ProcessEnv,
): string | undefined {
  const model = defaultModelForVendor(vendor, authMode);
  const managed = loadManagedSettings(env);
  const allowed =
    managed.failClosed !== true && checkManagedModelPolicy(managed.settings, model, vendor).allowed;
  return allowed ? model : undefined;
}

/** `failure` in these words, when the provider refused the model. Its `--json` record keeps the words it had. */
export function withRefusedModel(
  failure: OneShotTurnFailure,
  advice: RefusedModelAdvice | undefined,
): OneShotTurnFailure {
  return advice === undefined
    ? failure
    : {
        ...failure,
        cause: { kind: "model-not-found", detail: advice.what },
        fix: advice.again,
      };
}

import { rememberedLocalServerProbe } from "../connect/local-server-probe.js"; // last, so no line above moves
import { isNotInPlan } from "./usage-limit-error.js";
import { suggestedOllamaModel } from "../connect/ollama-model-suggestion.js";
import { modelsOfOwnServer, someOf } from "./own-server-model.js";
