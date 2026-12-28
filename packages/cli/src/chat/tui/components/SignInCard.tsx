/**
 * What a sign-in needs from the person: a code to type on another device, or a field for the code that a browser on another computer
 * ended on, or for a key. Up, Down, Enter and Esc are enough. What is pasted is never shown.
 */
import { Box, Text } from "ink";
import { useEffect, useState, useRef } from "react";
import { useLiveState } from "../live-state.js";
import { mayBeKey } from "../open-field.js";
import { osc8Link } from "../markdown-format.js";
import { DEFAULT_MOTION_LEVEL, subscribeMotion } from "../motion.js";
import { usePickerInput } from "../picker-input.js";
import type { WithTheme } from "../types.js";
import type { SignInCardView } from "../use-sign-in-card.js";
import { NO_KEY_HAS_SPACES, TypedKeyText } from "../typed-key-text.js";
import { secretInputText } from "./ApiKeyOverlay.js";
import { ChoiceHint, FIELD_HINT } from "./choice-hint.js";
import { ChoiceScreen } from "./ChoiceScreen.js";
import { insideFrame, ListFrame, ListRow } from "./ListFrame.js";

type CodeView = Extract<SignInCardView, { readonly kind: "code" }>;
type LinkView = Extract<SignInCardView, { readonly kind: "link" }>;
type FieldView = Exclude<SignInCardView, CodeView | LinkView>;

export interface SignInCardProps extends WithTheme {
  readonly view: SignInCardView;
  readonly columns: number;
  readonly rows: number;
  /** Copies, and says what became of it. */
  readonly onCopy: (text: string) => string;
  readonly onOpenPage: (address: string) => void;
  /** What was pasted into the field. */
  readonly onPaste: (text: string) => void;
  /** The way to a key of the same account, where it has one; `given` when it was pasted already. */
  readonly onKey?: ((given?: string) => void) | undefined;
  readonly onStop: () => void;
  /** From the link that stands alone: the sign-in goes on. */
  readonly onBack?: () => void;
  /** Typed text that the card has no use for is the begin of a message. */
  readonly onText: (text: string, isPaste: boolean) => void;
  readonly now?: () => number;
}

export function SignInCard(props: SignInCardProps) {
  const { view } = props;
  if (view.kind === "code") return <CodeCard {...props} view={view} />;
  if (view.kind === "link") return <LinkScreen {...props} view={view} />;
  return <FieldCard key={`${view.kind} ${view.asked}`} {...props} view={view} />;
}

/** The whole link in one piece, with nothing beside it, so that it can be marked. */
function WholeLink({ theme, page }: WithTheme & { readonly page: string }) {
  return (
    <Box flexDirection="column" marginTop={1}>
      <Text wrap="wrap">{osc8Link(page, page)}</Text>
      <Text color={theme.muted}>Enter goes back</Text>
    </Box>
  );
}

function LinkScreen({ theme, view, onBack }: SignInCardProps & { readonly view: LinkView }) {
  usePickerInput((ch, key) => {
    if (!key.return && !key.escape && !(key.ctrl && ch === "c")) return "drop";
    onBack?.();
    return "closed";
  });
  return <WholeLink theme={theme} page={view.page} />;
}

