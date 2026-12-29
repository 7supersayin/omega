import { Box, Text, useInput, useStdin, useStdout, type Key } from "ink";
import { useEffect, useMemo, useRef, useState } from "react";
import { useLiveState } from "../live-state.js"; import { useShownAt } from "../use-shown-at.js";
import type { WithTheme } from "../types.js";
import { carriesPasteMarker, sanitizeStrayPromptText } from "../terminal-input.js";
import type { ReusableLoginEntry, ReusableLoginVendor } from "../../reusable-login.js";
import { OAUTH_PROVIDER_MENU_ENTRIES, OWN_ADDRESS, authMenuOffers, vendorToReuseMethod, type AuthMethod } from "../auth-menu-offers.js";
import { CONNECT_OAUTH_PROVIDERS } from "../../../connect/providers.js";
import type { ConnectVendor } from "../../../connect/store.js";
import { regExpTest } from "../../../own-fields.js";
import { CONSENT_SHORTCUT_ARM_MS, consentShortcutsArmed } from "../consent-gesture.js"; import { notYet } from "./approval-keys.js";
import { asConsentKey, isPasteText, mayStillBeHeld, terminalQuietBefore, wasPressedAgain } from "../terminal-input-guard.js";
import { ALONE_MS, enterBehind, isEnterRun, keyRuns, type EnterRun } from "../held-key.js";
import { TYPING_PAUSE_MS } from "../typing-pause.js";
import { CHOICE_HINT, ChoiceHint } from "./choice-hint.js";
import { TWO_ROWS_FROM } from "../bottom-rows.js";
import { airRows, insideFrame, ListFrame, ListNote, ListRow } from "./ListFrame.js";
import { PickList, searchRows, type PickRow } from "./PickList.js";
import { mayBeKey } from "../open-field.js";
import { accountName } from "../../ended-access.js";
import { CONNECT_TITLE, connectMethods, foundBy, methodOfDigit, OTHER_METHODS, type AuthMethodEntry, type LocalServer } from "../connect-rows.js";
import { NO_KEY_TITLE, NO_KEY_YET, WAYS_WITHOUT_KEY, type WayWithoutKey } from "../../ways-without-key.js";
import { insideMargins } from "../page.js";
import { rolesOf } from "../theme.js";
import { KeyCard, MarkedRow, Said } from "./surface/index.js";

// The menu and import guidance share a non-UI rule; retain the existing public import path.
export {
  AUTH_MENU_REUSABLE_LOGINS,
  OAUTH_PROVIDER_MENU_ENTRIES,
  authMenuOffers,
  oauthMethodToVendor,
  providerSignInMethods,
  reuseMethodToVendor,
  vendorToReuseMethod,
  type AuthMethod,
  type AuthMenuEntry,
  type OAuthProviderCoverage,
  type OAuthProviderMenuEntry,
  type OAuthProviderMethod,
  type ProviderSignInMethod
} from "../auth-menu-offers.js";

/** The empty row above the card, its frame, title and hint. */
const CARD_ROWS = 5;
/** The cells that a wrapped line can lose at its end. */
const WORD_AT_THE_END = 7;

interface AuthKey {
  readonly upArrow?: boolean;
  readonly downArrow?: boolean;
  readonly return?: boolean;
  readonly escape?: boolean;
  /** Ink reports Ctrl-C as `c` + ctrl; a chord is never a choice and never typing. */
  readonly ctrl?: boolean;
  readonly meta?: boolean;
}

export type AuthOverlayAction =
  | { readonly kind: "choose"; readonly method: AuthMethod }
  | { readonly kind: "move"; readonly delta: -1 | 1 }
  | { readonly kind: "cancel" }
  /**
   * Printable text this menu does not own. It REPLACES the composer, so without handing it back the
   * sentence someone was typing is destroyed by the menu that interrupted them — and every character
   * used to fall through to `noop`.
   */
  | { readonly kind: "stray"; readonly text: string }
  /** Enter after typing: nothing is chosen, and the menu says why (it used to be a silent no-op). */
  | { readonly kind: "refuse" }
  | { readonly kind: "noop" };

