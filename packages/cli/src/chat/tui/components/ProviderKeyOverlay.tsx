import { useRef, useState } from "react";
import { useLiveState } from "../live-state.js";
import { usePickerInput } from "../picker-input.js";
import { NO_KEY_HAS_SPACES, TypedKeyText } from "../typed-key-text.js";
import type { WithTheme } from "../types.js";
import { apiKeyOverlayAction } from "./ApiKeyOverlay.js";
import { ChoiceHint, FIELD_HINT } from "./choice-hint.js";
import { ListFrame } from "./ListFrame.js";
import { FieldRow, hiddenValue } from "./surface/FieldRow.js";
import { Said } from "./surface/KeyCard.js";

export interface ProviderKeyOverlayProps extends WithTheme {
  /** The company or the service that the key is for. */
  readonly provider: string;
  /** What is asked, in a sentence. */
  readonly prompt?: string;
  /** The service may need no key: Enter alone says so. */
  readonly optional?: boolean;
  readonly onSubmit: (value: string) => void;
  readonly onCancel?: () => void;
  readonly columns?: number;
}

/**
 * The hidden field for a key that a typed command asks for. The key is for the company or service of that command and can land at no
 * other one, and it never enters the message box or the chat.
 */
export function ProviderKeyOverlay({
  theme,
  provider,
  prompt,
  optional = false,
  onSubmit,
  onCancel,
  columns,
}: ProviderKeyOverlayProps) {
  const [value, setValue, readValue] = useLiveState("");
  const [notice, setNotice] = useState<string | undefined>(undefined);
  const typed = useRef(new TypedKeyText()).current;

  usePickerInput(
    (ch, k) => {
      const action = apiKeyOverlayAction(ch, k);
      setNotice(undefined);
      if (!k.ctrl && !k.meta && !k.return && !k.tab) typed.add(ch);
      if (action.kind === "submit") {
        if (typed.hasSpaces) {
          typed.begin();
          setValue("");
          setNotice(NO_KEY_HAS_SPACES);
          return undefined;
        }
        const key = readValue().trim();
        if (key.length === 0 && !optional) return undefined;
        onSubmit(key);
        return "closed";
      } else if (action.kind === "backspace") {
        setValue(readValue().slice(0, -1));
        typed.back(readValue() === "");
      } else if (action.kind === "append") {
        setValue(readValue() + action.ch);
      } else if (action.kind === "cancel") {
        onCancel?.();
        return "closed";
      }
      return undefined;
    },
    { enterComesAlone: true, onPasteEnd: () => typed.pasteEnds(readValue()) },
  );

  return (
    <ListFrame
      theme={theme}
      title={prompt ?? `The key for ${provider}`}
      columns={columns}
      foot={
        <>
          {notice === undefined ? null : <Said theme={theme} words={notice} tone="waits" />}
          <ChoiceHint theme={theme} text={optional ? "Enter goes on · Esc back" : FIELD_HINT} />
        </>
      }
    >
      <FieldRow theme={theme} value={hiddenValue(value)} hint="It stays hidden" />
    </ListFrame>
  );
}
