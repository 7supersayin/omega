/**
 * What a model server with an address of its own says about itself: which models it has, and how it is talked to. Most speak the way of
 * OpenAI (`/chat/completions`, the key as a bearer token). Some speak only the way of Anthropic (`/v1/messages`, the key in `x-api-key`).
 * Nothing here costs anything: the list of models is read, and an empty request, which no server can answer with a model, shows a path is there.
 */
import { ANTHROPIC_MESSAGES_VERSION } from "@omega/core";
import { companyKeyRefusal } from "../model-policy.js";
import { ownField } from "../own-fields.js";
import { mapOpenAIModels, readImportSource } from "./model-registry-import.js";
import type { OverlayModel } from "./model-registry-overlay.js";
import { normalizeAnthropicBaseUrl } from "./vendor-metadata.js";

export type EndpointKind = "openai-compatible" | "anthropic";

/** A person waits for the answer. */
const PATH_ANSWER_MS = 5_000;

export interface AskedAddress {
  /** The name it has, or would get, for the company's rules. */
  readonly id: string;
  readonly baseUrl: string;
  /** Empty for a server that needs none. */
  readonly key: string;
  readonly headers?: Readonly<Record<string, string>>;
  /** How it is talked to, where that is known. Otherwise it is found out. */
  readonly kind?: EndpointKind | undefined;
  /** The key itself is in question: a list alone, which everybody may read, is not enough. */
  readonly testsKey?: boolean;
}

export interface AskIo {
  readonly env: NodeJS.ProcessEnv;
  readonly fetch?: typeof fetch;
  readonly timeoutMs?: number;
}

export type AddressAnswer =
  | {
      readonly ok: true;
      readonly kind: EndpointKind;
      readonly url: string;
      readonly models: readonly OverlayModel[];
    }
  | {
      readonly ok: false;
      readonly url: string;
      readonly error: string;
      /** The server answered with this. */
      readonly status?: number;
      /** Nothing was sent: the company's rules do not allow it. */
      readonly refused?: true;
      readonly isUnreachable?: true;
      /** It has no list where it was asked. The refusal, if this is one, came from another path. */
      readonly hasNoList?: true;
      /** The way to talk to it that took the key all the same. */
      readonly takesChat?: EndpointKind;
    };

/** The key and what else goes with each request to such a server. The person's own headers win. */
export function headersFor(
  kind: EndpointKind,
  key: string,
  own: Readonly<Record<string, string>> = {},
): Record<string, string> {
  const credential: Record<string, string> =
    kind === "anthropic"
      ? {
          "anthropic-version": ANTHROPIC_MESSAGES_VERSION,
          ...(key === "" ? {} : { "x-api-key": key }),
        }
      : key === ""
        ? {}
        : { authorization: `Bearer ${key}` };
  return { ...credential, ...own };
}

/** Where the list of its models is. */
export const modelsUrl = (kind: EndpointKind, baseUrl: string): string =>
  kind === "anthropic" ? `${normalizeAnthropicBaseUrl(baseUrl)}/v1/models` : `${baseUrl}/models`;

const chatUrl = (kind: EndpointKind, baseUrl: string): string =>
  kind === "anthropic"
    ? `${normalizeAnthropicBaseUrl(baseUrl)}/v1/messages`
    : `${baseUrl}/chat/completions`;

/** What the path that a chat of this kind needs answers to an empty request. Undefined when nothing came. */
async function chatStatus(
  kind: EndpointKind,
  { baseUrl, key, headers }: AskedAddress,
  io: AskIo,
): Promise<number | undefined> {
  try {
    const answer = await (io.fetch ?? fetch)(chatUrl(kind, baseUrl), {
      method: "POST",
      redirect: "manual",
      headers: { "content-type": "application/json", ...headersFor(kind, key, headers) },
      body: "{}",
      signal: AbortSignal.timeout(io.timeoutMs ?? PATH_ANSWER_MS),
    });
    await answer.body?.cancel().catch(() => undefined);
    return answer.status;
  } catch {
    return undefined;
  }
}

/** Whether the chat path is there and accepted the key (2xx or an auth-accepted 400/422 payload error). */
const takesKey = (status: number | undefined): boolean =>
  status !== undefined && ((status >= 200 && status < 300) || status === 400 || status === 422);

/** No key of anybody: a server that refuses it, and not the key in question, has looked at the key. */
const NO_KEY = "omega-key-check-not-a-key";

/**
 * {@link chatStatus} as an answer about the key. Some proxies (CLIProxyAPI 7.0.0 to 7.2.120) let the key in and then answer an empty request
 * with a 5xx, because it names no model. There the same request with a key that cannot be right tells whether the key was looked at.
 */