export { connectMethods, PLAN_METHODS, type AuthMethodEntry, type LocalServer } from "../connect-rows.js";

/** Pure key dispatch — exported so the keystroke matrix is testable without mounting Ink. */
export function authOverlayAction(
  ch: string,
  key: AuthKey,
  sel: number,
  count: number,
  methods: readonly AuthMethodEntry[] = connectMethods(),
  /**
   * Has the user typed printable text into this overlay already? `ApiKeyOverlay` (S26) settled this
   * rule for the same reason: "BEFORE any key is typed, a digit 1-9 quick-picks that vendor; once the
   * key has content, digits append … so quick-pick never eats a real keystroke."
   */
  typed = false
): AuthOverlayAction {
  if (key.escape || (key.ctrl === true && ch === "c")) { return { kind: "cancel" }; }
  if (key.ctrl === true || key.meta === true) { return { kind: "noop" }; }
  // One digit key, never the start of a longer read: "3 bugs to fix" typed ahead is text.
  const digit = /^[1-9]$/.test(ch) ? Number(ch) : 0;
  if (!typed && digit >= 1 && digit <= count) {
    const m = methodOfDigit(methods, digit);
    if (m !== undefined) { return { kind: "choose", method: m }; }
  }
  if (key.return) {
    // Typing disarms Enter, exactly as it does on the onboarding chooser: the keystroke that ends a
    // sentence must not also answer a question the user was not looking at.
    if (typed) { return { kind: "refuse" }; }
    const m = methods[sel];
    return m !== undefined ? { kind: "choose", method: m.method } : { kind: "noop" };
  }
  if (key.upArrow) { return { kind: "move", delta: -1 }; }
  if (key.downArrow) { return { kind: "move", delta: 1 }; }
  // Paste markers (Ink hands them over as `[200~`) and escape bytes are not the user talking.
  const text = sanitizeStrayPromptText(ch);
  if (text !== undefined) { return { kind: "stray", text }; }
  return { kind: "noop" };
}

/** The keys of these cards; the short form is {@link CHOICE_HINT}. */
const CHOOSE: readonly string[] = ["Up and Down choose", CHOICE_HINT];

/** The keys of the card while it stands there by itself. */
const CARD_HINT = "Enter chooses · or paste a key now · Esc: write first, connect later";
/** The same where the window is too narrow for all of it. */
const NARROW_CARD_HINT = "Enter chooses · or paste a key now · Esc: later";
/** A word of 16 or more characters. */
const MAY_HOLD_A_KEY = /\S{16,}/u;

export interface AuthOverlayProps extends WithTheme {
  readonly onChoose: (method: AuthMethod) => void;
  /** Text for the API-key field, which is not on screen yet. It may be a key: never show it. */
  readonly onKeyText?: (text: string) => void;
  /** The address of a model server that was pasted on the card. */
  readonly onAddress?: (address: string) => void;
  readonly onCancel?: () => void;
  /** The logins of other programs that were found on this computer. */
  readonly detectedReusables?: readonly ReusableLoginEntry[];
  /** The model servers that run on this computer now. One that answers later adds its line, and the mark stays where it is. */
  readonly localServers?: readonly LocalServer[];
  /** Text typed here that the menu does not own — handed to the composer draft. */
  readonly onStrayInput?: (text: string) => void;
  /** Enter behind typed text sends that message, which waits for the model then. False: there is nothing to send. */
  readonly onSend?: () => boolean;
  /**
   * The menu opened without being asked for (first run, or a sign-in that ended), so the person may be typing a
   * message. A digit or Enter chooses only when it stands alone: the menu was on screen for
   * {@link CONSENT_SHORTCUT_ARM_MS}, and nothing was typed for {@link TYPING_PAUSE_MS} before it and after it. Any
   * other digit is text, and any other Enter does nothing. An arrow key says that the person is choosing.
   * What directly follows the digit is held until a space or a pause: with a space it is a message, without one it
   * may be a key, so the digit of the API-key row then opens the masked field with it.
   */
  readonly openedItself?: boolean;
  /** The message box already holds text, so the person may still be typing it: the menu opens as if it was typed here. */
  readonly typedBefore?: boolean;
  /**
   * What the message box holds now, if anything: a message, or other text (a command, one sign, what may be a key). No key of this menu
   * empties the box, so once it is empty again that text has been sent, and nobody is typing it any more.
   */
  readonly boxHolds?: "message" | "text" | undefined;
  /** The way that was chosen before and led back here: its line is marked, a plan in the list of plans. */
  readonly startAt?: AuthMethod;
  readonly columns?: number;
  readonly terminalRows?: number;
}

