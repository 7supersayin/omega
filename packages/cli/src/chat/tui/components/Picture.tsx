/**
 * A picture on the screen: its title and its file in one row, and below it the picture itself where the terminal draws pictures (pictures-here.ts).
 * Everywhere else, and for everything that cannot be shown, it is one honest row of words.
 *
 * Its rows are free by the size that stands in the first bytes of the file, before anything else of it is read, so the text around it does not
 * move when it comes. Those bytes are asked for outside the drawing, because a disk can take its time: who knows the name early asks early.
 */
import { Box, Text } from "ink";
import { useEffect, useReducer, useRef } from "react";
import { cellWidth, cutToCells } from "../../cell-width.js";
import { bidiLtrText, bidiVisualText } from "../bidi.js";
import { withoutMark } from "../page.js";
import { pictureRow, pictureWords } from "../picture-row.js";
import {
  type Cells,
  cellsOf,
  colourOf,
  type PicturePlace,
  type Pictures,
  placeRow,
} from "../pictures-here.js";
import { type NotShown, type PictureHead, pictureHead } from "../small-picture.js";
import type { WithTheme } from "../types.js";

/** What the first bytes of a file say, or why it is not shown. Nothing while nobody knows: then it is one row of words. */
export type PictureLook = PictureHead | NotShown | undefined;

export interface LookAtPicture {
  (file: string): PictureLook;
  /**
   * A turn is over: names that were not there are looked for once more, because Omega can have made them since, and so are those whose disk did not
   * answer.
   */
  again(): void;
}

/** So often a file that is written again and again is looked at anew. */
const MOST_LOOKS = 4;

/**
 * Looks at the pictures of one answer. What counts and what draws its rows ask the same one, so both have the same number. It answers at once and
 * never waits for a disk: `changed` says when to ask it again. An answer keeps the picture that it showed for as long as the terminal has it, also
 * when the file is written again; after that the file is looked at as it is now, with its new size.
 */
export function pictureLooks(
  pictures: Pictures | undefined,
  changed: () => void,
  headOf: (file: string) => Promise<PictureHead | NotShown> = pictureHead,
): LookAtPicture {
  const known = new Map<string, { look: PictureLook; count: number }>();
  let isOver = false;
  /** `meanwhile`: what the look says until the answer is there. */
  const ask = (file: string, count: number, meanwhile?: NotShown): void => {
    known.set(file, { look: meanwhile, count });
    void headOf(file).then((look) => {
      known.set(file, { look, count });
      if (look !== meanwhile) changed();
    });
  };
  const lookAt = (file: string): PictureLook => {
    const seen = known.get(file);
    if (seen === undefined) ask(file, 1);
    if (seen === undefined || seen.look === undefined || typeof seen.look === "string")
      return seen?.look;
    const why = pictures?.whyNot(file, seen.look.stamp);
    if (why === undefined) return seen.look;
    if (why === "changed" && seen.count < MOST_LOOKS) ask(file, seen.count + 1);
    else seen.look = why; // for this answer it stays so: its text does not move once more
    return known.get(file)!.look;
  };
  return Object.assign(lookAt, {
    again: () => {
      // The first time nobody has said yet that one is missing. Later that sentence stands there, and it does not flicker.
      for (const [file, { look, count }] of [...known])
        if (look === "slow" || look === "gone")
          ask(file, count, look === "slow" || isOver ? look : undefined);
      isOver = true;
    },
  });
}

/** The cells of a picture in an answer; nothing where only its row stands. */
export const cellsOfPicture = (
  head: PictureLook,
  room: Cells | undefined,
  pictures: Pictures | undefined,
): Cells | undefined =>
  pictures === undefined || room === undefined || head === undefined || typeof head === "string"
    ? undefined
    : cellsOf(head, room, pictures.here.cell);

/** The rows that `<Picture>` takes. */
export const rowsOfPicture = (...picture: Parameters<typeof cellsOfPicture>): number =>
  1 + (cellsOfPicture(...picture)?.rows ?? 0);

