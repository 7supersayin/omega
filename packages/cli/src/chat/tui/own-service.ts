/**
 * A service that is in no list, connected by its address and its key: what the person types becomes an address, the service is asked for
 * its models, and only when it answers is anything saved. The same commands save it as `omega providers add` and `omega models add`.
 */
import { pastedApiKey } from "../../auth/pasted-api-key.js";
import {
  baseUrlCharacterProblem,
  baseUrlProblem,
  isLoopbackHost,
  loadModelRegistry,
} from "../../connect/model-registry-overlay.js";
import { ownField } from "../../own-fields.js";
import { type EndpointKind, findServer, gaveNoList, silenceOf, statusOf } from "../../connect/ask-address.js";
import { providerIdFromBaseUrl } from "../../connect/provider-id-of-address.js";
import { loadCustomProviders } from "../custom-providers.js";
import { runModelRegistryArgv } from "./model-registry-slash.js";
import { bestModel } from "./model-order.js";

export interface OwnServiceHost {
  readonly env: NodeJS.ProcessEnv;
  readonly cwd?: string | undefined;
  readonly fetch?: typeof fetch | undefined;
}

export type Address =
  { readonly ok: true; readonly url: string } | { readonly ok: false; readonly why: string };

const EXAMPLE = "for example https://api.example.com/v1";

