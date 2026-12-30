/** File stems that say nothing of what an agent is for. */
const GENERIC_FILE_STEMS: ReadonlySet<string> = new Set([
  "app",
  "config",
  "constants",
  "helper",
  "helpers",
  "index",
  "init",
  "lib",
  "main",
  "mod",
  "page",
  "readme",
  "route",
  "style",
  "styles",
  "test",
  "type",
  "types",
  "util",
  "utils",
]);

/** Human role name for an agent: turns bare filenames like `physics.js` into `Physics`, matching the right-side panel. */
export function displayAgentName(name: string): string {
  const trimmed = name.trim();
  if (
    !/^(?:.*[\\/])?([\p{L}\p{N}_-]+)(?:\.(?:test|spec|d))?\.(?:[jt]sx?|mjs|cjs|py|rs|go|rb|css|scss|html|json|yaml|yml|md|sh|sql|java|cpp|c|h|swift|kt)$/iu.test(
      trimmed,
    )
  )
    return name;
  const parts = trimmed
    .split(/[\\/]/u)
    .filter((part) => part !== "" && part !== "." && part !== "..");
  if (parts.length === 0) return name;
  const raw = parts.at(-1)!.replace(/(?:\.(?:test|spec|d))?\.[a-z][a-z0-9]{0,7}$/iu, "");
  const tidy = (value: string): string =>
    value
      .replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2")
      .replace(/[-_.]+/gu, " ")
      .trim();
  let words = tidy(raw);
  if (
    (!/\p{L}{2}/u.test(words) || GENERIC_FILE_STEMS.has(words.toLowerCase())) &&
    parts.length > 1
  ) {
    words = tidy(parts.at(-2)!);
  }
  if (!/\p{L}{2}/u.test(words) || GENERIC_FILE_STEMS.has(words.toLowerCase())) return name;
  if (/^[A-Z0-9]{2,6}$/u.test(words)) return words;
  const lower = words.toLowerCase();
  return `${lower.charAt(0).toUpperCase()}${lower.slice(1)}`;
}
