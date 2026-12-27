/**
 * The rows of a screen with a list on it: an empty one above the list, its title, its lines and its keys. Without the margins and the
 * empty rows and edges inside, which depend on the size of the window. The marked line begins with `❯ `.
 */
export function rowsInFrame(frame: string | undefined): string[] {
  const rows = (frame ?? "")
    .replace(/\u001b\[[0-9;]*m/gu, "")
    .split("\n")
    .map((line) => line.trim());
  return [...(rows[0] === "" ? [""] : []), ...rows.filter((line) => !/^[▄▀]*$/u.test(line))];
}
