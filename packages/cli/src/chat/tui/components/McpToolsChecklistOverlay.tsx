import { useStdout } from "ink";
import { useRef } from "react";
import type { WithTheme } from "../types.js";
import type { McpToolChecklistItem, McpToolRiskGrade } from "../../mcp-tool-selection.js";
import { useLiveState } from "../live-state.js";
import { usePickerInput } from "../picker-input.js";
import { ChoiceHint } from "./choice-hint.js";
import { linesInView } from "./ChoiceScreen.js";
import { airRows, ListFrame, ListNote, ListRow } from "./ListFrame.js";

export interface McpToolsChecklistOverlayProps extends WithTheme {
  readonly server: string;
  readonly items: readonly McpToolChecklistItem[];
  /** Somebody chose before. Without a choice Omega has all tools, and the ticks are only a proposal. */
  readonly isChosen?: boolean;
  readonly onToggle: (index: number) => void;
  readonly onSave: () => void;
  readonly onClose: () => void;
  /** Text is the begin of a message and goes there; the caller closes the page. */
  readonly onText?: ((text: string, isPaste: boolean) => void) | undefined;
  readonly columns?: number;
  readonly maxVisible?: number;
}

const GRADE: Readonly<Record<McpToolRiskGrade, string>> = {
  "read-only": "only looks",
  mutating: "changes something",
  unknown: "may change something",
};

/** Keys this soon after the overlay opens, or after a key dropped as type-ahead, are not meant for it. */
export const MCP_TOOLS_CHECKLIST_TYPE_AHEAD_MS = 300;

/**
 * Which tools of a connector Omega may use. Enter on a tool switches it on or off, and the first line saves the list, so a message typed
 * ahead ("fix it" + Enter) saves nothing. The list opens after a look at the connector, while somebody may still be typing: keys are
 * dropped until the typing pauses, and each dropped key restarts that wait. Space switches a tool too.
 */
export function McpToolsChecklistOverlay({
  theme,
  server,
  items,
  isChosen = true,
  onToggle,
  onSave,
  onClose,
  onText,
  columns,
  maxVisible = 12,
}: McpToolsChecklistOverlayProps) {
  // Line 0 saves; the tools are the lines behind it, and the first of them is marked at the start.
  const [sel, setSel, liveSel] = useLiveState(1);
  const quietUntil = useRef(Date.now() + MCP_TOOLS_CHECKLIST_TYPE_AHEAD_MS);
  const marked = Math.min(sel, items.length);
  const { stdout } = useStdout();
  const { start, end } = linesInView(items.length, Math.max(0, marked - 1), maxVisible - airRows(stdout?.rows));

  usePickerInput((ch, key, pasted) => {
    if (key.escape || (key.ctrl && ch === "c")) {
      onClose();
      return "closed";
    }
    const now = Date.now();
    if (now < quietUntil.current) {
      quietUntil.current = now + MCP_TOOLS_CHECKLIST_TYPE_AHEAD_MS;
      return;
    }
    if (pasted) return "for-message";
    const at = Math.min(liveSel(), items.length);
    if (key.upArrow || key.downArrow) {
      setSel(Math.min(Math.max(0, at + (key.upArrow ? -1 : 1)), items.length));
      return;
    }
    if (key.return) {
      if (at > 0) {
        onToggle(at - 1);
        return;
      }
      onSave();
      return "closed";
    }
    if (!/^ +$/u.test(ch)) return ch.length > 0 ? "drop" : undefined; // typed text, and the Enter that ends it, is not for this list
    if (at > 0) for (const _space of ch) onToggle(at - 1);
  }, { onText });

  const ticked = items.filter((item) => item.checked).length;
  const note = isChosen
    ? `${ticked} of ${items.length} tools are on. Enter switches the marked one.`
    : `Omega has all ${items.length} now. Save leaves it only the ticked ones; Enter ticks and unticks.`;
  return (
    <ListFrame
      theme={theme}
      title={`What Omega may use of ${server}`}
      columns={columns}
      note={items.length > end - start ? `${start + 1} to ${end} of ${items.length}` : undefined}
      head={<ListNote theme={theme}>{items.length === 0 ? "It has no tools." : note}</ListNote>}
      foot={<ChoiceHint theme={theme} />}
    >
      <ListRow theme={theme} isMarked={marked === 0} words="Save" />
      {items.slice(start, end).map((item, offset) => (
        <ListRow
          key={item.tool}
          theme={theme}
          isMarked={start + offset + 1 === marked}
          words={`${item.checked ? "[x]" : "[ ]"} ${item.tool}`}
          more={GRADE[item.grade]}
        />
      ))}
    </ListFrame>
  );
}
