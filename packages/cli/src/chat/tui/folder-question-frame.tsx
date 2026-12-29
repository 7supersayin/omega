/**
 * How the question about a folder is drawn, in one place: what it stands on, how wide its words are, and the row of an answer. Whoever
 * draws this question takes all of it from here, so nothing moves when one drawing takes over from another.
 */
import type { ReactNode } from "react";
import { ChoiceRow } from "./components/surface/ChoiceRow.js";
import { Surface } from "./components/surface/index.js";
import { QuestionCard } from "./components/surface/QuestionCard.js";
import { cardWordsWidth } from "./components/surface/card-words.js";
import { rolesOf } from "./theme.js";
import type { WithTheme } from "./types.js";

/** The columns for the words. */
export const folderWordsWidth = (columns: number, isShort: boolean): number =>
  cardWordsWidth(columns, isShort);

/** An empty row below the title, where the window has many and the surface does not give one. */
export const questionAir = (theme: WithTheme["theme"], rows: number | undefined): 0 | 1 =>
  !rolesOf(theme).hasSurfaces && rows !== undefined && rows >= 36 ? 1 : 0;

/** The surface with the title as its head. `isShort`: a window with few rows, where the caller draws the title and no row is empty. */
export function FolderCard({
  theme,
  columns,
  rows,
  title,
  isShort = false,
  children,
}: WithTheme & {
  readonly columns?: number | undefined;
  /** Of the window: a low one has no empty row below the title, so that what a yes covers has its rows. */
  readonly rows?: number | undefined;
  readonly title?: string;
  readonly isShort?: boolean;
  readonly children?: ReactNode;
}) {
  if (isShort)
    return (
      <Surface theme={theme} columns={columns} isTight>
        {children}
      </Surface>
    );
  return (
    <QuestionCard
      theme={theme}
      columns={columns}
      rows={rows}
      head={title === undefined ? [] : [title]}
    >
      {children}
    </QuestionCard>
  );
}

/** One line that answers. `isQuiet`: no Enter takes it yet. */
export function QuestionChoice({
  theme,
  words,
  isMarked,
  isQuiet,
}: WithTheme & {
  readonly words: string;
  readonly isMarked: boolean;
  readonly isQuiet: boolean;
}) {
  return (
    <ChoiceRow
      theme={theme}
      rows={[words]}
      isMarked={isMarked}
      hasKeys={!isQuiet}
      isQuiet={isQuiet}
    />
  );
}
