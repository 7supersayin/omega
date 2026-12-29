/**
 * The head of a list that has groups: `All   Chat   Code   Agents   Settings`. The open one is bold and bright, the others are quiet. Left
 * and Right change it.
 */
import { Box, Text } from "ink";
import { Fragment } from "react";
import { cellWidth } from "../../../cell-width.js";
import { rolesOf } from "../../theme.js";
import type { WithTheme } from "../../types.js";
import { fillOf, usePlace } from "./place.js";
import { HEAD_FILL } from "./RaisedRow.js";
import { asWords, toneColour, wordsWidth, type Word, type Wording } from "./Words.js";

export interface Tab {
  readonly label: string;
  readonly isChosen: boolean;
}

/** The empty cells between two names. */
const GAPS = [4, 3, 2] as const;

const widthWith = (tabs: readonly Tab[], gap: number): number =>
  tabs.reduce((cells, { label }) => cells + cellWidth(label) + gap, -gap);

/** The cells between the groups with the room that a window gives them; undefined where they do not fit, then the head says the name of the open one. */
export const layTabs = (tabs: readonly Tab[], room: number): number | undefined =>
  GAPS.find((gap) => widthWith(tabs, gap) <= room);

/** The groups as words, for the edge of a frame: without fills the open one is bold and underlined. */
export const tabWords = (tabs: readonly Tab[]): readonly Word[] =>
  tabs.flatMap(({ label, isChosen }, at) => [
    ...(at === 0 ? [] : [{ text: "  ", bold: false }]),
    { text: label, bold: isChosen, underline: isChosen },
  ]);

export function TabRow({
  theme,
  columns,
  title,
  tabs,
  note,
}: WithTheme & {
  readonly columns?: number | undefined;
  /** What is said where the groups have no room: `Commands: Chat`. */
  readonly title: string;
  readonly tabs: readonly Tab[];
  /** At the right edge, as in `1 to 10 of 178`. */
  readonly note?: Wording | undefined;
}) {
  const place = usePlace(columns);
  const roles = rolesOf(theme);
  const [raised, open] = [fillOf(roles, HEAD_FILL), fillOf(roles, "surface")];
  const onRaised = raised === undefined ? {} : { backgroundColor: raised };
  const room = place.room;
  // How many there are is worth more than wide gaps between the names.
  const gap =
    (note === undefined ? undefined : layTabs(tabs, room - wordsWidth(note) - 2)) ??
    layTabs(tabs, room);
  const chosen = tabs.find(({ isChosen }) => isChosen)?.label ?? "";
  if (gap === undefined)
    return (
      <Box marginLeft={place.left} width={place.width}>
        <Text wrap="truncate-end" bold color={toneColour(theme, "bright", HEAD_FILL)} {...onRaised}>
          {`${" ".repeat(place.pad)}${title}: ${chosen}`.padEnd(place.width)}
        </Text>
      </Box>
    );
  const used = widthWith(tabs, gap);
  const said =
    note === undefined || used + 2 + wordsWidth(note) > room
      ? ""
      : asWords(note)
          .map(({ text }) => text)
          .join("");
  return (
    <Box marginLeft={place.left} width={place.width}>
      <Text wrap="truncate-end" {...onRaised}>
        {tabs.map(({ label, isChosen }, at) => (
          <Fragment key={label}>
            {/* The first name stands in the column of all words. */}
            {" ".repeat(at === 0 ? place.pad : gap)}
            <Text
              bold={isChosen}
              underline={isChosen && !roles.hasSurfaces}
              color={toneColour(
                theme,
                isChosen ? "bright" : "muted",
                isChosen ? "surface" : HEAD_FILL,
              )}
              {...(isChosen && open !== undefined ? { backgroundColor: open } : onRaised)}
            >
              {label}
            </Text>
          </Fragment>
        ))}
        <Text {...onRaised} color={toneColour(theme, "muted", HEAD_FILL)}>
          {`${" ".repeat(room - used - cellWidth(said))}${said}${" ".repeat(Math.max(0, place.width - place.pad - room))}`}
        </Text>
      </Text>
    </Box>
  );
}