async function keyStatus(
  kind: EndpointKind,
  at: AskedAddress,
  io: AskIo,
): Promise<number | undefined> {
  const status = await chatStatus(kind, at, io);
  if (status === undefined || status < 500 || at.key === "") return status;
  return isKeyRefusal(await chatStatus(kind, { ...at, key: NO_KEY }, io)) ? 400 : status;
}

interface Chat {
  readonly kind: EndpointKind;
  /** One of the paths took the key. */
  readonly works: boolean;
  /** No path took the key, and this one refused it (401/403). */
  readonly refusal?: Extract<AddressAnswer, { readonly ok: false }>;
  /** No path took the key; what the chat path answered (or unreachable). */
  readonly failed?: Extract<AddressAnswer, { readonly ok: false }>;
}

const refusalAt = (url: string, status: number) =>
  ({ ok: false, url, error: `the server answered HTTP ${status}`, status }) as const;

const unreachableAt = (url: string) =>
  ({ ok: false, url, error: "could not fetch it", isUnreachable: true as const }) as const;

/** The way of OpenAI, unless it surely has no path for that, or refuses the key there, and takes it the way of Anthropic. */
async function chatOf(at: AskedAddress, io: AskIo): Promise<Chat> {
  const usual = await keyStatus("openai-compatible", at, io);
  if (takesKey(usual)) return { kind: "openai-compatible", works: true };
  if (usual === undefined) {
    return {
      kind: "openai-compatible",
      works: false,
      failed: unreachableAt(chatUrl("openai-compatible", at.baseUrl)),
    };
  }
  const other = await keyStatus("anthropic", at, io);
  if (takesKey(other)) return { kind: "anthropic", works: true };
  const kind =
    (!isKeyRefusal(usual) && isKeyRefusal(other)) ||
    (usual === 404 && other !== undefined && other !== 404)
      ? "anthropic"
      : "openai-compatible";
  const status = kind === "anthropic" ? other : usual;
  const url = chatUrl(kind, at.baseUrl);
  if (status !== undefined && isKeyRefusal(status)) {
    return { kind, works: false, refusal: refusalAt(url, status) };
  }
  return {
    kind,
    works: false,
    failed: status !== undefined ? refusalAt(url, status) : unreachableAt(url),
  };
}

/** How a server is talked to. */
export async function kindOf(at: AskedAddress, io: AskIo): Promise<EndpointKind> {
  if (at.kind !== undefined) return at.kind;
  if (companyKeyRefusal(io.env, at.id, { address: at.baseUrl, added: true }) !== undefined)
    return "openai-compatible";
  return (await chatOf(at, io)).kind;
}

async function listOf(kind: EndpointKind, at: AskedAddress, io: AskIo): Promise<AddressAnswer> {
  const url = modelsUrl(kind, at.baseUrl);
  const read = await readImportSource(url, {
    ...(io.fetch !== undefined ? { fetch: io.fetch } : {}),
    ...(io.timeoutMs !== undefined ? { timeoutMs: io.timeoutMs } : {}),
    headers: headersFor(kind, at.key, at.headers),
    allowLoopbackHttp: true,
  });
  if (!read.ok) {
    return {
      ok: false,
      url,
      error: read.error,
      ...(statusOf(read) !== undefined ? { status: statusOf(read)! } : {}),
      ...(/^could not fetch it/u.test(read.error) ? { isUnreachable: true as const } : {}),
    };
  }
  const mapped = mapOpenAIModels(read.body, { provider: at.id });
  return mapped.ok
    ? { ok: true, kind, url, models: mapped.models }
    : { ok: false, url, error: mapped.error };
}

/** What the server answered with, if it answered: only as the answer itself says it. */
export function statusOf(answer: object): number | undefined {
  const status: unknown = ownField(answer, "status");
  return typeof status === "number" ? status : undefined;
}

export const isKeyRefusal = (status: number | undefined): boolean =>
  status === 401 || status === 403;

/** It answered, and neither refused the key nor has trouble: it only does not say which models it has. That tests no key. */
export function gaveNoList(answer: object): boolean {
  const status = statusOf(answer);
  return status !== undefined && status < 500 && status !== 429 && !isKeyRefusal(status);
}

/** Why nothing came: nobody is there, or the answer took too long. */
export const silenceOf = (name: string, { error }: { readonly error: string }): string =>
  error.includes("timed out") ? `${name} did not answer in time` : `Nothing answers at ${name}`;

