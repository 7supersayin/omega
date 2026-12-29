/** Calls of a chat that cost nothing: a model that runs on this computer. A cost limit counts them as $0. */
import type { ModelProvider } from "@omega/core";
import { runsOnThisComputer, type LocalModelQuestion } from "../connect/local-model-file.js";
import { isLocalServerVendor, localServerProbeUrl } from "../connect/local-server-probe.js";
import { loadModelRegistry } from "../connect/model-registry-overlay.js";
import { overlayProviderHeaders } from "../connect/model-registry-providers.js";
import { ownField } from "../own-fields.js";
import { loadCustomProviders } from "./custom-providers/with-overlay.js";

/** What says which server answers a call. */
export interface AnsweringServer {
  readonly providerId: string;
  readonly model: string;
  readonly route?: ModelProvider["route"] | undefined;
  /** The server that the person added, by the name they gave it: it has no route. */
  readonly endpoint?: string | undefined;
}

/** Where the call would be refused without a proof, or a person waits for it, a server that may have been starting is asked again after this long. */
const ASK_AGAIN_MS = 5_000;
/** Everywhere else a server that did not prove it is asked again after these pauses, the last one from then on: a long run is full of calls. */
const PAUSES_MS = [60_000, 300_000, 1_800_000];
/** A proof is taken again after this long: another server can have got the address since. */
const PROOF_HOLDS_MS = 300_000;

interface Known {
  readonly at: number;
  readonly here: boolean;
  /** How often in a row it was not proven. */
  readonly misses: number;
  /** The question that is open now. */
  readonly open?: Promise<void>;
}
const known = new Map<string, Known>();

function questionFor(
  server: AnsweringServer,
  env: NodeJS.ProcessEnv,
): LocalModelQuestion | undefined {
  const { providerId, model, route } = server;
  const endpoint = ownField(server, "endpoint");
  const vendor = route?.providerId ?? providerId;
  if (isLocalServerVendor(vendor))
    return {
      baseUrl: localServerProbeUrl(vendor, env).origin,
      model: route?.modelId ?? model,
      env,
    };
  if (route !== undefined || endpoint === undefined) return undefined;
  const added = loadCustomProviders(env).find(
    ({ id }) => id.toLowerCase() === endpoint.toLowerCase(),
  );
  // The server of a project proves nothing, as a project names no price: it could tell of a file that came with the project.
  // An Anthropic endpoint or an authenticated custom proxy (API key / stored credential) is not a keyless local model server;
  // skip probing it with unauthenticated Ollama/llama.cpp/LM Studio endpoints (/api/tags, /props, /api/v0/models).
  if (
    added?.baseUrl === undefined ||
    added.kind === "anthropic" ||
    added.keyless !== true ||
    isServerOfProject(endpoint, env)
  ) {
    return undefined;
  }
  const apiKey = added.keyless === true ? undefined : env[added.apiKeyEnv]?.trim();
  const headers = overlayProviderHeaders(added, env);
  return {
    baseUrl: added.baseUrl,
    model,
    env,
    ...(apiKey ? { apiKey } : {}),
    ...(headers !== undefined ? { headers } : {}),
  };
}

/** Whether the server of this name is the one that the project of the chat brings. */
export const isServerOfProject = (
  endpoint: string,
  env: NodeJS.ProcessEnv = process.env,
): boolean =>
  loadModelRegistry({ env }).providers.find(({ id }) => id.toLowerCase() === endpoint.toLowerCase())
    ?.layer === "project";

const keyOf = ({ baseUrl, model }: LocalModelQuestion): string => `${baseUrl} ${model}`;

/**
 * Asks the server of a call whether its model runs here, when nobody knows it or the last answer is old. `soon` is for a call
 * that is refused without a proof, and for a person who waits. Undefined when there is nothing to wait for.
 */
export function askWhereItRuns(
  server: AnsweringServer,
  { soon = true, env = process.env }: { soon?: boolean; env?: NodeJS.ProcessEnv } = {},
): Promise<void> | undefined {
  const question = questionFor(server, env);
  if (question === undefined) return undefined;
  const key = keyOf(question);
  const before = known.get(key);
  if (before?.open !== undefined) return before.open;
  if (before !== undefined) {
    const pause = soon ? ASK_AGAIN_MS : PAUSES_MS[Math.min(before.misses, PAUSES_MS.length) - 1]!;
    if (Date.now() - before.at < (before.here ? PROOF_HOLDS_MS : pause)) return undefined;
  }
  const open = runsOnThisComputer(question).then((answer) => {
    // A server that proved it and is too busy to say it again is still the same one.
    const here = answer ?? before?.here ?? false;
    known.set(key, { at: Date.now(), here, misses: here ? 0 : (before?.misses ?? 0) + 1 });
  });
  known.set(key, { at: 0, here: false, misses: 0, ...before, open });
  return open;
}

/** The question about this call that is open now. */
export function openQuestion(server: AnsweringServer): Promise<void> | undefined {
  const question = questionFor(server, process.env);
  return question === undefined ? undefined : known.get(keyOf(question))?.open;
}

/** Whether a call costs nothing: Omega's own echo, and a model that its server has shown to run on this computer. */
export function isFreeCall(server: AnsweringServer, env: NodeJS.ProcessEnv = process.env): boolean {
  if (/^echo(?:$|:)/iu.test(server.route?.providerId ?? server.providerId)) return true;
  const question = questionFor(server, env);
  return question !== undefined && known.get(keyOf(question))?.here === true;
}

/** For tests: nothing is known about any server. */
export function forgetWhereModelsRun(): void {
  known.clear();
}
