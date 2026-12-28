import { resolveOAuthFlowVariant } from "../../connect/oauth-flow.js";
import { CONNECT_OAUTH_PROVIDERS, hasUsableOAuthClient } from "../../connect/providers.js";
import type { ConnectVendor } from "../../connect/store.js";
import type { PendingLoginInfo } from "./pending-login.js";

/**
 * How long the chat TUI's browser login waits for the provider's callback: the flow's own default, named
 * here so the timeout line can say how long it waited.
 */
export const OAUTH_BROWSER_LOGIN_TIMEOUT_MS = 300_000;

/**
 * What the waiting status line says about a vendor's login: its display name and whether it finishes with a
 * browser callback to this machine or a code approved on another device (GitHub Copilot and xAI by default,
 * and every vendor over SSH, in CI or in a container). The same decision `loginViaOAuth` makes.
 */
export function oauthLoginWaitInfo(
  vendor: ConnectVendor,
  env: NodeJS.ProcessEnv,
  isElsewhere = false,
): PendingLoginInfo {
  const provider = CONNECT_OAUTH_PROVIDERS[vendor];
  if (provider === undefined) {
    return { vendor, label: vendor, flow: "browser" };
  }
  const variant = resolveOAuthFlowVariant(provider, { env, forceDevice: isElsewhere });
  return {
    vendor,
    label: provider.label ?? vendor,
    flow: variant === "device-code" ? "device" : variant === "code-paste" ? "code" : "browser",
  };
}

/**
 * Whether a login for `vendor` can wait at all in the chat TUI: only a browser or device sign-in does, so
 * no waiting status may be shown for any other. An API-key-only provider is refused before a listener
 * opens. A login that asks for a pasted code (Claude Pro/Max and the other code-paste providers over
 * SSH, in CI or in a container) waits only where the code can be pasted ({@link oauthLoginTakesCode}).
 */
export function oauthLoginCanWait(
  vendor: ConnectVendor,
  env: NodeJS.ProcessEnv,
  isElsewhere = false,
): boolean {
  const provider = CONNECT_OAUTH_PROVIDERS[vendor];
  if (provider === undefined) return false;
  return resolveOAuthFlowVariant(provider, { env, forceDevice: isElsewhere }) !== "code-paste";
}

/**
 * Whether the browser of this login is on another computer, so that its code or its last address has to be pasted here. Not where
 * Omega has no client ID: that sign-in ends before a code, and asks for a key in the place of it. `isElsewhere`: the person said so.
 */
export function oauthLoginTakesCode(
  vendor: ConnectVendor,
  env: NodeJS.ProcessEnv,
  isElsewhere = false,
): boolean {
  const provider = CONNECT_OAUTH_PROVIDERS[vendor];
  if (provider === undefined || !hasUsableOAuthClient(vendor, { env })) return false;
  return resolveOAuthFlowVariant(provider, { env, forceDevice: isElsewhere }) === "code-paste";
}
