import type { WithTheme } from "../types.js";
import { apiKeyOverlayAction } from "./ApiKeyOverlay.js";
import { deleteLastWord } from "./PickList.js";
import { useLiveState } from "../live-state.js";
import { usePickerInput } from "../picker-input.js";
import { ChoiceHint, FIELD_HINT } from "./choice-hint.js";
import { ListFrame, ListNote } from "./ListFrame.js";
import { FieldRow, hiddenValue } from "./surface/FieldRow.js";

export interface McpSecretOverlayProps extends WithTheme {
  /** The env var the value is stored under (e.g. NOTION_TOKEN). Shown; the VALUE is never echoed. */
  readonly envVarName: string;
  readonly purpose?: "mcp" | "chat";
  /** What the key is, in the words of the list of servers. */
  readonly help?: string;
  readonly onSubmit: (value: string) => void;
  readonly onCancel?: () => void;
  readonly columns?: number;
}

/** A secret for a connector or for the commands of this chat. What is typed is never drawn, and it is kept in the governed 0600 file. */
export function McpSecretOverlay({ theme, envVarName, purpose = "mcp", help, onSubmit, onCancel, columns }: McpSecretOverlayProps) {
  const [value, setValue, readValue] = useLiveState("");

  usePickerInput((ch, k) => {
    const action = apiKeyOverlayAction(ch, k);
    if (action.kind === "submit") {
      const typed = readValue().trim();
      if (typed.length === 0) return undefined;
      onSubmit(typed);
      return "closed";
    } else if (action.kind === "backspace") {
      setValue(readValue().slice(0, -1));
    } else if (action.kind === "clear") {
      setValue("");
    } else if (action.kind === "deleteWord") {
      setValue(deleteLastWord(readValue()));
    } else if (action.kind === "append") {
      setValue(readValue() + action.ch);
    } else if (action.kind === "cancel") {
      onCancel?.();
      return "closed";
    }
    // moveVendor → ignored (single fixed target)
    return undefined;
  }, { enterComesAlone: true });

  return (
    <ListFrame
      theme={theme}
      title={`Paste the value of ${envVarName}`}
      columns={columns}
      head={<>
        {help === undefined ? null : <ListNote theme={theme}>{help}</ListNote>}
        <ListNote theme={theme}>
          {purpose === "chat"
            ? "It is saved on this computer for you alone. Commands in this chat get this one value."
            : "It is saved on this computer for you alone, in ~/.omega/mcp-secrets.json."}
        </ListNote>
      </>}
      foot={<ChoiceHint theme={theme} text={FIELD_HINT} />}
    >
      <FieldRow theme={theme} value={hiddenValue(value)} hint="it stays hidden" />
    </ListFrame>
  );
}