const MINUTE = 60_000;
/** An address as one types it. */
const short = (address: string): string => address.replace(/^https?:\/\//u, "").replace(/\/$/u, "");

function CodeCard({
  theme,
  view,
  columns,
  onCopy,
  onOpenPage,
  onKey,
  onStop,
  onText,
  now = Date.now,
}: SignInCardProps & { readonly view: CodeView }) {
  const [at, setAt] = useState(now);
  const [said, setSaid] = useState<string | undefined>(undefined);
  /** Text went to the message: the list begins anew, so that its keys work again. */
  const [texts, setTexts] = useState(0);
  useEffect(
    () =>
      subscribeMotion({
        level: DEFAULT_MOTION_LEVEL,
        baseMs: 1_000,
        essential: true,
        onTick: () => setAt(now()),
      }),
    [now],
  );
  const left = Math.max(0, view.until - at);
  const minutes = Math.ceil(left / MINUTE);
  return (
    <ChoiceScreen<"copy" | "page" | "key">
      key={texts}
      theme={theme}
      columns={columns}
      title={`Sign in to ${view.name}`}
      digits={false}
      lines={[
        { value: "copy", words: "Copy the code" },
        { value: "page", words: "Open the page in your browser" },
        ...(onKey !== undefined ? [{ value: "key" as const, words: "Paste a key instead" }] : []),
      ]}
      hint={
        said ??
        `${insideFrame(columns ?? 80) < 64 ? "" : "Waiting for you there · "}${minutes} min left · Enter chooses · Esc stops`
      }
      onChoose={(chosen) => {
        if (chosen === "key") return void onKey?.();
        if (chosen === "copy") setSaid(onCopy(view.userCode));
        else {
          onOpenPage(view.page);
          setSaid("Asked your browser to open it. Nothing there? Open the address yourself.");
        }
        return "stays";
      }}
      onMark={() => setSaid(undefined)}
      onBack={onStop}
      onText={(text, isPaste) => {
        setTexts((count) => count + 1);
        const word = secretInputText(text);
        // One word that is pasted here is the key, which this card has a field for. Another one may be a key of something else.
        if (onKey !== undefined && word !== undefined && (isPaste || mayBeKey(word))) onKey(word);
        else if (word !== undefined && mayBeKey(word))
          setSaid("That looks like a key, so it was not kept.");
        else onText(text, isPaste);
      }}
    >
      <Box flexDirection="column" marginTop={1}>
        <Text
          color={theme.text}
          wrap="wrap"
        >{`Open   ${osc8Link(short(view.typed), view.page)}`}</Text>
        <Text color={theme.text}>
          {"Type   "}
          <Text color={theme.warn} bold>
            {view.userCode}
          </Text>
        </Text>
        <Text color={theme.muted}>Give this code to nobody.</Text>
      </Box>
    </ChoiceScreen>
  );
}

/** Why the field stands there again. */
function againWords(view: FieldView): string | undefined {
  if (view.kind === "key") return view.refused;
  switch (view.again) {
    case "old":
      return "That belongs to an older sign-in. Open the address of this one and paste what it ends on.";
    case "not-whole":
      return "That is not the whole address. Copy everything in the address bar, from http to the end.";
    case "refused":
      return `${view.name} does not know this code. Copy all of it and paste it again.`;
    default:
      return undefined;
  }
}

function FieldCard({
  theme,
  view,
  columns,
  rows,
  onCopy,
  onPaste,
  onStop,
}: SignInCardProps & { readonly view: FieldView }) {
  const [text, setText, liveText] = useLiveState(
    view.kind === "key" && view.asked === 0 ? (view.given ?? "") : "",
  );
  const typed = useRef(new TypedKeyText()).current;
  /** The field, and below it the lines that help with the address. */
  const lines: readonly ("copy" | "alone")[] = view.kind === "paste" ? ["copy", "alone"] : [];
  const [mark, setMark, liveMark] = useLiveState(-1);
  const [said, setSaid] = useState<string | undefined>(undefined);
  const [isAlone, setAlone, liveAlone] = useLiveState(false);
  usePickerInput(
    (ch, key, pasted) => {
      if (liveAlone()) {
        if (key.return || key.escape || (key.ctrl && ch === "c")) setAlone(false);
        return "drop";
      }
      if (key.escape || (key.ctrl && ch === "c")) {
        onStop();
        return "closed";
      }
      if (view.isChecked) return "drop";
      if (key.upArrow || key.downArrow) {
        setSaid(undefined);
        setMark(Math.min(lines.length - 1, Math.max(-1, liveMark() + (key.upArrow ? -1 : 1))));
        return undefined;
      }
      if (key.return && !pasted) {
        const chosen = lines[liveMark()];
        if (chosen === "copy" && view.kind === "paste") setSaid(onCopy(view.page));
        else if (chosen === "alone") setAlone(true);
        else if (typed.hasSpaces) {
          typed.begin();
          setText("");
          setSaid(
            view.kind === "key"
              ? NO_KEY_HAS_SPACES
              : "A code has no spaces, so this was not sent. Paste only the code.",
          );
        } else if (liveText() === "")
          setSaid(view.kind === "key" ? "Paste the key first." : "Paste the code first.");
        else {
          onPaste(liveText());
          return "closed";
        }
        return undefined;
      }
      if (key.backspace || key.delete) {
        setText(liveText().slice(0, -1));
        typed.back(liveText() === "");
        return undefined;
      }
      if (key.ctrl || key.meta || key.tab) return undefined;
      setSaid(undefined);
      typed.add(ch);
      const more = secretInputText(ch);
      if (more === undefined) return undefined;
      setMark(-1); // what is typed or pasted is always for the field
      setText(liveText() + more);
      return undefined;
    },
    { enterComesAlone: true, onPasteEnd: () => typed.pasteEnds(liveText()) },
  );
  if (isAlone && view.kind === "paste") return <WholeLink theme={theme} page={view.page} />;
  const again = againWords(view);
  return (
    <ListFrame
      theme={theme}
      columns={columns}
      rows={rows}
      title={view.kind === "key" ? "Paste an API key" : `Sign in to ${view.name}`}
      head={
        <Box flexDirection="column" marginTop={1}>
          {view.kind === "key" ? (
            <>
              {view.note === undefined ? null : (
                <Text color={theme.text} wrap="wrap">
                  {view.note}
                </Text>
              )}
              <Text color={theme.text} wrap="wrap">
                Future AGI makes one: AI Gateway, then API Keys. Copy it there.
              </Text>
              <Text
                color={theme.muted}
                wrap="wrap"
              >{`It is sent to ${view.goesTo}. For another address: omega login --gateway-url <url>`}</Text>
            </>
          ) : (
            <>
              <Text color={theme.text} wrap="wrap">
                1. Open this page on any computer and sign in there.
              </Text>
              <Text
                color={theme.muted}
                wrap="truncate-end"
              >{`   ${osc8Link(short(view.page), view.page)}`}</Text>
              <Text color={theme.text} wrap="wrap">
                2. Copy its code, or the whole address at the end.
              </Text>
            </>
          )}
        </Box>
      }
      foot={
        view.isChecked ? (
          <Text color={theme.muted}>{`Asking ${view.name} · Esc stops`}</Text>
        ) : said !== undefined ? (
          <Text color={theme.warn} wrap="wrap">
            {said}
          </Text>
        ) : (
          <ChoiceHint
            theme={theme}
            text={
              view.kind === "key"
                ? FIELD_HINT
                : mark < 0
                  ? "Enter signs in · Esc stops"
                  : "Enter chooses · Esc stops"
            }
          />
        )
      }
    >
      {again === undefined ? null : (
        <Text color={theme.warn} wrap="wrap">
          {again}
        </Text>
      )}
      <Box>
        <Text color={theme.accentBright}>{mark < 0 ? "❯ " : "  "}</Text>
        <Text color={theme.text}>{"•".repeat(Math.min(text.length, 40))}</Text>
        {view.isChecked ? null : <Text color={theme.accentBright}>▏</Text>}
        {text === "" && !view.isChecked ? (
          <Text color={theme.dim}>
            {view.kind === "key" ? "It stays hidden" : "paste the code here, it stays hidden"}
          </Text>
        ) : null}
      </Box>
      {lines.map((line, index) => (
        <ListRow
          key={line}
          theme={theme}
          isMarked={mark === index}
          words={line === "copy" ? "Copy the address" : "Show the address alone, to mark it"}
        />
      ))}
    </ListFrame>
  );
}
