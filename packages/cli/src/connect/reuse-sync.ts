import { createHash } from "node:crypto";
import path from "node:path";
import {
  CODEX_LAST_REFRESH_META,
  readClaudeCodeCredential,
  readCodexCredential,
  type ForeignCredentialResult
} from "./foreign-readers.js";
import { asNewSignIn } from "./shared-renewal.js";
import type { ConnectConfig, ConnectCredential, ConnectVendor, OmegaConnectStore } from "./store.js";

/** Non-secret marker for the last foreign credential Omega observed. */
export const REUSE_SOURCE_FINGERPRINT_META = "reuseSourceFingerprint";

export interface SynchronizeReusedCredentialOptions {
  readonly vendor: ConnectVendor;
  readonly config: ConnectConfig;
  readonly store: OmegaConnectStore;
  /** An explicit environment with no home disables the default foreign-store probe (useful for isolated callers/tests). */
  readonly env?: NodeJS.ProcessEnv;
  /** Test seam; production startup uses the vendor's read-only foreign reader. */
  readonly readForeignCredential?: () => Promise<ForeignCredentialResult>;
}

/**
 * Refresh a reused credential from the foreign store that owns it. This is deliberately fail-soft:
 * foreign read/parse failures keep the stored copy; an unknown guarded commit returns no credential.
 */
export async function synchronizeReusedCredential(
  options: SynchronizeReusedCredentialOptions
): Promise<ConnectCredential | undefined> {
  let stored = options.config.credentials[options.vendor]; let observedConfig = options.config;
  if (!isSynchronizable(stored, options.config.tosAcknowledged)) {
    return stored;
  }

  let result: ForeignCredentialResult;
  try {
    result = options.readForeignCredential
      ? await options.readForeignCredential()
      : await readForeignCredential(options.vendor, options.env);
  } catch {
    return stored;
  }

  // Reading the foreign file is asynchronous. Honor a credential change that completed while it was
  // in flight so an automatic sync cannot overwrite a manual key or an Omega-native OAuth login.
  try {
    const currentConfig = await options.store.load();
    const current = currentConfig.credentials[options.vendor];
    if (!isSynchronizable(current, currentConfig.tosAcknowledged)) {
      return current;
    }
    stored = current; observedConfig = currentConfig;
  } catch {
    return undefined;
  }

  const foreign = result.credential;
  if (
    !result.ok ||
    foreign === undefined ||
    foreign.vendor !== options.vendor ||
    foreign.authMode !== "oauth" ||
    foreign.source !== "reuse"
  ) {
    return stored;
  }

  const foreignFingerprint = credentialFingerprint(foreign);
  const storedFingerprint = credentialFingerprint(stored);
  const observedForeignFingerprint = stored.meta?.[REUSE_SOURCE_FINGERPRINT_META];

  // A copied older auth.json must not roll back a foreign credential Omega already observed.
  if (foreignRecordIsOlder(stored, foreign)) {
    return stored;
  }

  // Equal credentials need no disk churn. The in-memory marker is still useful if Omega refreshes
  // its own copy later in this process: that refresh will persist the marker with the rotated token.
  if (foreignFingerprint === storedFingerprint || foreignFingerprint === observedForeignFingerprint) {
    return withObservedSourceMetadata(stored, foreign, foreignFingerprint);
  }

  // Nothing says that the other tool is still signed in to the same account, so this is a new sign-in: a window that
  // is already open keeps its own and does not take this token for a renewal of it.
  const synchronized = asNewSignIn(withSourceMetadata(stored, foreign, foreignFingerprint));
  try {
    const committed = await options.store.setCredential(synchronized, observedConfig); return !committed.tosAcknowledged && committed.credentials[options.vendor]?.authMode === "oauth" ? undefined : committed.credentials[options.vendor];
  } catch {
    return undefined; // Unknown guarded-commit state: never serve the uncommitted foreign generation.
  }
  // The guarded result above is authoritative, including a concurrent login or logout.
}

function isSynchronizable(
  credential: ConnectCredential | undefined,
  tosAcknowledged: boolean
): credential is ConnectCredential {
  return (
    tosAcknowledged &&
    credential?.source === "reuse" &&
    credential.authMode === "oauth" &&
    (credential.vendor === "openai" || credential.vendor === "anthropic")
  );
}

async function readForeignCredential(
  vendor: ConnectVendor,
  env: NodeJS.ProcessEnv | undefined
): Promise<ForeignCredentialResult> {
  if (env === undefined) {
    return vendor === "openai" ? await readCodexCredential() : await readClaudeCodeCredential();
  }

  const home = env.HOME?.trim() || env.USERPROFILE?.trim();
  if (vendor === "openai") {
    const codexHome = env.CODEX_HOME?.trim();
    if (!codexHome && !home) {
      return { ok: false, reason: "No Codex credential location is available in this environment." };
    }
    const authDirectory = codexHome || path.join(home!, ".codex");
    return await readCodexCredential({ authPath: path.join(authDirectory, "auth.json") });
  }
  if (!home && !env.CLAUDE_CONFIG_DIR?.trim()) {
    return { ok: false, reason: "No Claude Code credential location is available in this environment." };
  }
  return await readClaudeCodeCredential({ env });
}

