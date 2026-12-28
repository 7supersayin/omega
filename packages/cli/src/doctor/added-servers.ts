/**
 * What `omega doctor` and `/doctor` say about the model servers that the person added with their address (a proxy such as CLIProxyAPI or
 * LiteLLM, vLLM, a gateway), and about OPENAI_BASE_URL and ANTHROPIC_BASE_URL. The first look only reads files. The second one asks each
 * server for its models: that costs nothing, and the key goes only to the server it was saved for.
 */
import { loadCustomProviders } from "../chat/custom-providers.js";
import { saidOfAdded } from "../connect-address-command.js";
import { askAddress, isKeyRefusal, silenceOf, statusOf } from "../connect/ask-address.js";
import { loadModelRegistry } from "../connect/model-registry-overlay.js";
import { overlayProviderInactiveReason } from "../connect/model-registry-providers.js";
import { addressFor, isVendorAddress, usesOwnAddress } from "../connect/own-address.js";
import { shownAddress } from "../connect/service-address.js";
import type { ConnectVendor } from "../connect/store.js";
import { CONNECT_VENDORS, vendorEnvApiKey } from "../connect/vendor-metadata.js";
import { askAddedProvider } from "../models-registry-command.js";
import { wordToCopy } from "../copy-line.js";
import { ownField } from "../own-fields.js";
import type { VendorApiKeyVerification } from "../providers/live-key-check.js";
import type { DoctorChatConfig, DoctorCheckResult } from "./checks.js";

/** The server that new chats use, or the only one: without it nobody answers. */
export const DOCTOR_MODEL_SERVER_ID = "model-server";
export const DOCTOR_ADDED_SERVER_ID = "added-server";

/** A person waits for `/doctor`. */
const ANSWER_MS = 4_000;

export interface AddedServer {
  readonly id: string;
  /** Its host: how a person knows it. */
  readonly name: string;
  /** As it may be shown. */
  readonly address: string;
  /** Why it cannot be used, before anybody asked it. */
  readonly unusable?: string;
  /** From models.json, where it can be asked by its name. */
  readonly isAskable: boolean;
}

const hostOf = (address: string | undefined): string =>
  address !== undefined && URL.canParse(address) ? new URL(address).host : "";

/** Every server that was added. `accounts`: the ids in the file of saved keys, undefined when it could not be read. */
export function addedServers(
  env: NodeJS.ProcessEnv,
  workspaceRoot: string,
  accounts?: ReadonlySet<string>,
): readonly AddedServer[] {
  const registry = loadModelRegistry({ env, projectRoot: workspaceRoot });
  const own = registry.providers.map((provider): AddedServer => {
    const { id, baseUrl, auth } = provider;
    const lacksKey =
      auth !== undefined && "env" in auth && !env[auth.env]?.trim()
        ? `$${auth.env} is not set`
        : auth !== undefined && "credential" in auth && accounts?.has(auth.credential) === false
          ? "its key is not saved any more"
          : undefined;
    const unusable = overlayProviderInactiveReason(provider, registry, env) ?? lacksKey;
    return {
      id,
      name: hostOf(baseUrl),
      address: shownAddress(baseUrl),
      isAskable: true,
      ...(unusable !== undefined ? { unusable } : {}),
    };
  });
  const listed = loadCustomProviders(env)
    .filter(({ source }) => source === undefined)
    .map(
      ({ id, baseUrl, apiKeyEnv }): AddedServer => ({
        id,
        name: hostOf(baseUrl) || id,
        address: shownAddress(baseUrl ?? ""),
        isAskable: false,
        ...(env[apiKeyEnv]?.trim() ? {} : { unusable: `$${apiKeyEnv} is not set` }),
      }),
    );
  return [...own, ...listed];
}

