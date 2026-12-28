import { Box, Text } from "ink";
import { useEffect, useRef, useState } from "react";
import type { WithTheme } from "../types.js";
import { regExpReplace } from "../../../own-fields.js";
import { API_KEY_VENDOR_CHOICES, vendorOfApiKey } from "../../auth-actions.js";
import { useLiveState } from "../live-state.js"; import { inOneLine, pastedApiKey } from "../../../auth/pasted-api-key.js"; import { NO_KEY_HAS_SPACES, pastedLines, TypedKeyText } from "../typed-key-text.js";
import { FIELD_HINT } from "./choice-hint.js";
import { mayBeKey } from "../open-field.js";
import { insideFrame } from "./ListFrame.js";
import { PickList } from "./PickList.js";
import { FieldRow, KeyCard, Said, useIsLow } from "./surface/index.js";
import { usePickerInput } from "../picker-input.js";
import { terminalQuietBefore } from "../terminal-input-guard.js";
import { msSince, TYPING_PAUSE_MS } from "../typing-pause.js";

/**
 * Vendors that accept a pasted API key: every Connect vendor except the keyless local servers, with its
 * `VENDOR_PROFILES` label (auth-actions.API_KEY_VENDOR_CHOICES). It used to be a hand-written list of 8.
 */
export const API_KEY_OVERLAY_VENDORS: readonly { readonly id: string; readonly label: string }[] = API_KEY_VENDOR_CHOICES;

interface ApiKeyKey {
  readonly upArrow?: boolean;
  readonly downArrow?: boolean;
  readonly tab?: boolean;
  readonly return?: boolean;
  readonly escape?: boolean;
  readonly backspace?: boolean;
  readonly delete?: boolean;
  readonly ctrl?: boolean;
  readonly meta?: boolean;
}

/** Shared one-line editing semantics for overlay fields. */
export function deleteLastWord(value: string): string {
  return value.replace(/\s*\S+\s*$/u, "");
}

export function editOverlayText(value: string, key: { readonly ctrl?: boolean; readonly backspace?: boolean; readonly delete?: boolean }, ch = ""): string | undefined {
  if (key.ctrl === true && ch.toLowerCase() === "u") return "";
  if (key.ctrl === true && ch.toLowerCase() === "w") return deleteLastWord(value);
  if (key.backspace === true || key.delete === true) return Array.from(value).slice(0, -1).join("");
  return undefined;
}

export type ApiKeyOverlayAction =
  | { readonly kind: "submit" }
  | { readonly kind: "moveVendor"; readonly delta: -1 | 1 }
  | { readonly kind: "pickVendor"; readonly index: number }
  | { readonly kind: "backspace" }
  | { readonly kind: "edit"; readonly value: string }
  | { readonly kind: "append"; readonly ch: string }
  | { readonly kind: "cancel" }
  | { readonly kind: "noop" };

/** Only visible ASCII (incl. the `-`, `_`, `.` API keys use); anything with a control/escape char is rejected. */
const PRINTABLE_KEY_RUN = /^[\x21-\x7e]+$/;

/**
 * The part of a raw chunk that can belong to a secret. The session runs in bracketed-paste mode and
 * this overlay has no paste decoder, so Ink hands it the markers as printable chunks (`[200~`,
 * `[201~`, ESC stripped): accepted verbatim they were stored INSIDE the key, masked, and every turn
 * then failed authentication. A key copied with its trailing newline was rejected whole instead.
 * Markers, escape sequences, line breaks and the spaces copied around a key are dropped; what remains must be
 * visible ASCII.
 */
export function secretInputText(ch: string): string | undefined {
  const cleaned = regExpReplace(inOneLine(pastedLines(ch)), /\t/gu, "").trim();
  return cleaned.length > 0 && PRINTABLE_KEY_RUN.test(cleaned) ? cleaned : undefined;
}

/**
 * Pure key dispatch — exported for deterministic tests (no Ink/stdin). Every visible ASCII character —
 * including leading digits `1`–`9` (used by Z.AI, hex, and UUID-prefixed API keys) — appends to the key
 * rather than switching vendors, so typing or pasting a key never truncates or saves under the wrong vendor.
 * Use ↑/↓ or Tab to pick the vendor.
 */
export function apiKeyOverlayAction(ch: string, key: ApiKeyKey, _keyEmpty = false): ApiKeyOverlayAction {
  // Ctrl-C is the universal way out; it is never a character of the key.
  if (key.escape || (key.ctrl === true && ch === "c")) { return { kind: "cancel" }; }
  if (key.return) { return { kind: "submit" }; }
  if (key.upArrow) { return { kind: "moveVendor", delta: -1 }; }
  if (key.downArrow || key.tab) { return { kind: "moveVendor", delta: 1 }; }
  if (key.backspace || key.delete) { return { kind: "backspace" }; }
  if (key.ctrl === true && (ch === "u" || ch === "U" || ch === "w" || ch === "W")) { return { kind: "edit", value: ch.toLowerCase() }; }
  if (!key.ctrl && !key.meta && ch.length > 0) {
    const text = secretInputText(ch);
    if (text !== undefined) { return { kind: "append", ch: text }; }
  }
  return { kind: "noop" };
}

