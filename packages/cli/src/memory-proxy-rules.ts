/**
 * The managed rules for `omega memory proxy`, which passes the model requests of another program on to one server. That
 * server is given by its address, so the lists know it as `gateway`, or by the provider whose server it is.
 */
import {
  checkModelPolicyAt,
  loadManagedSettings,
  type LoadedManagedSettings,
} from "./chat/managed-settings.js";
import { ModelPolicyRefusedError } from "./model-policy.js";
import { commandSignInRefusal, keyMethodWayOut, withPermittedOrg } from "./sign-in-policy.js";

type Env = Readonly<Record<string, string | undefined>>;

const settingsNow = (env: Env): LoadedManagedSettings =>
  loadManagedSettings(env as NodeJS.ProcessEnv);
const hostOf = (address: string): string =>
  URL.canParse(address) ? new URL(address).hostname : address;

/** Why the rules keep every request from the server at `address`, and what permits it. */
function serverRefusal(
  managed: LoadedManagedSettings,
  env: Env,
  address: string,
): string | undefined {
  const host = hostOf(address);
  if (managed.failClosed)
    return `The proxy to ${host} is blocked because managed settings failed closed. ${managed.errors.join("; ")}`.trim();
  const { settings, sourcePath } = managed;
  if (settings.auth === undefined && settings.models === undefined) return undefined;
  const file = sourcePath ?? "the managed settings";
  const refused = commandSignInRefusal(withPermittedOrg(env), "gateway", { address })
    // The proxy sends the key of the program that asks, so another key in the shell is no way out.
    ?.replace(/ \S+ is a key the rules allow: name its provider, with --backend \S+\./u, "");
  if (refused === undefined) return undefined;
  if (refused.includes("Future AGI")) return refused;
  const byMethod = keyMethodWayOut(refused, file);
  if (byMethod !== undefined)
    return `${refused} The proxy sends the key of the program that asks to ${host}: to permit that, ${byMethod}.`;
  if (!refused.includes("Provider ")) return refused;
  return `${refused} The proxy sends to ${host}: to permit that, an administrator adds "gateway" to auth.allowedProviders in ${file}.`;
}

/** Why the rules keep a request for `model` from the server at `address`, and what permits it. */
function modelRefusal(
  { settings, sourcePath }: LoadedManagedSettings,
  env: Env,
  address: string,
  model: string,
): string | undefined {
  const sent = { env: env as NodeJS.ProcessEnv, address };
  const check = checkModelPolicyAt(settings, sent, model, "gateway");
  if (check.allowed) return undefined;
  const { reason } = check;
  const file = sourcePath ?? "the managed settings";
  const permits = reason.includes("models.denylist")
    ? "Ask for a permitted model, or ask your administrator."
    : `Ask for a permitted model, or an administrator adds "gateway/${model}" to models.allowlist in ${file}.`;
  return `Blocked by managed settings: ${reason} The proxy sends to ${hostOf(address)}. ${permits}`;
}

/** Throws the refusal before the proxy opens its port. */
export function requirePermittedUpstream(env: Env, address: string): void {
  const refusal = serverRefusal(settingsNow(env), env, address);
  if (refusal !== undefined) throw new ModelPolicyRefusedError(refusal);
}

/** `send`, which asks about each model that a request names first. A refused one is answered here and goes nowhere. */
export function underProxyRules(send: typeof fetch, env: Env, address: string): typeof fetch {
  return async (input, init) => {
    const refusal = requestRefusal(env, address, requestedModels(init?.body));
    if (refusal === undefined) return await send(input, init);
    const error = { type: "permission_error", code: "managed_settings", message: refusal };
    return Response.json({ error }, { status: 403 });
  };
}

/** The models in a request: `asked` is the one it wants or the list that a gateway goes through, `beside` are others. */
interface RequestedModels {
  readonly asked: readonly string[];
  readonly beside: readonly string[];
}

/** Under a rule about models, a request that asks for none cannot be checked: a stored prompt can bring its own. */
function requestRefusal(
  env: Env,
  address: string,
  { asked, beside }: RequestedModels,
): string | undefined {
  const managed = settingsNow(env);
  const server = serverRefusal(managed, env, address);
  if (server !== undefined) return server;
  const { settings, sourcePath } = managed;
  const { allowlist, denylist } = settings.models ?? {};
  if (asked.length === 0 && (allowlist !== undefined || (denylist?.length ?? 0) > 0))
    return `Blocked by managed settings: the request names no model, so the rules about models in ${sourcePath ?? "the managed settings"} cannot be asked. Name one in "model".`;
  return [...new Set([...asked, ...beside])]
    .map((model) => modelRefusal(managed, env, address, model))
    .find((refusal) => refusal !== undefined);
}

function requestedModels(body: unknown): RequestedModels {
  const named = (value: unknown): readonly string[] => {
    if (typeof value === "string") return value.trim() === "" ? [] : [value];
    if (Array.isArray(value)) return value.flatMap(named);
    return typeof value === "object" && value !== null && "model" in value
      ? named(value.model)
      : [];
  };
  // Some gateways take a map: the model that fails, and the list of those to go on with.
  const mapped = (value: unknown): readonly string[] =>
    (Array.isArray(value) ? value : [value]).flatMap((entry: unknown) =>
      typeof entry === "object" && entry !== null && !("model" in entry)
        ? Object.values(entry).filter(Array.isArray).flatMap(named)
        : named(entry),
    );
  try {
    const request = JSON.parse(String(body)) as Record<string, unknown>;
    const fallbacks = Object.keys(request).filter((key) => key.endsWith("fallbacks"));
    return {
      asked: [request.model, request.models].flatMap(named),
      beside: [...fallbacks.flatMap((key) => mapped(request[key])), ...named(request.tools)],
    };
  } catch {
    return { asked: [], beside: [] };
  }
}