/** The account ids in providers.json, as it was read already. */
export function savedAccounts(parsed: unknown): ReadonlySet<string> | undefined {
  const accounts = parsed === undefined ? [] : ownField(parsed, "accounts");
  if (!Array.isArray(accounts)) return undefined;
  return new Set(
    accounts.flatMap((account) => {
      const id: unknown = ownField(account, "id");
      return typeof id === "string" ? [id] : [];
    }),
  );
}

const said = ({ id, name }: AddedServer): string => (id === name ? id : `${id} (${name})`);

/** The rows of the files alone: a server that can be used counts as connected, and one that new chats name is known. */
export function withAddedServers(
  rows: readonly DoctorCheckResult[],
  servers: readonly AddedServer[],
  config: DoctorChatConfig | undefined,
): readonly DoctorCheckResult[] {
  if (servers.length === 0) return rows;
  const usable = servers.filter(({ unusable }) => unusable === undefined);
  const chosen = config?.backend?.toLowerCase();
  return rows.map((row): DoctorCheckResult => {
    const { fixCommand: _, fix: __, ...rest } = row;
    if (row.id === "credentials" && row.measured === "none connected") {
      const [first] = usable;
      if (first === undefined) {
        const [broken] = servers;
        return { ...row, measured: `${said(broken!)} cannot be used: ${broken!.unusable}` };
      }
      return {
        ...rest,
        status: "ok",
        measured: `connected: ${usable.map(said).join(", ")}, not checked. Check it: omega provider check ${wordToCopy(first.id, "NAME")} --live`,
      };
    }
    if (row.id === "backend-vendor" && chosen !== undefined) {
      const server = servers.find(({ id }) => id.toLowerCase() === chosen);
      if (server === undefined) return row;
      return server.unusable === undefined
        ? { ...rest, status: "ok", measured: `${server.id} → ${server.address}` }
        : {
            ...row,
            status: "warn",
            measured: `${said(server)} cannot be used: ${server.unusable}`,
          };
    }
    if (
      row.id === "chat-backend" &&
      row.measured.startsWith("chat pinned") &&
      usable[0] !== undefined
    )
      return row.measured.includes("no AI is connected")
        ? {
            ...rest,
            measured: `chat pinned to the offline 'echo' model while ${said(usable[0])} is connected — replies are fake`,
            fixCommand: `omega chat --backend ${wordToCopy(usable[0].id, "NAME")}`,
          }
        : row;
    return row;
  });
}

/** Asks the servers now. `only`: the one that a chat runs on; else every one that can be used. */
export async function askedServers(
  rows: readonly DoctorCheckResult[],
  servers: readonly AddedServer[],
  {
    env,
    workspaceRoot,
    chosen,
    only,
    fetch,
  }: {
    readonly env: NodeJS.ProcessEnv;
    readonly workspaceRoot: string;
    /** What new chats use. */
    readonly chosen?: string | undefined;
    readonly only?: string | undefined;
    readonly fetch?: typeof globalThis.fetch | undefined;
  },
): Promise<readonly DoctorCheckResult[]> {
  if (env.OMEGA_OFFLINE === "1") return rows;
  const asked = servers.filter(
    ({ id, isAskable, unusable }) =>
      isAskable && unusable === undefined && (only === undefined || id === only.toLowerCase()),
  );
  const found = await Promise.all(
    asked.map(async (server): Promise<DoctorCheckResult> => {
      const answer = await askAddedProvider(server.id, {
        env,
        cwd: workspaceRoot,
        timeoutMs: ANSWER_MS,
        testsKey: true,
        ...(fetch !== undefined ? { fetch } : {}),
      });
      const { state, words } = saidOfAdded(server.name, answer);
      const isNeeded =
        only !== undefined || server.id === chosen?.toLowerCase() || servers.length === 1;
      return {
        id: isNeeded ? DOCTOR_MODEL_SERVER_ID : DOCTOR_ADDED_SERVER_ID,
        group: "model",
        label: server.id === server.name ? server.id : `model server ${server.id}`,
        status: state === "works" ? "ok" : state !== "answers" && isNeeded ? "fail" : "warn",
        measured: words,
        expected: "it answers, and accepts the key",
        ...(state === "refused"
          ? { fixCommand: `omega provider rotate ${wordToCopy(server.id, "NAME")}` }
          : {}),
        ...(state === "silent" ? { fixHint: "start it, or choose another model with /model" } : {}),
      };
    }),
  );
  const at = rows.findIndex(({ id }) => id === "credentials");
  const isTested = found.length > 0 && found.every(({ status }) => status === "ok");
  return rows.flatMap((row, index) => {
    if (index !== at) return [row];
    return [
      isTested && row.measured.startsWith("connected: ")
        ? { ...row, measured: `verified: ${asked.map(said).join(", ")}` }
        : row,
      ...found,
    ];
  });
}