function withObservedSourceMetadata(
  stored: ConnectCredential,
  foreign: ConnectCredential,
  fingerprint: string
): ConnectCredential {
  return {
    ...stored,
    meta: {
      ...(stored.meta ?? {}),
      ...(foreign.meta ?? {}),
      [REUSE_SOURCE_FINGERPRINT_META]: fingerprint
    }
  };
}

function withSourceMetadata(
  stored: ConnectCredential,
  foreign: ConnectCredential,
  fingerprint: string
): ConnectCredential {
  const {
    chatgptAccountId: _storedAccountId,
    [CODEX_LAST_REFRESH_META]: _storedRefreshTime,
    [REUSE_SOURCE_FINGERPRINT_META]: _storedFingerprint,
    ...omegaMetadata
  } = stored.meta ?? {};
  return {
    ...foreign,
    source: "reuse",
    meta: {
      ...omegaMetadata,
      ...(foreign.meta ?? {}),
      [REUSE_SOURCE_FINGERPRINT_META]: fingerprint
    }
  };
}

function credentialFingerprint(credential: ConnectCredential): string {
  const hash = createHash("sha256");
  hash.update("omega-connect-reuse/v1\0");
  hash.update(credential.vendor);
  hash.update("\0");
  hash.update(credential.authMode);
  hash.update("\0");
  hash.update(credential.secret.reveal());
  hash.update("\0");
  if (credential.refreshToken !== undefined) {
    hash.update(credential.refreshToken.reveal());
  }
  return `sha256:${hash.digest("hex")}`;
}

function foreignRecordIsOlder(stored: ConnectCredential, foreign: ConnectCredential): boolean {
  const storedTime = Date.parse(stored.meta?.[CODEX_LAST_REFRESH_META] ?? "");
  const foreignTime = Date.parse(foreign.meta?.[CODEX_LAST_REFRESH_META] ?? "");
  if (!Number.isFinite(storedTime)) {
    return false;
  }
  // Once Omega has ordered the source, an unparseable/missing foreign timestamp cannot prove that a
  // different token advances it. Keep the last-known-good copy instead of permitting a rollback.
  return !Number.isFinite(foreignTime) || foreignTime < storedTime;
}

import { loadModelRegistry } from "./model-registry-overlay.js";
import {
  discoverLocalToolProxies,
  type FoundToolProxies,
  type ProxyTool,
  type ProxyWayOut,
  type ToolProxy
} from "./proxy-discover.js";

/** The tool whose sign-in `--reuse` takes for a vendor. */
export const reusedTool = (vendor: string): ProxyTool | undefined =>
  vendor === "anthropic" ? "claude-code" : vendor === "openai" || vendor === "openai-chatgpt" ? "codex" : undefined;

/** What `tool` is set up with in place of a sign-in: a proxy, or an address that cannot be used. Its sign-in, if there is one, is then not in use. */
export function reusableProxy(
  tool: ProxyTool,
  env: NodeJS.ProcessEnv
): { readonly proxy?: ToolProxy; readonly unusable?: FoundToolProxies["unusable"][number] } {
  const { proxies, unusable } = discoverLocalToolProxies(env);
  const proxy = proxies.find((one) => one.tool === tool);
  const problem = unusable.find((one) => one.tool === tool);
  return { ...(proxy !== undefined ? { proxy } : {}), ...(problem !== undefined ? { unusable: problem } : {}) };
}

/**
 * The proxy to name when the saved sign-in of `vendor` is refused or used up: one that is connected already, on this computer or in the
 * settings of the tool, else the one in those settings. Another tool's proxy counts when it offers models of this vendor.
 */
export function proxyInsteadOf(vendor: ConnectVendor, env: NodeJS.ProcessEnv): ProxyWayOut | undefined {
  const tool = reusedTool(vendor);
  if (tool === undefined) return undefined;
  const isOfVendor = (model: string): boolean => (tool === "codex" ? /^(?:gpt|o\d)/iu : /^claude/iu).test(model);
  const { proxies } = discoverLocalToolProxies(env);
  const proxy = proxies.find((one) => one.tool === tool) ?? proxies.find((one) => one.models.some(isOfVendor));
  const registry = loadModelRegistry({ env });
  for (const { id, baseUrl, layer, defaultModel } of registry.providers) {
    // A file in the project folder may be anybody's: it never says where to go.
    if (layer !== "global" || !URL.canParse(baseUrl)) continue;
    const { host, hostname } = new URL(baseUrl);
    const models = registry.models.filter((model) => model.provider === id && model.hidden !== true).map((model) => model.id);
    const model = models.find((name) => name === defaultModel && isOfVendor(name)) ?? models.find(isOfVendor);
    if (model !== undefined && (host === proxy?.host || /^(?:localhost|127\.|\[::1\])/u.test(hostname)))
      return { host, connected: `${id}/${model}` };
  }
  if (proxy === undefined) return undefined;
  const { pathname } = new URL(proxy.baseUrl);
  return { host: proxy.host, tool: proxy.tool, ...(/^\/(?:v1)?$/u.test(pathname) ? { address: proxy.baseUrl } : {}) };
}