/** The login menu, or the `picked` method of it at once, for a person who has chosen it on another card. */
export function AuthOverlay({ picked, ...menu }: AuthOverlayProps & { readonly picked?: AuthMethod | undefined }) {
  return picked === undefined ? <AuthMenu {...menu} /> : <PickedMethod take={() => menu.onChoose(picked)} />;
}

function PickedMethod({ take }: { readonly take: () => void }) {
  useEffect(take, []);
  return null;
}

type MenuStep = "main" | "others" | "free" | "program";

/** What the last line says behind an Enter that has not chosen yet. */
const ONE_MOMENT = "One moment ...";
const WAIT_A_SECOND = "Wait a second, then press Enter once.";
const LET_GO = "Let go for a second, then press Enter once.";

/**
 * The ways to connect a model, on one card. When it opened by itself, letters are the person's message; opened with `/login` they search
 * all ways. A key that is pasted here goes straight to the hidden field.
 */
function AuthMenu({
  theme,
  onChoose,
  onCancel,
  detectedReusables = [],
  localServers = [],
  onStrayInput,
  onSend,
  onKeyText,
  onAddress,
  openedItself = false,
  typedBefore = false,
  boxHolds,
  startAt: askedStart,
  columns,
  terminalRows,
}: AuthOverlayProps) {
  const { stdout } = useStdout();
  const methods = connectMethods(detectedReusables, localServers);
  const startAt = askedStart ?? methods[0]!.method;
  const startsAtOther = !methods.some((entry) => entry.method === startAt) && OTHER_METHODS.some((entry) => entry.method === startAt);
  const startsAtFree = startAt.startsWith("free:");
  const startMark = startsAtOther ? "oauth" : startsAtFree ? "free" : startAt;
  const [step, setStep] = useState<MenuStep>(startsAtOther ? "others" : startsAtFree ? "free" : "main");
  const [marked, setMarked] = useState<AuthMethod>(startMark);
  const [programId, setProgramId] = useState<string | undefined>(undefined);
  const [typed, setTypedState] = useState(typedBefore);
  const [refused, setRefused] = useState(false);
  const [isSent, setSent] = useState(false);
  const [tooEarly, setTooEarly] = useState<string | undefined>(undefined);
  const [leftOut, setLeftOut] = useState(false);
  // Read through refs: burst input can arrive before Ink commits the menu state change.
  const markedRef = useRef<AuthMethod>(startMark);
  const typedRef = useRef(typedBefore);
  const shownAtRef = useShownAt();
  const pastingRef = useRef(false);
  const handleKey = useRef<(ch: string, key: Key) => void>(() => undefined);
  const setTyped = (value: boolean): void => { typedRef.current = value; setTypedState(value); };
  const boxHeld = useRef(boxHolds);
  useEffect(() => {
    if (boxHeld.current !== undefined && boxHolds === undefined && typedRef.current) {
      setTyped(false);
      setRefused(false);
      setSent(boxHeld.current === "message");
    }
    boxHeld.current = boxHolds;
  }, [boxHolds]);
  const { internal_eventEmitter: emitter } = useStdin();
  const runs = useMemo(() => (openedItself && emitter !== undefined ? keyRuns(emitter) : undefined), [openedItself, emitter]);
  /** What the latest Enter was ({@link enterBehind}). The one from before this menu can still be held down. */
  const enterRun = useRef<EnterRun>("early");
  const entersInRead = useRef(0);
  /** The person moved with the arrows after the menu was on screen. */
  const navigatedRef = useRef(false);
  /** A digit or Enter that chooses when nothing follows it. `text`: the digit and what came right behind it. */
  const waitingRef = useRef<{ readonly timer: ReturnType<typeof setTimeout>; readonly text: string; readonly choice: AuthOverlayAction } | undefined>(undefined);
  /** The API-key field opens: what still comes here belongs to it. */
  const keyFieldRef = useRef(false);
  const strayRef = useRef(onStrayInput);
  strayRef.current = onStrayInput;
  const stopWaiting = (): string => {
    const text = waitingRef.current?.text ?? "";
    clearTimeout(waitingRef.current?.timer);
    waitingRef.current = undefined;
    return text;
  };
  useEffect(() => () => {
    const text = stopWaiting();
    if (text.length === 1) { strayRef.current?.(text); }
  }, []);
  /** A line that comes or goes above the marked one does not move the mark. */
  const indexOf = (method: AuthMethod): number => Math.max(0, methods.findIndex((entry) => entry.method === method));
  const act = useRef<(action: AuthOverlayAction) => void>(() => undefined);
  useInput((ch, key) => { handleKey.current(ch, key); }, { isActive: step === "main" && openedItself });
  /** The digit or Enter was not alone (`more`), or nothing followed it for {@link TYPING_PAUSE_MS}. */
  const settle = useRef<(more: boolean) => void>(() => undefined);
  settle.current = (more) => {
    const choice = waitingRef.current?.choice;
    const text = stopWaiting();
    if (choice === undefined) { return; }
    setTooEarly(undefined);
    const isKey = text.length > 1 && !/\s/u.test(text) && ((choice.kind === "choose" && choice.method === "apikey") || mayBeKey(text.slice(1)));
    if (isKey) { onKeyText?.(text.slice(1)); act.current({ kind: "choose", method: "apikey" }); }
    else if (!more && text.length <= 1) { act.current(choice); }
    else if (text.length > 0) { act.current({ kind: "stray", text }); }
    else { setTyped(true); }
  };
  const wait = (choice: AuthOverlayAction, text: string, ms = TYPING_PAUSE_MS): void => {
    stopWaiting();
    const waiting = {
      choice,
      text,
      // On a busy machine the time can be over while the next key is still unread, so read once more first.
      timer: setTimeout(() => { setImmediate(() => { if (waitingRef.current === waiting) { settle.current(false); } }); }, ms),
    };
    waitingRef.current = waiting;
  };
  /**
   * Enter for the marked line, while nobody has moved the mark in a menu that opened by itself. It chooses by the rule of the question about
   * the folder: never as a key that is held down since before the menu, and with one press once that key was let go.
   */
  const takeEnter = (choice: AuthOverlayAction): void => {
    entersInRead.current += 1;
    setImmediate(() => { entersInRead.current = 0; });
    const isWaiting = waitingRef.current !== undefined;
    stopWaiting();
    if (isWaiting && enterRun.current === "first") { return wait(choice, ""); } // the last one of them chooses
    const since = runs?.sinceSame;
    const isReadable = Date.now() - shownAtRef.current >= CONSENT_SHORTCUT_ARM_MS && (since !== undefined || terminalQuietBefore() >= TYPING_PAUSE_MS);
    enterRun.current = entersInRead.current > 1 ? "held" : enterBehind(enterRun.current, since ?? Number.POSITIVE_INFINITY, isReadable);
    if (enterRun.current === "first") { return wait(choice, ""); }
    if (enterRun.current === "again") { wait(choice, "", ALONE_MS); }
    setTooEarly(enterRun.current === "again" ? ONE_MOMENT : enterRun.current === "early" ? WAIT_A_SECOND : LET_GO);
  };
  handleKey.current = (ch, key) => {
    const marker = carriesPasteMarker(ch);
    const pastePayload = pastingRef.current || marker;
    if (marker && /\[200~/.test(ch)) { pastingRef.current = true; }
    if (marker && /\[201~/.test(ch)) { pastingRef.current = false; }
    const pastedText = sanitizeStrayPromptText(ch);
    if (marker && pastedText === undefined) { return; }
    setLeftOut(false);
    setTooEarly(undefined);
    const plain = pastePayload ? undefined : authOverlayAction(ch, key, 0, 0, []);
    const text = pastePayload ? pastedText : plain?.kind === "stray" ? plain.text : undefined;
    if (keyFieldRef.current) {
      if (text !== undefined) { onKeyText?.(text); }
      return;
    }
    const held = waitingRef.current;
    const isOnMark = openedItself && !navigatedRef.current;
    const isForMark = isOnMark && key.return;
    if (!pastePayload && !key.return && isEnterRun(ch) && (held?.text ?? "") === "") {
      // Several Enters in one read, as a key that is held down sends them over a slow line. They are no typing, and choose nothing.
      stopWaiting();
      if (isOnMark && !typedRef.current) {
        enterRun.current = "held";
        setTooEarly(LET_GO);
      }
      return;
    }
    if (held !== undefined && held.text.length > 0 && text !== undefined) {
      wait(held.choice, held.text + text);
      if (/\s/u.test(text)) { settle.current(true); }
      return;
    }
    if (held !== undefined && held.text.length === 0 && key.return) {
      if (isForMark) { takeEnter(held.choice); }
      else { wait(held.choice, ""); } // Enter pressed again is no typing: the last one of them chooses
      return;
    }
    if (held !== undefined) {
      settle.current(true);
      if (keyFieldRef.current) { return; }
    }
    const pressed: AuthOverlayAction = pastePayload
      ? pastedText !== undefined
        ? { kind: "stray" as const, text: pastedText }
        : { kind: "noop" as const }
      : authOverlayAction(ch, key, indexOf(markedRef.current), methods.length, methods, typedRef.current);
    if (isForMark && pressed.kind === "choose") { return takeEnter(pressed); }
    const onScreen = consentShortcutsArmed({ shownMs: Date.now() - shownAtRef.current, keyHeld: mayStillBeHeld(), again: wasPressedAgain() });
    if (pressed.kind === "choose" && onScreen && wasPressedAgain()) {
      act.current(pressed);
      return;
    }
    if (pressed.kind === "choose" && openedItself && !navigatedRef.current && onScreen && terminalQuietBefore() >= TYPING_PAUSE_MS) {
      wait(pressed, key.return ? "" : ch);
      return;
    }
    const early = openedItself && !(navigatedRef.current && onScreen);
    if (pressed.kind === "move" && onScreen) { navigatedRef.current = true; }
    if (pressed.kind === "stray") { navigatedRef.current = false; }
    if (early && pressed.kind === "choose" && key.return) { setTooEarly(notYet("Enter", mayStillBeHeld() ? CONSENT_SHORTCUT_ARM_MS : 0)); }
    act.current(early && pressed.kind === "choose" ? key.return ? { kind: "noop" } : { kind: "stray", text: ch } : pressed);
  };
  act.current = (action) => {
    if (action.kind === "choose") {
      const list = action.method === "oauth" ? "others" : action.method === "free" ? "free" : undefined;
      if (list !== undefined) {
        markedRef.current = action.method;
        setMarked(action.method);
        setTyped(false);
        setRefused(false);
        setStep(list);
        return;
      }
      if (openedItself && action.method === "apikey") { keyFieldRef.current = true; }
      onChoose(action.method);
    } else if (action.kind === "move") {
      // Navigating is an unambiguous act of choosing, so it re-arms the digit and Enter keys.
      setTyped(false);
      setRefused(false);
      const next = methods[(indexOf(markedRef.current) + action.delta + methods.length) % methods.length]!.method;
      markedRef.current = next;
      setMarked(next);
    } else if (action.kind === "cancel") {
      onCancel?.();
    } else if (action.kind === "stray") {
      // The message box shows its text, so a key does not go there: it is for the hidden field, which opens with it.
      if (!/\s/u.test(action.text.trim()) && mayBeKey(action.text)) {
        onKeyText?.(action.text.trim());
        act.current({ kind: "choose", method: "apikey" });
        return;
      }
      if (onAddress !== undefined && !typedRef.current && isServerAddress(action.text)) { onAddress(action.text.trim()); onChoose("own-address"); return; }
      if (regExpTest(MAY_HOLD_A_KEY, action.text)) { setLeftOut(true); return; }
      setTyped(true);
      setSent(false);
      onStrayInput?.(action.text);
    } else if (action.kind === "refuse") {
      if (onSend?.() === true) {
        setTyped(false);
        setRefused(false);
        setSent(true);
        navigatedRef.current = false;
        enterRun.current = "early";
        shownAtRef.current = Date.now(); // the next Enter is an answer once the list has stood for a moment again
      } else setRefused(true);
    }
  };
  const program = step !== "program" ? undefined : WAYS_WITHOUT_KEY.find(({ id }) => id === programId);
  if (program !== undefined) {
    return (
      <PickList
        key="program"
        theme={theme}
        afterEnter
        title={`${program.name} runs a model on this computer`}
        note={`Install it. In a terminal: ${program.command}`}
        rows={[{ id: "page", words: `Open ${program.page}` }, { id: "runs", words: `${program.name} runs now: use it` }]}
        {...(terminalRows !== undefined ? { terminalRows } : {})}
        {...(columns !== undefined ? { columns } : {})}
        onPick={(id) => {
          if (id === "page") { defaultOpenBrowser(program.page); return undefined; }
          onChoose(`free:${program.id}`);
          return "closed";
        }}
        onBack={() => setStep("free")}
      />
    );
  }
  if (step === "free") {
    return (
      <PickList
        key="free"
        theme={theme}
        afterEnter
        title={NO_KEY_TITLE}
        rows={WAYS_WITHOUT_KEY.map(({ id, name, says }) => ({ id, words: name, more: says }))}
        {...(terminalRows !== undefined ? { terminalRows } : {})}
        {...(columns !== undefined ? { columns } : {})}
        startAt={startAt.slice("free:".length)}
        onPick={(id) => {
          if (WAYS_WITHOUT_KEY.find((way) => way.id === id)?.command === undefined) onChoose(`free:${id}`);
          else { setProgramId(id); setStep("program"); }
          return "closed";
        }}
        onBack={() => setStep("main")}
      />
    );
  }
  const rowOf = (entry: AuthMethodEntry): PickRow => ({ id: entry.method, words: entry.label, found: foundBy(entry), ...(entry.hint !== undefined ? { more: entry.hint } : {}) });
  /** A key is known by its first letters; it goes to the hidden field, and so does what follows it. */
  const takeKey = (text: string): void => {
    onKeyText?.(text);
    if (!keyFieldRef.current) { keyFieldRef.current = true; onChoose("apikey"); }
  };
  if (step === "others" || !openedItself) {
    const isAll = step === "main";
    return (
      <PickList
        key={step}
        theme={theme}
        afterEnter
        title={isAll ? CONNECT_TITLE : "Something else"}
        {...(isAll ? { note: "Type a name to find one, or paste a key now.", digits: (digit: number) => methodOfDigit(methods, digit) } : {})}
        rows={(isAll ? methods : OTHER_METHODS).map(rowOf)}
        {...(isAll ? { search: (typed: string) => [methods, OTHER_METHODS].flatMap((some) => searchRows(some.map(rowOf), typed)) } : {})}
        nothingFound={"Not in the list. \"Another service with its own address\" takes any other one."}
        {...(terminalRows !== undefined ? { terminalRows } : {})}
        {...(columns !== undefined ? { columns } : {})}
        startAt={isAll ? marked : startAt}
        onKey={takeKey}
        onPick={(id) => {
          act.current({ kind: "choose", method: id as AuthMethod });
          return "closed";
        }}
        onBack={() => (isAll ? onCancel?.() : setStep("main"))}
      />
    );
  }
  const at = indexOf(marked);
  const wordsWidth = Math.max(...methods.map(({ label }) => label.length));
  // A low window has the rows around the marked one, and above all of them the bottom row.
  const height = terminalRows ?? stdout?.rows ?? Number.POSITIVE_INFINITY;
  const says = leftOut
    ? "There may be a key in that, so it was not kept. Paste only the key, or choose \"API key\" first."
    : typed
      ? refused
        ? "You were typing, so Enter chose nothing. Press Down or Up, then Enter."
        : onSend === undefined ? "What you type goes into your message." : "What you type is your message. Enter sends it."
      : isSent ? "Your message goes out after this." : undefined;
  const saysRows = Math.ceil((says?.length ?? 0) / (insideFrame(columns ?? stdout?.columns ?? 80) - WORD_AT_THE_END));
  const room = height - CARD_ROWS - (height < TWO_ROWS_FROM ? 2 : 3) - airRows(terminalRows ?? stdout?.rows) - saysRows;
  const count = methods.length <= room ? methods.length : Math.max(1, room - 1);
  const start = Math.min(Math.max(0, at - Math.floor(count / 2)), methods.length - count);
  const hidden = methods.length - count;
  return (
    <ListFrame
      theme={theme}
      title={CONNECT_TITLE}
      columns={columns}
      rows={terminalRows}
      head={methods.length < room ? <ListNote theme={theme}>{insideFrame(columns ?? stdout?.columns ?? 80) < CARD_NOTE.length ? NARROW_CARD_NOTE : CARD_NOTE}</ListNote> : undefined}
      foot={tooEarly === undefined
        ? <ChoiceHint theme={theme} text={insideFrame(columns ?? stdout?.columns ?? 80) < CARD_HINT.length ? NARROW_CARD_HINT : CARD_HINT} />
        : <Text color={rolesOf(theme).waits} wrap="truncate-end">{tooEarly}</Text>}
    >
      {methods.slice(start, start + count).map((entry) => <ListRow key={entry.method} theme={theme} isMarked={entry === methods[at]} words={entry.label.padEnd(wordsWidth)} more={entry.hint} />)}
      {hidden > 0 ? <Said theme={theme} words={`${hidden} more`} tone="dim" /> : null}
      {says === undefined ? null : <Said theme={theme} words={says} tone={leftOut || (typed && refused) ? "waits" : "muted"} />}
    </ListFrame>
  );
}

interface TermsKey {
  readonly return?: boolean;
  readonly upArrow?: boolean;
  readonly downArrow?: boolean;
  readonly escape?: boolean;
  readonly ctrl?: boolean;
  readonly meta?: boolean;
}

/**
 * Pure key dispatch for {@link SubscriptionTermsCard}: Enter takes the marked line (`onYes`: it is the yes), Esc and Ctrl-C go back, and
 * so do `y` and `n` from before. A yes counts only when the card has been there for a moment: an acknowledgment is never the stray Enter
 * that chose the menu row.
 */
export function subscriptionTermsAction(ch: string, key: TermsKey, armed = true, onYes = true): "accept" | "decline" | "move" | "noop" {
  if (key.escape === true || (key.ctrl === true && ch === "c")) { return "decline"; }
  if (key.ctrl === true || key.meta === true) { return "noop"; }
  if (key.upArrow === true || key.downArrow === true) { return "move"; }
  if (ch === "n" || ch === "N" || (key.return === true && !onYes)) { return "decline"; }
  if (!armed) { return "noop"; }
  if (ch === "y" || ch === "Y" || key.return === true) { return "accept"; }
  return "noop";
}

/** Props of {@link SubscriptionTermsCard}. */
export interface SubscriptionTermsCardProps extends WithTheme {
  /** The vendor-specific terms notice, one unwrapped paragraph; the card wraps it. */
  readonly notice: string;
  /** Optional vendor id so the card heading names the exact provider whose terms are shown. */
  readonly vendor?: string;
  readonly onAccept: () => void;
  readonly onDecline: () => void;
  readonly columns?: number | undefined;
  readonly rows?: number | undefined;
}

/**
 * Subscription/OAuth terms card asked inside the TUI before opening the browser or device flow.
 * Shows ONLY the selected vendor's own terms notice. One answer per card.
 */
export function SubscriptionTermsCard({ theme, notice, vendor, onAccept, onDecline, columns, rows }: SubscriptionTermsCardProps) {
  const answered = useRef(false);
  const shownAtRef = useRef(Date.now());
  /** Why the last key did not answer. */
  const [tooEarly, setTooEarly] = useState<string | undefined>(undefined);
  const [onYes, setOnYes, liveOnYes] = useLiveState(true);
  useInput((ch, inkKey) => {
    if (answered.current || isPasteText()) { return; }
    const key = asConsentKey(inkKey);
    const armed = consentShortcutsArmed({ shownMs: Date.now() - shownAtRef.current, keyHeld: mayStillBeHeld(), again: wasPressedAgain() });
    const action = subscriptionTermsAction(ch, key, armed, liveOnYes());
    setTooEarly(action === "noop" && subscriptionTermsAction(ch, key, true, liveOnYes()) !== "noop" ? notYet(key.return === true ? "Enter" : ch, mayStillBeHeld() ? CONSENT_SHORTCUT_ARM_MS : 0) : undefined);
    if (action === "move") { setOnYes(key.upArrow === true); return; }
    if (action === "accept") { answered.current = true; onAccept(); }
    else if (action === "decline") { answered.current = true; onDecline(); }
  });
  const vendorLabel =
    vendor === undefined
      ? undefined
      : vendor === "azure" ? "Azure" : ["openai", "anthropic"].includes(vendor) ? accountName(vendor) : (CONNECT_OAUTH_PROVIDERS[vendor as ConnectVendor]?.label ?? vendor);
  // The terms are read whole in any window: in a low one the empty rows go first, then the title, and then the keys stand behind the second answer. The two answers, the keys, and the row
  // below the card with one that Ink leaves free always stand there.
  const room = insideMargins(columns ?? 80);
  const spare = (rows ?? 40) - Math.ceil((notice.length * 1.1) / room) - 5;
  const hasTitle = spare >= 1, hasKeyRow = spare >= 0;
  return (
    <Box marginTop={spare >= 2 ? 1 : 0}>
      <KeyCard theme={theme} columns={columns} rows={rows} tone="waits" title={!hasTitle ? undefined : vendorLabel !== undefined ? `Before you sign in: ${vendorLabel}` : "Before you sign in"} hints={hasKeyRow ? CHOOSE : []} short={[CHOICE_HINT]} said={tooEarly}>
        <Said theme={theme} words={notice} />
        {spare >= 3 ? <Text> </Text> : null}
        {["Yes, go on", "No, go back"].map((words, index) => (
          <MarkedRow key={words} theme={theme} words={words} isMarked={onYes === (index === 0)} {...(hasKeyRow || index === 0 ? {} : { right: tooEarly ?? CHOICE_HINT })} />
        ))}
      </KeyCard>
    </Box>
  );
}
import { defaultOpenBrowser } from "../../../open-browser.js";

/** Above the ways to connect; the narrow window keeps the sentence that helps to choose. At the end, so that the lines the docs cite stay. */
const NARROW_CARD_NOTE = "One of these is enough.";
const CARD_NOTE = `A model is the AI that answers you. ${NARROW_CARD_NOTE}`;
import { isServerAddress } from "../../../connect/service-address.js";
