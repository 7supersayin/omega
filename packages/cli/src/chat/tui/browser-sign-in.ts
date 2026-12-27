/**
 * A sign-in with an account in the browser, or with a code from another computer, for the full-screen chat (`/login`). The chat has one at a
 * time; the row above the message box says whose turn it is. It stood in live-controller.ts, word for word.
 */
import { defaultOpenBrowser } from "../../open-browser.js";
import type { OAuthLoginFailure } from "../../auth-command.js";
import { signInFailureLine } from "../../connect/sign-in-failure-words.js";
import {
  type ConnectVendor,
  isTosAcknowledgedForVendor,
  type OmegaConnectStore,
} from "../../connect/store.js";
import { safeTuiError } from "./error-safety.js";
import { createIdentifierSuffix } from "../../identifiers.js";
import {
  type createOAuthLoginGate,
  createTuiOAuthLoginIo,
  TERMS_DECLINED_LINE,
} from "./oauth-login-relay.js";
import {
  OAUTH_BROWSER_LOGIN_TIMEOUT_MS,
  oauthLoginCanWait,
  oauthLoginTakesCode,
  oauthLoginWaitInfo,
} from "./oauth-login-wait.js";
import { formatLoginTimedOutLine, LOGIN_STOPPED } from "./pending-login.js";
import type { ChatTuiController } from "./types.js";

export interface ChatOfSignIn {
  readonly env: NodeJS.ProcessEnv;
  readonly gate: ReturnType<typeof createOAuthLoginGate>;
  /** Where a sign-in is saved. */
  readonly store: () => OmegaConnectStore;
  readonly say: (id: string, text: string) => void;
  /** The account can be used now. The models that it has, where the company lists them for this very account. */
  readonly signedIn: (vendor: ConnectVendor) => Promise<readonly string[] | undefined>;
}

export function createBrowserSignIn(
  chat: ChatOfSignIn,
): NonNullable<ChatTuiController["loginOAuth"]> {
  const { env, gate } = chat;
  return async (vendor, hooks) => {
    const v = vendor.trim().toLowerCase() as ConnectVendor;
    const refusal = gate.begin(v);
    if (refusal !== undefined) {
      return { ok: false, reason: refusal };
    }
    const isElsewhere = hooks?.isElsewhere === true,
      waiting = oauthLoginWaitInfo(v, env, isElsewhere);
    const signal = gate.signal();
    let failure: OAuthLoginFailure | undefined;
    const store = chat.store();
    let relayed = 0;
    const onProceed = hooks?.onProceed;
    const onWaiting = hooks?.onWaiting,
      card = hooks?.card,
      takesCode = card !== undefined && oauthLoginTakesCode(v, env, isElsewhere);
    const login = createTuiOAuthLoginIo({
      vendor: v,
      hooks: {
        ...(hooks?.confirmTerms !== undefined ? { confirmTerms: hooks.confirmTerms } : {}),
        onProceed: () => {
          onProceed?.();
          try {
            if (takesCode || oauthLoginCanWait(v, env, isElsewhere)) onWaiting?.(waiting);
          } catch {
            /* the status line must never fail the login */
          }
        },
      },
      ...(takesCode ? { askCode: async () => await card!.askCode(signal) } : {}),
      emit: (line) => {
        // After a cancel or a timeout the TUI says what happened in one line of its own.
        if (
          signal?.aborted === true ||
          failure?.kind === "cancelled" ||
          failure?.kind === "timeout" ||
          failure?.words !== undefined
        ) {
          return;
        }
        relayed += 1;
        chat.say(`oauth-login-${createIdentifierSuffix()}-${relayed}`, line);
      },
    });
    const cancelledResult = () => ({ ok: false, cancelled: true, reason: LOGIN_STOPPED });
    try {
      // Acknowledged earlier for THIS vendor: no question will be asked, so the OAuth step starts now.
      if (isTosAcknowledgedForVendor(await store.load(), v)) {
        login.proceed();
      }
      // The opener is passed explicitly (the same default), so the browser step is this module's import.
      const { loginViaOAuth } = await import("../../auth-command.js");
      const code = await loginViaOAuth(
        store,
        v,
        { ...login.io, env, openBrowser: defaultOpenBrowser, signInCard: card },
        {
          ...(signal !== undefined ? { signal } : {}),
          ...(v === "vertex" ? { forceAdc: true } : {}),
          ...(isElsewhere ? { forceDevice: true } : {}),
          ...(waiting.flow === "browser" ? { timeoutMs: OAUTH_BROWSER_LOGIN_TIMEOUT_MS } : {}),
          onFailure: (reported) => {
            failure = reported;
          },
        },
      );
      if (code === 0) {
        const models = await chat.signedIn(v);
        return { ok: true, vendor: v, ...(models !== undefined ? { models } : {}) };
      }
      if (signal?.aborted === true || failure?.kind === "cancelled") {
        return cancelledResult();
      }
      if (login.declined()) {
        return { ok: false, declined: true, reason: TERMS_DECLINED_LINE };
      }
      if (failure?.kind === "timeout") {
        return {
          ok: false,
          timedOut: true,
          reason: formatLoginTimedOutLine(
            waiting,
            waiting.flow === "browser" ? OAUTH_BROWSER_LOGIN_TIMEOUT_MS : undefined,
          ),
        };
      }
      return {
        ok: false,
        reason:
          failure?.words !== undefined
            ? signInFailureLine(waiting.label, failure.words)
            : safeTuiError("TUI-AUTH-001", "Browser login"),
      };
    } catch {
      if (signal?.aborted === true) {
        return cancelledResult();
      }
      return { ok: false, reason: safeTuiError("TUI-AUTH-001", "Browser login") };
    } finally {
      gate.end();
    }
  };
}
