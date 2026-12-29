import { Box, useStdout } from "ink";
import { useLiveState } from "../live-state.js";
import { usePickerInput } from "../picker-input.js";
import { HELP_FIRST } from "../../help-groups.js";
import { tuiHelpSections, type TuiSlashCommandInfo } from "../slash.js";
import type { WithTheme } from "../types.js";
import { CHOICE_HINT } from "./choice-hint.js";
import { MenuFrame } from "./menu-frame.js";
import {
  hasSentenceBelow,
  MenuLine,
  menuNameWidth,
  SentenceBelow,
  slashMenuInnerWidth,
  slashMenuRowBudget,
} from "./SlashMenu.js";
import { listCardRows } from "./surface/ListCard.js";
import { MarkedRow } from "./surface/MarkedRow.js";

type HelpLine =
  | { readonly kind: "words"; readonly text: string; readonly isTitle: boolean }
  | { readonly kind: "command"; readonly name: string; readonly wish: string };

const words = (text: string, isTitle = false): HelpLine => ({ kind: "words", text, isTitle });

/** What people want to do, and the command for it. A gap stands above every group but the first. */
function helpLines(
  commands: readonly TuiSlashCommandInfo[],
  click: string | undefined,
): readonly HelpLine[] {
  return [
    words(HELP_FIRST),
    // One sentence a row: a small window has no room for both.
    ...(click === undefined ? [] : click.split(/(?<=\.) /u).map((sentence) => words(sentence))),
    ...tuiHelpSections(commands).flatMap((section): readonly HelpLine[] => [
      words(""),
      words(section.title, true),
      ...section.commands.map(({ name, wish }): HelpLine => ({ kind: "command", name, wish })),
    ]),
  ];
}

export interface HelpListProps extends WithTheme {
  readonly commands: readonly TuiSlashCommandInfo[];
  readonly columns?: number;
  readonly rows?: number;
  /** How a click opens a file in this terminal, where that is known. */
  readonly click?: string | undefined;
  /** Enter on a line: its command as it is written there, `/add <path>` with the words it waits for. */
  readonly onSelect: (command: string) => void;
  readonly onClose: () => void;
  /** What is typed or pasted meanwhile goes on in the message box, and the list closes. */
  readonly onText?: ((text: string, isPaste: boolean) => void) | undefined;
}

/** `/help`: a list in the frame of the `/` menu, grouped by what a person wants to do. */
export function HelpList({
  theme,
  commands,
  columns,
  rows,
  click,
  onSelect,
  onClose,
  onText,
}: HelpListProps) {
  const { stdout } = useStdout();
  const lines = helpLines(commands, click);
  const places = lines.flatMap((line, at) => (line.kind === "command" ? [at] : []));
  const [chosen, setChosen, liveChosen] = useLiveState(0);
  usePickerInput(
    (input, key) => {
      if (key.upArrow) {
        setChosen(Math.max(0, liveChosen() - 1));
        return undefined;
      }
      if (key.downArrow) {
        setChosen(Math.min(places.length - 1, liveChosen() + 1));
        return undefined;
      }
      if (key.return) {
        const line = lines[places[liveChosen()]!];
        if (line?.kind !== "command") return undefined;
        onSelect(line.name);
        return "closed";
      }
      if (key.escape || (key.ctrl && input === "c")) {
        onClose();
        return "closed";
      }
      return undefined;
    },
    { onText },
  );

  const width = slashMenuInnerWidth(columns);
  const nameWidth = menuNameWidth(
    lines.flatMap((line) => (line.kind === "command" ? [line.wish] : [])),
    width,
  );
  const high = rows ?? stdout?.rows;
  const isBelow = hasSentenceBelow(width);
  const room = Math.max(
    1,
    Math.min(
      lines.length,
      slashMenuRowBudget(high) - listCardRows(theme, high) - (isBelow ? 1 : 0),
    ),
  );
  const marked = places[chosen]!;
  // The first command brings the words above it along, the others keep the marked line in the middle.
  const start =
    chosen === 0
      ? Math.max(0, marked + 1 - room)
      : Math.max(0, Math.min(marked - Math.floor(room / 2), lines.length - room));
  return (
    <Box flexDirection="column" marginTop={1}>
      <MenuFrame
        theme={theme}
        columns={columns}
        rows={rows}
        title="Help"
        {...(room < lines.length ? { count: `${chosen + 1} of ${places.length}` } : {})}
        hint={CHOICE_HINT}
      >
        {lines.slice(start, start + room).map((line, offset) => {
          const at = start + offset;
          return line.kind === "command" ? (
            <MenuLine
              key={at}
              theme={theme}
              isMarked={at === marked}
              name={line.wish}
              nameWidth={nameWidth}
              words={isBelow ? "" : line.name}
              width={width}
            />
          ) : (
            <MarkedRow
              key={at}
              theme={theme}
              isMarked={false}
              words={[
                {
                  text: line.text === "" ? " " : line.text,
                  tone: line.isTitle ? "ice" : "text",
                  bold: line.isTitle,
                },
              ]}
            />
          );
        })}
        {isBelow ? (
          <SentenceBelow
            theme={theme}
            words={lines[marked]?.kind === "command" ? lines[marked].name : undefined}
          />
        ) : null}
      </MenuFrame>
    </Box>
  );
}