export interface ApiKeyOverlayProps extends WithTheme {
  readonly onSubmit: (vendor: string, key: string) => void;
  readonly onCancel?: () => void;
  /** The key of this company is asked for: a company with no key was chosen in the list of models, or named with `/login`. */
  readonly vendor?: string;
  /** The key of this company was refused and is asked for again: the question for the company marks it. */
  readonly startVendor?: string;
  /** With `vendor`: the model that is used once the key is saved. */
  readonly switchTo?: string;
  readonly columns?: number;
  readonly terminalRows?: number;
  /**
   * The field came from a menu that opened without being asked for, so what is typed may be a message. Enter saves
   * only after nothing was typed for {@link TYPING_PAUSE_MS}.
   * Nothing typed here is ever shown or handed on: it may be a key.
   */
  readonly openedItself?: boolean;
  /** The field holds a key already ({@link takeEarlyText}), and the list of companies stands first. Esc leads to the field. */
  readonly asksCompany?: boolean;
  /** The computer that the key of `vendor` is sent to: nobody gives it the key of another company then. */
  readonly goesTo?: string | undefined;
  /** Takes what was typed for this field before it was on screen. */
  readonly takeEarlyText?: () => string;
  /** For a person who has no key yet: Enter in the empty field opens the page where it is made. */
  readonly makeAt?: { readonly name: string; readonly page: string; readonly says: string } | undefined;
}

/** Pieces of one paste come within this time (ms). */
const SAME_PASTE_MS = 1_000;

/** The companies by name, for the question which of them a key is from. */
const BY_NAME = [...API_KEY_OVERLAY_VENDORS].sort((one, other) => one.label.localeCompare(other.label, "en"));

const labelOf = (vendor: string | undefined): string | undefined =>
  API_KEY_OVERLAY_VENDORS.find((entry) => entry.id === vendor)?.label;

/**
 * One field for an API key, which is never shown. Most keys say by how they begin which company they are from ({@link vendorOfApiKey});
 * for any other one a list asks. Esc in that list goes back to the field, which still holds the key.
 */
