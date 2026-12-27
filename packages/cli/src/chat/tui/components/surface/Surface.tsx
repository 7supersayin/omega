/**
 * What things stand on: a filled block from edge to edge with half a row of air above and below, and free columns beside the words. Its head
 * is its first row, with an empty row below it. Where no fill can be drawn it is only the words between two empty rows, and what has the
 * keys stands in a thin frame, its head too.
 */
import { Box, Text } from "ink";
import type { ReactNode } from "react";
import { rolesOf } from "../../theme.js";
import type { WithTheme } from "../../types.js";
import { AirRow } from "./AirRow.js";
import { CardFrame } from "./CardFrame.js";
import { fillOf, InWords, usePlace, type Fill } from "./place.js";
import type { Wording } from "./Words.js";

export interface SurfaceProps extends WithTheme {
  /** Of the window; not needed inside the chat or inside another surface. */
  readonly columns?: number | undefined;
  readonly fill?: Fill;
  /** The title ({@link import("./RaisedRow.js").RaisedRow}), or the row of a step whose output follows. */
  readonly head?: ReactNode;
  /** An empty row below the head; the output of a command begins directly below its row. */
  readonly hasGap?: boolean;
  /** Without any empty row inside: in a low window. */
  readonly isTight?: boolean;
  /** Half a row of air above and below. A question has it in a low window, too. */
  readonly hasEdges?: boolean;
  /** The keys go here: it keeps a frame where no fill can be drawn. Only one thing on the screen may say so. */
  readonly hasKeys?: boolean;
  /** The first row in the frame of a surface without a `head`, only there. */
  readonly frameTitle?: Wording;
  readonly children?: ReactNode;
}

export function Surface({
  theme,
  columns,
  fill = "surface",
  head,
  hasGap = true,
  isTight = false,
  hasEdges = !isTight,
  hasKeys = false,
  frameTitle,
  children,
}: SurfaceProps) {
  const place = usePlace(columns);
  const colour = fillOf(rolesOf(theme), fill);
  const hasHead = head !== undefined && head !== null;
  const gap = hasHead && hasGap && !isTight ? <Text> </Text> : null;
  // It stands in a frame already.
  if (colour === undefined && place.isFramed)
    return (
      <Box flexDirection="column" flexShrink={0}>
        {head}
        {gap}
        {children}
      </Box>
    );
  if (colour === undefined && hasKeys)
    return (
      <CardFrame
        theme={theme}
        columns={place.columns}
        {...(hasHead || frameTitle === undefined ? {} : { title: frameTitle })}
      >
        {head}
        {gap}
        {children}
      </CardFrame>
    );
  const hasAir = hasEdges && colour !== undefined;
  return (
    <Box flexDirection="column" flexShrink={0}>
      {hasAir ? <AirRow theme={theme} place={place} fill={fill} isUpper /> : null}
      <Box
        flexDirection="column"
        flexShrink={0}
        marginLeft={place.left}
        width={place.width}
        paddingX={place.pad}
        {...(colour === undefined ? {} : { backgroundColor: colour })}
      >
        <InWords columns={place.columns} on={colour === undefined ? place.on : fill}>
          {head}
          {gap}
          {children}
        </InWords>
      </Box>
      {hasAir ? <AirRow theme={theme} place={place} fill={fill} /> : null}
    </Box>
  );
}
