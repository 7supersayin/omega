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

/** Whether the server has the path that a chat of this kind needs. Undefined when it did not answer. */
async function hasPath(
  kind: EndpointKind,
  { baseUrl, key, headers }: AskedAddress,
  io: AskIo,
): Promise<boolean | undefined> {
  try {
    const answer = await (io.fetch ?? fetch)(chatUrl(kind, baseUrl), {
      method: "POST",
      redirect: "manual",
      headers: { "content-type": "application/json", ...headersFor(kind, key, headers) },
      body: "{}",
      signal: AbortSignal.timeout(io.timeoutMs ?? PATH_ANSWER_MS),
    });
    await answer.body?.cancel().catch(() => undefined);
    return ![404, 405, 501].includes(answer.status);
  } catch {
    return undefined;
  }
}

/** How a server is talked to. The way of OpenAI, unless it surely has no path for that and has the one of Anthropic. */
export async function kindOf(at: AskedAddress, io: AskIo): Promise<EndpointKind> {
  if (at.kind !== undefined) return at.kind;
  if (companyKeyRefusal(io.env, at.id, { address: at.baseUrl, added: true }) !== undefined)
    return "openai-compatible";
  if ((await hasPath("openai-compatible", at, io)) !== false) return "openai-compatible";
  return (await hasPath("anthropic", at, io)) === true ? "anthropic" : "openai-compatible";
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
  if (at.kind !== undefined) return first;
  if (first.ok) return { ...first, kind: await kindOf(at, io) };
  // One that speaks only the way of Anthropic does not know a bearer token, or has its list at another path. Any other end of the first
  // request is the answer: after a redirect that is not followed, the key goes nowhere a second time.
  const status = statusOf(first);
  const mayBeAnthropic =
    (isKeyRefusal(status) && at.key !== "") || status === 404 || status === 405;
  if (!mayBeAnthropic) return first;
  const second = await listOf("anthropic", at, io);
  return second.ok && (await hasPath("anthropic", at, io)) === true ? second : first;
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
  let silent: FoundServer | undefined;
  for (const baseUrl of placesOf(url)) {
    const answer = await askAddress({ ...at, baseUrl }, io);
    if (answer.ok && answer.models.some((model) => model.hidden !== true))
      return { baseUrl, answer };
    if (
      !answer.ok &&
      (answer.refused === true ||
        answer.isUnreachable === true ||
        isKeyRefusal(statusOf(answer)) ||
        statusOf(answer) === 429 ||
        (statusOf(answer) ?? 0) >= 500)
    )
      return { baseUrl, answer };
    silent ??= { baseUrl, answer };
  }
  const { baseUrl, answer } = silent!;
  return { baseUrl, answer, hasNoList: { kind: await kindOf({ ...at, baseUrl }, io) } };
}