export interface PictureProps extends WithTheme {
  /** What it shows and the file, as the answer names them. Both are words of the model. */
  readonly title: string;
  readonly name: string;
  /** The file itself, when somebody has looked it up and Omega may read it. */
  readonly file?: string | undefined;
  readonly head: PictureLook;
  /** The turn of this answer is over. Before that a file that is not there can still be made, so nobody says that it is missing. */
  readonly isOver?: boolean | undefined;
  /** The columns for its words. */
  readonly columns: number;
  /** The most cells for it, from `roomForPicture`. */
  readonly room?: Cells | undefined;
  /** Missing where this terminal draws none. */
  readonly pictures?: Pictures | undefined;
  /** It could not be shown after all, and is one row now: what counts the rows of the answer has to count again. */
  readonly onNot?: (() => void) | undefined;
}

export function Picture(props: PictureProps) {
  const { theme, title, name, file, head, columns, room, pictures, onNot } = props;
  const [, again] = useReducer((count: number) => count + 1, 0);
  const isRead = head !== undefined && typeof head !== "string" && file !== undefined;
  const isShown = isRead && pictures?.whyNot(file, head.stamp) === undefined;
  const cells = isShown ? cellsOfPicture(head, room, pictures) : undefined;
  if (cells === undefined || !isRead) {
    const isGone = head === "gone" && file !== undefined && props.isOver === true;
    return (
      <Text color={theme.accentBright} wrap="truncate-end">
        {bidiLtrText(withoutMark(pictureRow(title, name, columns, isGone ? "gone" : undefined)))}
      </Text>
    );
  }
  const where = pictureWords(name).trim();
  const words = pictureWords(title).replace(/\s+/gu, " ").trim();
  const left = cutToCells(words, Math.max(0, columns - cellWidth(where) - 2));
  return (
    <Box flexDirection="column" flexShrink={0} width={columns}>
      <Box justifyContent="space-between">
        <Text color={theme.text} wrap="truncate-end">
          {bidiVisualText(withoutMark(left))}
        </Text>
        <Text color={theme.accent} wrap="truncate-middle">
          {bidiLtrText(withoutMark(where))}
        </Text>
      </Box>
      <PictureCells
        file={file}
        head={head}
        cells={cells}
        pictures={pictures!}
        onNot={() => (again(), onNot?.())}
      />
    </Box>
  );
}

/** The picture itself: empty rows until the terminal has it, then its signs. */
export function PictureCells({
  file,
  head,
  cells,
  pictures,
  onNot,
}: {
  readonly file: string;
  readonly head: PictureHead;
  readonly cells: Cells;
  readonly pictures: Pictures;
  readonly onNot?: () => void;
}) {
  const [, again] = useReducer((count: number) => count + 1, 0);
  const place = useRef<PicturePlace | undefined>(undefined);
  const { columns, rows } = cells;
  const latest = useRef({ cells, onNot });
  latest.current = { cells, onNot };
  useEffect(() => {
    const shown = pictures.show(file, head, latest.current.cells, () => {
      if (shown.state().kind === "not") latest.current.onNot?.();
      else again();
    });
    place.current = shown;
    again();
    return () => {
      place.current = undefined;
      shown.leave();
    };
  }, [pictures, file, head]);
  useEffect(() => place.current?.resize({ columns, rows }), [columns, rows]);
  const state = place.current?.state();
  const id = state?.kind === "there" ? state.id : undefined;
  return (
    <Box flexDirection="column" flexShrink={0} height={rows}>
      {Array.from({ length: rows }, (_, row) =>
        id === undefined ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: a row is its place
          <Text key={row}> </Text>
        ) : (
          // The colour is the number of the picture, and nobody sees it.
          // biome-ignore lint/suspicious/noArrayIndexKey: a row is its place
          <Text key={row} color={colourOf(id)}>
            {placeRow(row, columns)}
          </Text>
        ),
      )}
    </Box>
  );
}
