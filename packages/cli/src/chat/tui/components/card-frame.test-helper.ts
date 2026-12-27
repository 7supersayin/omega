/** The rows of a card without its frame and its margin, so that a test reads the words, the marks and the choices as they stand. */
export function withoutFrame(frame: string): string {
  const rows = frame.split("\n");
  if (rows.some((row) => /^ {0,2}╭─+╮? *$/u.test(row)))
    return rows
      .filter((row) => !/^ {0,2}[╭╰]─+[╮╯]? *$/u.test(row))
      .map((row) =>
        /^ {0,2}│/u.test(row) ? row.replace(/^ {0,2}│ ?/u, "").replace(/ *│? *$/u, "") : row,
      )
      .join("\n");
  // A card that gave its frame away for the text still has its margin.
  const margin = rows.every((row) => row.trim() === "" || row.startsWith("  "));
  return margin ? rows.map((row) => row.slice(2)).join("\n") : frame;
}

/** A row of a change without the number of its line: `  12 +const a` is `+const a`. */
export const withoutLineNumber = (row: string): string => row.replace(/^ *\d+ (?=[+-])/u, "");
