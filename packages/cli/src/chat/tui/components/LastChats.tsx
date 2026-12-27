/**
 * The last chats of the folder, on the first screen until somebody writes. They stand on the page itself: the message box is the only
 * surface there. The box has the keys: only after Down a row is marked
 * here, and Esc or a letter gives them back.
 */
import { useSyncExternalStore } from "react";
import { Box, Text } from "ink";
import type { ComposerDraftController } from "../composer-draft.js";
import { allChatsWords, type ChatsInCard } from "../last-chats-card.js";
import { rolesOf } from "../theme.js";
import type { WithTheme } from "../types.js";
import { HintRow, MarkedRow, Row, usePlace, wordsWidth } from "./surface/index.js";

/** From so many cells for the words on, what came of a chat stands beside its name. */
const MIDDLE_FROM = 66;
/** A chat that has no name to show. */
const NAMELESS = "a chat without a name";

export interface LastChatsProps extends WithTheme, ChatsInCard {
  readonly columns?: number | undefined;
  /** The marked row, the one behind the chats included; undefined while the box has the keys. */
  readonly marked?: number | undefined;
  /** Two rows for each, with empty rows between the parts. */
  readonly isAiry?: boolean;
  /** What is being written: Down leads here only from an empty box. */
  readonly draftStore?: DraftStore;
  /** A list or a question has the keys. */
  readonly isAsleep?: boolean;
}

type DraftStore = Pick<ComposerDraftController, "subscribe" | "hasNonWhitespace">;
const EMPTY_BOX: DraftStore = { subscribe: () => () => {}, hasNonWhitespace: () => false };

/** How one gets here, as long as the key does that. Then its row is empty, so that nothing moves. */
function WayIn({
  theme,
  columns,
  draftStore = EMPTY_BOX,
  isAsleep = false,
}: Pick<LastChatsProps, "theme" | "columns" | "draftStore" | "isAsleep">) {
  const hasDraft = useSyncExternalStore(draftStore.subscribe, draftStore.hasNonWhitespace);
  return isAsleep || hasDraft ? (
    <Text> </Text>
  ) : (
    <HintRow theme={theme} columns={columns} hints={["Down: open one of them"]} />
  );
}

export function LastChats({
  theme,
  columns,
  chats,
  total,
  marked,
  isAiry = false,
  draftStore,
  isAsleep,
}: LastChatsProps) {
  const place = usePlace(columns);
  const room = place.width - 2 * place.pad;
  const isWide = room >= MIDDLE_FROM;
  const names = chats.map(({ name }) => (name === "" ? NAMELESS : name));
  const middle = Math.min(Math.max(0, ...names.map(wordsWidth)), Math.floor(room / 2)) + 3;
  const air = isAiry ? <Text> </Text> : null;
  const hasPlate = rolesOf(theme).plate !== undefined;
  return (
    <Box flexDirection="column" flexShrink={0}>
      <Row
        theme={theme}
        columns={columns}
        pieces={[{ at: 0, words: "Recent chats", bold: true }]}
      />
      {air}
      {chats.map(({ id, size, when, wasCutOff }, index) => {
        const cameOf = wasCutOff ? [{ text: "not finished", tone: "waits" as const }] : size;
        const isMarked = marked === index;
        if (isAiry)
          return (
            <Box key={id} flexDirection="column">
              <MarkedRow
                theme={theme}
                columns={columns}
                words={names[index]!}
                isMarked={isMarked}
                {...(when === undefined ? {} : { right: when })}
              />
              <Row
                theme={theme}
                columns={columns}
                fill={isMarked && hasPlate ? "plate" : undefined}
                isReversed={isMarked && !hasPlate}
                pieces={[
                  { at: 0, words: cameOf ?? " ", tone: isMarked ? "plateInkQuiet" : "muted" },
                ]}
              />
            </Box>
          );
        return (
          <MarkedRow
            key={id}
            theme={theme}
            columns={columns}
            words={names[index]!}
            isMarked={isMarked}
            {...(isWide && cameOf !== undefined ? { more: cameOf, moreAt: middle } : {})}
            {...(!isWide && wasCutOff
              ? { right: cameOf }
              : when === undefined
                ? {}
                : { right: when })}
          />
        );
      })}
      {air}
      <MarkedRow
        theme={theme}
        columns={columns}
        words={[{ text: allChatsWords(total, chats.length), tone: isAiry ? "text" : "muted" }]}
        isMarked={marked === chats.length}
      />
      {air}
      {marked === undefined ? (
        <WayIn
          theme={theme}
          columns={columns}
          {...(draftStore === undefined ? {} : { draftStore })}
          {...(isAsleep === undefined ? {} : { isAsleep })}
        />
      ) : (
        <HintRow
          theme={theme}
          columns={columns}
          hints={["Up and Down move", "Enter opens", "Esc: back to writing"]}
          short={["Enter opens", "Esc back"]}
        />
      )}
    </Box>
  );
}