export function ApiKeyOverlay({ theme, onSubmit, onCancel, vendor, startVendor, switchTo, columns, terminalRows, openedItself = false, asksCompany: startsWithCompany = false, goesTo, takeEarlyText, makeAt }: ApiKeyOverlayProps) {
  const isLow = useIsLow(terminalRows);
  // The input handler reads the live copies: an Enter right behind the last keystroke comes before the next render.
  const [key, setKey, liveKey] = useLiveState("");
  const [asksCompany, setAsksCompany] = useState(startsWithCompany);
  /** The key begins like one of this company, and another one was asked for. */
  const [other, setOther] = useState<string | undefined>(undefined);
  const [notice, setNotice] = useState<string | undefined>(undefined);
  const [isPageOpened, setIsPageOpened] = useState(false);
  /** What stands here came before the field was on screen: who sees only dots pastes the key once more, in place of it. */
  const earlyAtRef = useRef<number | undefined>(undefined);
  const typedRef = useRef(new TypedKeyText());
  const locked = labelOf(vendor);
  /** The company that the first letters of the key name, or the one that was asked for. */
  const namedBy = (text: string): string | undefined => vendorOfApiKey(pastedApiKey(text));
  const companyOf = (text: string): string | undefined => (locked !== undefined ? vendor : namedBy(text));
  const submit = (company: string): void => {
    const entered = liveKey().trim();
    typedRef.current.begin();
    setKey(""); // the field may be shown again for the next key: it starts empty
    onSubmit(company, entered);
  };

  usePickerInput((ch, k) => {
    const action = apiKeyOverlayAction(ch, k);
    setNotice(undefined);
    if (!k.ctrl && !k.meta && !k.return && !k.tab) typedRef.current.add(ch);
    if (action.kind === "submit") {
      if (typedRef.current.hasSpaces) {
        typedRef.current.begin();
        setKey("");
        setNotice(NO_KEY_HAS_SPACES);
        return undefined;
      }
      if (liveKey().trim().length === 0) {
        if (makeAt === undefined) setNotice("Paste the key first.");
        else {
          defaultOpenBrowser(makeAt.page);
          setIsPageOpened(true);
        }
        return undefined;
      }
      if (openedItself && terminalQuietBefore() < TYPING_PAUSE_MS) {
        setNotice("Nothing is saved yet. Press Enter again to save the key.");
        return undefined;
      }
      const company = companyOf(liveKey());
      const named = namedBy(liveKey());
      if (locked !== undefined && named !== undefined && named !== vendor) {
        setOther(named);
        return "drop";
      }
      if (company === undefined) {
        setAsksCompany(true);
        return "drop";
      }
      submit(company);
      return "closed";
    }
    if (action.kind === "backspace") {
      setKey(liveKey().slice(0, -1));
      typedRef.current.back(liveKey() === "");
    } else if (action.kind === "edit") {
      setKey(action.value === "u" ? "" : deleteLastWord(liveKey()));
      typedRef.current.begin();
    } else if (action.kind === "append") {
      // The second half of one paste goes behind the first; a key from its beginning, or one that comes later, is the whole once more.
      const early = earlyAtRef.current;
      const isLater = early !== undefined && msSince(early) > SAME_PASTE_MS;
      const isAgain = early !== undefined && action.ch.length > 1 && (namedBy(action.ch) !== undefined || (isLater && mayBeKey(action.ch)));
      if (isAgain || isLater) earlyAtRef.current = undefined;
      if (isAgain) typedRef.current.begin(action.ch);
      setKey(isAgain ? action.ch : liveKey() + action.ch);
    } else if (action.kind === "cancel") {
      onCancel?.();
      return "closed";
    }
    return undefined;
  }, { enterComesAlone: true, onPasteEnd: () => typedRef.current.pasteEnds(liveKey()), isActive: !asksCompany && other === undefined });

  useEffect(() => {
    const early = takeEarlyText?.() ?? "";
    typedRef.current.add(early);
    const text = secretInputText(early);
    if (text === undefined) return;
    setKey(liveKey() + text);
    earlyAtRef.current = Date.now();
  }, []);

  if (other !== undefined) {
    return (
      <PickList
        theme={theme}
        title={`This looks like a key of ${labelOf(other)}, not of ${locked}.`}
        rows={[
          { id: other, words: `Use it for ${labelOf(other)}` },
          { id: vendor!, words: `Use it for ${locked} all the same` },
        ]}
        {...(columns !== undefined ? { columns } : {})}
        {...(terminalRows !== undefined ? { terminalRows } : {})}
        onPick={(company) => { submit(company); return "closed"; }}
        onBack={() => setOther(undefined)}
      />
    );
  }
  if (asksCompany) {
    return (
      <PickList
        theme={theme}
        title="Which company is this key from?"
        startAt={startVendor}
        rows={BY_NAME.map(({ id, label }) => ({ id, words: label, found: `${label} ${id}` }))}
        nothingFound="No company with this name. Esc, Esc, then: Another service with its own address."
        {...(columns !== undefined ? { columns } : {})}
        {...(terminalRows !== undefined ? { terminalRows } : {})}
        onPick={(company) => { submit(company); return "closed"; }}
        onBack={() => setAsksCompany(false)}
      />
    );
  }
  const company = labelOf(companyOf(key));
  /** The dots leave room for the mark and for the company behind them, so that a long key stays in its one row. */
  const room = Math.min(40, insideFrame(columns ?? 80) - "❯ ▏  ".length - (locked === undefined ? (company?.length ?? 0) : 0));
  return (
    <Box marginTop={1}>
      <KeyCard theme={theme} columns={columns} rows={terminalRows} title="Paste an API key" hints={[makeAt !== undefined && key.length === 0 ? "Enter opens the page · Esc back" : FIELD_HINT]}>
        {/* What the key is for and where it goes is always said, also beside a notice. */}
        {makeAt !== undefined ? <>
          <Said theme={theme} words={`${makeAt.name} makes one: Enter opens ${makeAt.page} in your browser.`} />
          <Said theme={theme} words="Copy the key there and paste it here." />
          <Said theme={theme} words={makeAt.says} tone="muted" />
        </> : <Said theme={theme} words={locked === undefined ? "Omega sees which company it is from, and asks it whether the key works." : forWhom(locked, switchTo, goesTo)} />}
        {notice === undefined ? null : <Said theme={theme} words={notice} tone="waits" />}
        {isLow ? null : <Text> </Text>}
        <FieldRow theme={theme} shown={"•".repeat(Math.min(key.length, room))} hint="It stays hidden" beside={key.length > 0 && locked === undefined ? company : undefined} />
        {isPageOpened && key.length === 0 ? <Said theme={theme} words="Opened in your browser. Nothing there? Copy the address above." tone="muted" /> : null}
      </KeyCard>
    </Box>
  );
}

/** Whose key it is, what it is for, and where it goes. */
const forWhom = (company: string, model: string | undefined, goesTo: string | undefined): string =>
  [`A key of ${company}${model === undefined ? "" : `, for ${modelSaid(model)}`}.`, ...(goesTo === undefined ? [] : [`It is sent to ${goesTo}.`])].join(" ");
import { modelSaid } from "../../model-name.js";
import { defaultOpenBrowser } from "../../../open-browser.js";
