import {
  checkManagedLoginPolicy,
  checkManagedProviderHasPermittedModel,
  inferActiveManagedLoginMethod,
  loadManagedSettings,
} from "../chat/managed-settings.js";
import { vendorForBackend } from "../connect/vendor-metadata.js";
import {
  type AuthProviderId,
  loadAuthKeyring,
  normalizeProviderId,
  type StoredProviderCredential,
} from "./keyring.js";

function managedLoginKindForStoredAuthMethod(
  provider: AuthProviderId,
  authMethod: StoredProviderCredential["authMethod"],
): string {
  if (provider === "future-agi") return "gateway";
  if (authMethod === "oauth_pkce") return "oauth-browser";
  if (authMethod === "oauth_device") return "oauth-device";
  return "api-key";
}

/**
 * Shared managed-policy check for provider switches (`omega auth switch` and the TUI `/auth` panel).
 * Checks fail-closed state, passes the stored credential's login method into `checkManagedLoginPolicy`,
 * and refuses on `models` only when the target vendor has no permitted model.
 */
export function checkManagedProviderSwitchPolicy(
  target: string,
  env: NodeJS.ProcessEnv | undefined,
): string | undefined {
  const effectiveEnv = env ?? process.env;
  const loaded = loadManagedSettings(effectiveEnv);
  if (loaded.failClosed === true) {
    return `Provider switch blocked: managed settings failed closed (${loaded.errors.join("; ") || "malformed admin file"}).`;
  }
  const normalizedTarget = normalizeProviderId(target);
  const effectiveTarget = normalizedTarget ?? target;
  const storedCred =
    normalizedTarget !== undefined
      ? loadAuthKeyring(effectiveEnv).providers[normalizedTarget]
      : undefined;
  const connectAuthKind =
    storedCred !== undefined && normalizedTarget !== undefined
      ? managedLoginKindForStoredAuthMethod(normalizedTarget, storedCred.authMethod)
      : undefined;
  const method = inferActiveManagedLoginMethod({
    backend: effectiveTarget,
    env: effectiveEnv,
    ...(connectAuthKind !== undefined ? { connectAuthKind } : {}),
  });
  const orgId = effectiveEnv.OMEGA_ORG_ID?.trim();
  const loginCheck = checkManagedLoginPolicy(loaded.settings, {
    ...(method !== undefined ? { method } : {}),
    provider: effectiveTarget,
    ...(orgId !== undefined && orgId.length > 0 ? { orgId } : {}),
  });
  if (!loginCheck.allowed) return loginCheck.reason;
  const vendor = vendorForBackend(effectiveTarget);
  if (vendor !== undefined) {
    const modelCheck = checkManagedProviderHasPermittedModel(loaded.settings, vendor);
    if (!modelCheck.allowed) return modelCheck.reason;
  }
  return undefined;
}