/** Asks a server for its models. The key goes to that server and to no other, and only where the company's rules permit it. */
export async function askAddress(at: AskedAddress, io: AskIo): Promise<AddressAnswer> {
  const rule = companyKeyRefusal(io.env, at.id, { address: at.baseUrl, added: true });
  if (rule !== undefined)
    return {
      ok: false,
      url: modelsUrl(at.kind ?? "openai-compatible", at.baseUrl),
      error: rule,
      refused: true,
    };
  const first = await listOf(at.kind ?? "openai-compatible", at, io);
  if (at.kind !== undefined) {
    if (!first.ok) {
      if (at.testsKey === true && at.key !== "" && gaveNoList(first)) {
        const status = await keyStatus(at.kind, at, io);
        if (status !== undefined && isKeyRefusal(status))
          return refusalAt(chatUrl(at.kind, at.baseUrl), status);
      }
      return first;
    }
    if (at.testsKey !== true || at.key === "") return first;
    const status = await keyStatus(at.kind, at, io);
    if (takesKey(status)) return first;
    const url = chatUrl(at.kind, at.baseUrl);
    return status !== undefined ? refusalAt(url, status) : unreachableAt(url);
  }
  if (first.ok) {
    const { kind, works, refusal, failed } = await chatOf(at, io);
    if (refusal !== undefined) return refusal;
    if (at.testsKey === true && at.key !== "" && !works) return failed!;
    return { ...first, kind };
  }
  // One that speaks only the way of Anthropic does not know a bearer token, or has its list at another path. Any other end of the first
  // request is the answer: after a redirect that is not followed, the key goes nowhere a second time.
  const status = statusOf(first);
  const mayBeAnthropic =
    (isKeyRefusal(status) && at.key !== "") || status === 404 || status === 405;
  if (!mayBeAnthropic) return first;
  const second = await listOf("anthropic", at, io);
  if (second.ok) {
    const secondChat = await keyStatus("anthropic", at, io);
    if (takesKey(secondChat)) return second;
    if (secondChat !== undefined && isKeyRefusal(secondChat))
      return refusalAt(chatUrl("anthropic", at.baseUrl), secondChat);
  }
  if (isKeyRefusal(status)) return first;
  const { kind, works, refusal } = await chatOf(at, io);
  if (works) return { ...first, hasNoList: true, takesChat: kind };
  if (refusal !== undefined) return { ...refusal, hasNoList: true };
  return { ...(!second.ok && isKeyRefusal(statusOf(second)) ? second : first), hasNoList: true };
}

export interface FoundServer {
  readonly baseUrl: string;
  readonly answer: AddressAnswer;
  /** It answers, but does not say which models it has. `kind` is how it is talked to all the same. */
  readonly hasNoList?: { readonly kind: EndpointKind };
}

/** The addresses that can be meant: one without a path is tried with `/v1` first, where nearly every such server answers. */
function placesOf(url: string): readonly string[] {
  const path = new URL(url).pathname.replace(/\/+$/u, "");
  if (path === "") return [`${url}/v1`, url];
  return /\/v\d[^/]*$/u.test(path) ? [url] : [url, `${url}/v1`];
}

/** Looks for the server that is meant by an address somebody typed: where its list is, and how it is talked to. */
export async function findServer(at: AskedAddress, io: AskIo): Promise<FoundServer> {
  const url = at.baseUrl.replace(/\/+$/u, "");
  let withoutList: FoundServer | undefined;
  let refused: FoundServer | undefined;
  let silent: FoundServer | undefined;
  for (const baseUrl of placesOf(url)) {
    const answer = await askAddress({ ...at, baseUrl }, io);
    if (answer.ok && answer.models.some((model) => model.hidden !== true))
      return { baseUrl, answer };
    if (
      !answer.ok &&
      (answer.refused === true ||
        answer.isUnreachable === true ||
        (isKeyRefusal(statusOf(answer)) && answer.hasNoList !== true) ||
        statusOf(answer) === 429 ||
        (statusOf(answer) ?? 0) >= 500)
    )
      return { baseUrl, answer };
    if (!answer.ok && answer.takesChat !== undefined)
      withoutList ??= { baseUrl, answer, hasNoList: { kind: answer.takesChat } };
    else if (!answer.ok && isKeyRefusal(statusOf(answer))) refused ??= { baseUrl, answer };
    else silent ??= { baseUrl, answer };
  }
  const said = withoutList ?? refused;
  if (said !== undefined) return said;
  const { baseUrl, answer } = silent!;
  if (answer.ok) return { baseUrl, answer, hasNoList: { kind: answer.kind } };
  const { kind, refusal } = await chatOf({ ...at, baseUrl }, io);
  return refusal !== undefined
    ? { baseUrl, answer: refusal }
    : { baseUrl, answer, hasNoList: { kind } };
}