/** The address that is meant: `localhost:8000/v1/` and a whole request address, as many pages show it, are understood. */
export function readAddress(typed: string): Address {
  const text = typed.trim();
  if (text === "") return { ok: false, why: `Type its address, ${EXAMPLE}.` };
  if (baseUrlCharacterProblem(text) !== undefined)
    return { ok: false, why: `An address has no spaces, ${EXAMPLE}.` };
  let url = text;
  if (!/^[a-z][a-z0-9+.-]*:\/\//iu.test(text)) {
    const host = /^\[[^\]]*\]|^[^/:?#]*/u.exec(text)?.[0] ?? "";
    url = `${isLoopbackHost(host) ? "http" : "https"}://${text}`;
  }
  url = url
    .replace(/\/(?:chat\/completions|completions|models|responses|messages)\/*$/iu, "")
    .replace(/\/+$/u, "");
  const problem = baseUrlProblem(url);
  if (problem === undefined) {
    const { hostname, search, hash } = new URL(url);
    if (search !== "" || hash !== "")
      return { ok: false, why: "Leave out the part from the ? or # on. A key is asked for next." };
    const isName = isLoopbackHost(hostname) || hostname.includes(".") || hostname.startsWith("[");
    return isName
      ? { ok: true, url }
      : { ok: false, why: `That is no address. Type it whole, ${EXAMPLE}.` };
  }
  if (/^must use https/u.test(problem))
    return { ok: false, why: "An address on another computer has to begin with https://." };
  if (/key|password/u.test(problem))
    return { ok: false, why: "Leave the key out of the address. A key is asked for next." };
  return { ok: false, why: `That is no address. Type it whole, ${EXAMPLE}.` };
}

/** `api.example.com`, or `127.0.0.1:8000`: how the screen names the service. */
export const addressName = (url: string): string => new URL(url).host;

export type ServiceAnswer =
  | { readonly kind: "models"; readonly url: string; readonly ids: readonly string[]; readonly speaks?: "anthropic" }
  /** It answers, but does not say which models it has. */
  | { readonly kind: "no-list"; readonly url: string; readonly speaks?: "anthropic" }
  /** It took the address and perhaps the key, but not the request. */
  | { readonly kind: "header"; readonly why: string }
  /** `isRefused`: the service did not take the key. Otherwise the same key can be tried again. */
  | { readonly kind: "key"; readonly why: string; readonly isRefused: boolean }
  | { readonly kind: "address"; readonly why: string };

/** Asks the service for its models, before anything is saved. */
export async function askForModels(
  url: string,
  key: string,
  host: OwnServiceHost,
  headers: Readonly<Record<string, string>> = {},
): Promise<ServiceAnswer> {
  const secret = pastedApiKey(key);
  const name = addressName(url);
  const { baseUrl, answer, hasNoList } = await findServer(
    { id: serviceId(url, host).id, baseUrl: url, key: secret, headers },
    { env: host.env, ...(host.fetch !== undefined ? { fetch: host.fetch } : {}) },
  );
  if (hasNoList !== undefined) return { kind: "no-list", url: baseUrl, ...spoken(hasNoList.kind) };
  if (answer.ok) {
    const ids = answer.models.filter((model) => model.hidden !== true).map((model) => model.id);
    return { kind: "models", url: baseUrl, ids, ...spoken(answer.kind) };
  }
  if (answer.refused === true) return { kind: "address", why: answer.error };
  if (answer.isUnreachable === true) return { kind: "address", why: `${silenceOf(name, answer)}.` };
  const status = statusOf(answer);
  if (status === 403 && secret !== "")
    return {
      kind: "header",
      why: `${name} refused the request (403). It may want a header of its own beside the key.`,
    };
  if (status === 401 || status === 403)
    return {
      kind: "key",
      isRefused: true,
      why: secret === "" ? `${name} wants a key.` : `${name} did not accept this key.`,
    };
  return {
    kind: "key",
    isRefused: false,
    why: `${name} has a problem now (${status}). Enter tries it again.`,
  };
}

/** Said only where it is not the usual way. */
const spoken = (kind: EndpointKind): { readonly speaks?: "anthropic" } =>
  kind === "anthropic" ? { speaks: kind } : {};

/** `X-Team: blue`, as pages show it, or `X-Team=blue`. */
export function readHeader(
  typed: string,
): { readonly name: string; readonly value: string } | undefined {
  const [, name, value] = /^\s*([A-Za-z0-9!#$%&'*+.^_`|~-]{1,64})\s*[:=]\s*(\S.*?)\s*$/u.exec(typed) ?? [];
  return name === undefined || value === undefined ? undefined : { name, value };
}

/** The name a new service gets: made from its address, with a number behind it where that name is taken. */
export function serviceId(
  url: string,
  host: OwnServiceHost,
): { readonly id: string; readonly replaces: boolean; readonly label?: string } {
  const { providers } = loadModelRegistry({
    env: host.env,
    ...(host.cwd !== undefined ? { projectRoot: host.cwd } : {}),
  });
  const listed = new Set(
    loadCustomProviders(host.env)
      .filter(({ source }) => source === undefined)
      .map(({ id }) => id.toLowerCase()),
  );
  const first = providerIdFromBaseUrl(url);
  for (let count = 1; ; count += 1) {
    const id = count === 1 ? first : `${first}-${count}`;
    const there = providers.find((provider) => provider.id === id);
    if (there === undefined && !listed.has(id)) return { id, replaces: false };
    // The same address again is the same service with another key. What the person set there by hand stays.
    if (there?.layer === "global" && there.baseUrl === url && there.headers === undefined)
      return { id, replaces: true, ...(there.label !== undefined ? { label: there.label } : {}) };
  }
}

export type SavedService =
  | { readonly ok: true; readonly id: string; readonly model: string }
  | { readonly ok: false; readonly why: string };

/** Saves the service, its key and its models. `model`: the one name the person typed, for a service that gives no list. */
export async function saveService(
  service: {
    readonly url: string;
    readonly key: string;
    readonly speaks?: "anthropic" | undefined;
    readonly headers?: Readonly<Record<string, string>>;
  } & (
    | { readonly ids: readonly string[] }
    | { readonly model: string }
  ),
  host: OwnServiceHost,
): Promise<SavedService> {
  const secret = pastedApiKey(service.key);
  const { id, replaces, label } = serviceId(service.url, host);
  const model = "model" in service ? service.model : bestModel(service.ids)!;
  const run = (argv: readonly string[], stdin?: string): Promise<string> =>
    runModelRegistryArgv(argv, {
      env: host.env,
      ...(host.cwd !== undefined ? { cwd: host.cwd } : {}),
      ...(stdin !== undefined ? { stdin } : {}),
      ...(host.fetch !== undefined ? { fetch: host.fetch } : {}),
    });
  const added = await run(
    [
      "providers",
      "add",
      service.speaks === "anthropic" ? "--anthropic-compatible" : "--openai-compatible",
      service.url,
      ...Object.entries(service.headers ?? {}).flatMap(([name, value]) => ["--header", `${name}=${value}`]),
      "--id",
      id,
      ...(secret === "" ? ["--keyless"] : ["--key-stdin"]),
      "--default-model",
      model,
      "--label",
      label ?? new URL(service.url).host, // `local-9100` is a name for commands, a person knows the address
      ...(replaces ? ["--replace"] : []),
      ...("ids" in service ? ["--discover"] : []),
      "--json",
    ],
    secret === "" ? undefined : secret,
  );
  if (!isDone(added, "provider-add")) return { ok: false, why: whyNot(added) };
  if ("model" in service) {
    const named = await run(["models", "add", model, "--provider", id, "--json"]);
    if (!isDone(named, "add") && !/already/iu.test(named)) return { ok: false, why: whyNot(named) };
  }
  return { ok: true, id, model };
}

/**
 * Gives a server that is saved already another key, once it took it. Its name, headers, models and all else stay. `why` alone: the same
 * question again.
 */
export async function giveKey(
  id: string,
  key: string,
  host: OwnServiceHost,
): Promise<SavedService> {
  const { askAddedProvider } = await import("../../models-registry-command.js");
  const { whyNot: whyRefused } = await import("../../connect-address-command.js");
  const fileProvider = loadCustomProviders(host.env).find(
    (entry) => entry.id.toLowerCase() === id.toLowerCase() && entry.source === undefined,
  );
  if (fileProvider !== undefined) {
    return {
      ok: false,
      why:
        fileProvider.keyless === true
          ? `${fileProvider.id} is configured as keyless in providers.json. Edit it there.`
          : `Its key is in the variable ${fileProvider.apiKeyEnv} (providers.json). Change it there.`,
    };
  }
  const server = loadModelRegistry({
    env: host.env,
    ...(host.cwd !== undefined ? { projectRoot: host.cwd } : {}),
  }).providers.find((provider) => provider.id === id);
  if (server === undefined) return { ok: false, why: "It is not there any more." };
  const name = addressName(server.baseUrl);
  const { auth } = server;
  if (auth !== undefined && "env" in auth)
    return { ok: false, why: `Its key is in the variable ${auth.env}. Change it there.` };
  const secret = pastedApiKey(key);
  if (secret === "" && auth !== undefined && "credential" in auth)
    return { ok: false, why: "Paste the new key first." };
  const io = {
    env: host.env,
    ...(host.cwd !== undefined ? { cwd: host.cwd } : {}),
    ...(host.fetch !== undefined ? { fetch: host.fetch } : {}),
  };
  const answer = await askAddedProvider(id, io, secret);
  if (!answer.ok) {
    if ("notAsked" in answer) return { ok: false, why: answer.notAsked };
    // Only a key that was tested takes the place of the one before.
    const why = gaveNoList(answer)
      ? `${name} does not say which models it has, so another key cannot be tested here. Nothing was changed. /login and its address connects it again with another key.`
      : whyRefused(name, secret, answer);
    return { ok: false, why };
  }
  const { RedactedSecret } = await import("../../connect/redacted-secret.js");
  const { OmegaProviderStore } = await import("../../providers/provider-store.js");
  const store = new OmegaProviderStore({ env: host.env });
  const material = { kind: "api-key" as const, secret: new RedactedSecret(secret, `${id}-api-key`) };
  const isReplaced =
    auth !== undefined && "credential" in auth
      ? (await store.replaceSecret(auth.credential, material)) !== undefined
      : secret === "";
  if (isReplaced) return { ok: true, id, model: server.defaultModel ?? "" };
  // It had no key in Omega's store until now.
  const said = await runModelRegistryArgv(
    [
      "providers",
      "add",
      server.kind === "anthropic" ? "--anthropic-compatible" : "--openai-compatible",
      server.baseUrl,
      "--id",
      id,
      "--replace",
      "--key-stdin",
      ...(server.label !== undefined ? ["--label", server.label] : []),
      ...(server.defaultModel !== undefined ? ["--default-model", server.defaultModel] : []),
      ...Object.entries(server.headers ?? {}).flatMap(([header, value]) => [
        "--header",
        `${header}=${typeof value === "string" ? value : `env:${value.env}`}`,
      ]),
      "--json",
    ],
    { ...io, stdin: secret },
  );
  return isDone(said, "provider-add")
    ? { ok: true, id, model: server.defaultModel ?? "" }
    : { ok: false, why: whyNot(said) };
}

/** Saves the name of a model for a service that was saved without one. */
export async function saveModelOf(
  id: string,
  model: string,
  host: OwnServiceHost,
): Promise<SavedService> {
  const said = await runModelRegistryArgv(["models", "add", model, "--provider", id, "--json"], {
    env: host.env,
    ...(host.cwd !== undefined ? { cwd: host.cwd } : {}),
  });
  return isDone(said, "add") || /already/iu.test(said)
    ? { ok: true, id, model }
    : { ok: false, why: whyNot(said) };
}

function isDone(printed: string, action: string): boolean {
  return printed.split("\n").some((line) => {
    if (!line.startsWith("{")) return false;
    try {
      const receipt = ownField(JSON.parse(line), "modelRegistry");
      return ownField(receipt, "action") === action && ownField(receipt, "ok") === true;
    } catch {
      return false;
    }
  });
}

const whyNot = (printed: string): string => {
  const line = printed.split("\n").find((text) => text.trim() !== "" && !text.startsWith("{"));
  return `It could not be saved. ${line?.trim() ?? ""}`.trim();
};
