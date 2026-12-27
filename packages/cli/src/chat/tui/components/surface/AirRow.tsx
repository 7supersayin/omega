/**
 * The upper or the lower edge of a surface: half an empty row, so that the words have air round them without a heavy block. A terminal
 * that draws the half sign in two cells gets a whole row. In a low window there is none, and none where no surface can be drawn.
 */
import { Box, Text } from "ink";
import { cellWidth } from "../../../cell-width.js";
import { rolesOf } from "../../theme.js";
import type { WithTheme } from "../../types.js";
import { fillOf, type Fill, type Place } from "./place.js";

const UPPER = "▄";
const LOWER = "▀";

export function AirRow({
  theme,
  place,
  fill,
  isUpper = false,
}: WithTheme & {
  /** The edges of the surface. */
  readonly place: Pick<Place, "left" | "width" | "on">;
  readonly fill: Fill;
  readonly isUpper?: boolean;
}) {
  const roles = rolesOf(theme);
  const colour = fillOf(roles, fill);
  if (colour === undefined) return null;
  const below = fillOf(roles, place.on);
  const isHalf = cellWidth(UPPER) === 1;
  return (
    <Box marginLeft={place.left} width={place.width} flexShrink={0}>
      {isHalf ? (
        <Text
          wrap="truncate-end"
          color={colour}
          {...(below === undefined ? {} : { backgroundColor: below })}
        >
          {(isUpper ? UPPER : LOWER).repeat(place.width)}
        </Text>
      ) : (
        <Text wrap="truncate-end" backgroundColor={colour}>
          {" ".repeat(place.width)}
        </Text>
      )}
    </Box>
  );
}