/** What a server says that takes the place of a company (OPENAI_BASE_URL, ANTHROPIC_BASE_URL), asked with the key that a chat sends there. */
export type OwnAddressVerdict =
  | VendorApiKeyVerification
  | { readonly status: "misplaced"; readonly variable: string; readonly address: string };

/** The saved keys that are not tried, because a variable names another server than the company's and has no key beside it. */
export function keysThatStayHere(
  saved: Readonly<Partial<Record<ConnectVendor, { readonly authMode: string }>>>,
  env: NodeJS.ProcessEnv,
): readonly string[] {
  return CONNECT_VENDORS.filter(
    (vendor) =>
      saved[vendor]?.authMode === "apiKey" &&
      usesOwnAddress(vendor, env) &&
      vendorEnvApiKey(vendor, env) === undefined,
  ).map((vendor) => {
    const name = vendor === "anthropic" ? "ANTHROPIC" : "OPENAI";
    return `the saved ${vendor} key was not sent: ${name}_BASE_URL names ${hostOf(addressFor(vendor, env)) || "another server"}, and ${name}_API_KEY has no key for it`;
  });
}

export async function verifyAtOwnAddress(
  vendor: ConnectVendor,
  key: string,
  env: NodeJS.ProcessEnv,
  fetch?: typeof globalThis.fetch,
): Promise<OwnAddressVerdict | undefined> {
  const address = addressFor(vendor, env);
  if (!address || isVendorAddress(address) || env.OMEGA_OFFLINE === "1") return undefined;
  const kind = vendor === "anthropic" ? "anthropic" : "openai-compatible";
  const io = { env, timeoutMs: ANSWER_MS, ...(fetch !== undefined ? { fetch } : {}) };
  const ask = (baseUrl: string) =>
    askAddress({ id: vendor, baseUrl, key, kind, testsKey: true }, io);
  const baseUrl = address.replace(/\/+$/u, "");
  const answer = await ask(baseUrl);
  if (answer.ok) return { status: "verified", httpStatus: 200, url: answer.url };
  if (answer.refused === true) return { status: "unsupported", reason: answer.error };
  if (answer.isUnreachable === true)
    return { status: "offline", reason: silenceOf(hostOf(address), answer), url: answer.url };
  const status = statusOf(answer);
  if (status !== undefined && isKeyRefusal(status))
    return { status: "rejected", httpStatus: status, url: answer.url };
  if (status !== undefined && (status >= 500 || status === 429))
    return {
      status: "offline",
      reason: `${hostOf(address)} returned HTTP ${status}`,
      url: answer.url,
    };
  const whole = `${shownAddress(baseUrl)}/v1`;
  if (vendor === "openai" && !/\/v\d[^/]*$/u.test(shownAddress(baseUrl)) && (await ask(whole)).ok)
    return { status: "misplaced", variable: "OPENAI_BASE_URL", address: whole };
  const isChatUrl = answer.url.endsWith("/chat/completions") || answer.url.endsWith("/messages");
  return {
    status: "unsupported",
    reason: isChatUrl
      ? `${hostOf(address)} did not verify the key on its chat endpoint (HTTP ${status ?? "unknown"})`
      : `${hostOf(address)} does not say which models it has, so the key was not tested`,
  };
}
