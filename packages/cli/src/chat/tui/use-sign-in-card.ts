import { useCallback, useMemo, useRef, useState } from "react";
import type { PasteAgain, SignInCard } from "../../connect/sign-in-card.js";

/** The card of a sign-in, as the controller drives it. */
export interface TuiSignInCard extends SignInCard {
  /** What the person pastes; empty once `signal` stops the sign-in. It is a secret: nothing shows, keeps or hands it on. */
  readonly askCode: (signal: AbortSignal | undefined) => Promise<string>;
}

/** What stands on the card now. */
export type SignInCardView =
  | { readonly kind: "link"; readonly name: string; readonly page: string }
  | {
      readonly kind: "code";
      readonly name: string;
      readonly userCode: string;
      /** The page with the code in it, where there is one, and the short one to type. */
      readonly page: string;
      readonly typed: string;
      readonly until: number;
    }
  | {
      readonly kind: "paste";
      readonly name: string;
      readonly page: string;
      readonly again?: PasteAgain;
      /** Something was pasted, and the company is asked. */
      readonly isChecked: boolean;
      /** How often it was asked for: the field begins anew each time. */
      readonly asked: number;
    }
  | {
      readonly kind: "key";
      readonly name: string;
      readonly goesTo: string;
      readonly note?: string;
      /** It was pasted on the card with the code already. */
      readonly given?: string;
      readonly refused?: string;
      readonly isChecked: boolean;
      readonly asked: number;
    };

export interface SignInCardControl {
  readonly view: SignInCardView | undefined;
  /** The page of the sign-in that waits in a browser here. No card covers the chat for it. */
  readonly browser:
    | {
        readonly name: string;
        readonly page: string;
        readonly isOpened: boolean;
        /** What became of the last thing that the person asked for, such as "Copied." */
        readonly note?: string;
      }
    | undefined;
  /** Nobody can be reached: when the sign-in tries again by itself. */
  readonly nextTryAt: number | undefined;
  /** Says it in the rows above the message box, so that nothing of it stays in the chat. */
  readonly sayOfPage: (note: string) => void;
  /** Shows the whole link of it by itself, until {@link hideLink}. */
  readonly showLink: () => void;
  readonly hideLink: () => void;
  /** The card for one sign-in, by the name of the account. */
  readonly cardFor: (name: string) => TuiSignInCard;
  /** Asks for a key in the place of a sign-in in the browser. */
  readonly askKey: (ask: {
    readonly name: string;
    readonly goesTo: string;
    readonly note?: string;
    readonly given?: string;
  }) => void;
  /** The key is being checked, or was refused with this sentence. */
  readonly keyIsChecked: () => void;
  readonly keyRefused: (why: string) => void;
  /** What was pasted into the field for a code. */
  readonly paste: (text: string) => void;
  readonly close: () => void;
}

/** The card of the sign-in that waits: a code for another device, a field for the code that a browser elsewhere ended on, or for a key. */
export function useSignInCard(now: () => number = Date.now): SignInCardControl {
  const [view, setView] = useState<SignInCardView | undefined>(undefined);
  const [browser, setBrowser] = useState<SignInCardControl["browser"]>(undefined);
  const [nextTryAt, setNextTryAt] = useState<number | undefined>(undefined);
  const answer = useRef<((text: string) => void) | undefined>(undefined);
  const close = useCallback((): void => {
    answer.current?.("");
    answer.current = undefined;
    setView(undefined);
    setBrowser(undefined);
    setNextTryAt(undefined);
  }, []);
  const showLink = useCallback((): void => {
    if (browser !== undefined) setView({ kind: "link", name: browser.name, page: browser.page });
  }, [browser]);
  const sayOfPage = useCallback(
    (note: string): void => setBrowser((page) => (page === undefined ? page : { ...page, note })),
    [],
  );
  const hideLink = useCallback(
    (): void => setView((shown) => (shown?.kind === "link" ? undefined : shown)),
    [],
  );
  const cardFor = useCallback(
    (name: string): TuiSignInCard => ({
      browser: (page, isOpened) => setBrowser({ name, page, isOpened }),
      offline: setNextTryAt,
      page: (page) => setView({ kind: "paste", name, page, isChecked: false, asked: 0 }),
      again: (again) =>
        setView((shown) =>
          shown?.kind === "paste"
            ? { ...shown, again, isChecked: false, asked: shown.asked + 1 }
            : shown,
        ),
      code: ({ userCode, verificationUri, verificationUriComplete, expiresIn }) =>
        setView({
          kind: "code",
          name,
          userCode,
          page: verificationUriComplete ?? verificationUri,
          typed: verificationUri,
          until: now() + expiresIn * 1_000,
        }),
      askCode: async (signal) =>
        await new Promise<string>((resolve) => {
          if (signal?.aborted === true) return resolve("");
          const stop = (): void => resolve("");
          signal?.addEventListener("abort", stop, { once: true });
          answer.current = (text) => {
            signal?.removeEventListener("abort", stop);
            answer.current = undefined;
            resolve(text);
          };
        }),
    }),
    [now],
  );
  const paste = useCallback((text: string): void => {
    if (answer.current === undefined) return;
    setView((shown) => (shown?.kind === "paste" ? { ...shown, isChecked: true } : shown));
    answer.current(text);
  }, []);
  const askKey = useCallback<SignInCardControl["askKey"]>(
    (ask) => setView({ kind: "key", ...ask, isChecked: false, asked: 0 }),
    [],
  );
  const keyIsChecked = useCallback(
    (): void => setView((shown) => (shown?.kind === "key" ? { ...shown, isChecked: true } : shown)),
    [],
  );
  const keyRefused = useCallback(
    (refused: string): void =>
      setView((shown) =>
        shown?.kind === "key"
          ? { ...shown, refused, isChecked: false, asked: shown.asked + 1 }
          : shown,
      ),
    [],
  );
  return useMemo(
    () => ({
      view,
      browser,
      nextTryAt,
      sayOfPage,
      showLink,
      hideLink,
      cardFor,
      askKey,
      keyIsChecked,
      keyRefused,
      paste,
      close,
    }),
    [
      view,
      browser,
      nextTryAt,
      sayOfPage,
      showLink,
      hideLink,
      cardFor,
      askKey,
      keyIsChecked,
      keyRefused,
      paste,
      close,
    ],
  );
}
