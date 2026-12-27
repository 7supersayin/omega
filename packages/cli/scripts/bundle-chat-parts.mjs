// The app's code in portions, for the first screen of `omega chat`.
//
// Loading a file holds the event loop until that file and everything it needs is read, compiled and run: a letter typed
// meanwhile shows afterwards. The first screen therefore loads the app a portion at a time (src/chat/tui/load-app.ts), and
// which files the app has is known only here. Each file comes after the files it needs, the order a single import of the
// app would run them in.

import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { loadedAtOnce } from "./bundle-start-graph.mjs";

/** The words load-app.ts holds in place of the portions, and the files each one stands for. What reads the folder comes first. */
const PLACES = [
  ['["omega-packed-folder"]', ["cli/dist/chat/tui/use-directory-trust-inventory.js"]],
  [
    '["omega-packed-app"]',
    ["cli/dist/chat-command.js", "cli/dist/chat/tui/App.js", "cli/dist/chat/tui/entry.js"],
  ],
];
/** Program text per portion, in bytes. A megabyte takes about 0.03 s on a server of 2026, and more on a laptop. */
const PORTION = 1_000_000;

const FIRST_SCREEN = [
  "cli/dist/index.js",
  "cli/dist/cli-fast-dispatch.js",
  "cli/dist/chat/tui/fast-boot.js",
];

/** The output files `entries` load beyond those of `ahead`, in portions; a portion names only files no other one of it loads. */
export function loadPortions(metafile, entries, ahead, portion = PORTION) {
  const { outputs } = metafile;
  const needs = (file) =>
    outputs[file].imports
      .filter(
        ({ kind, external, path: to }) =>
          kind === "import-statement" && external !== true && outputs[to] !== undefined,
      )
      .map(({ path: to }) => to);
  const seen = new Set(loadedAtOnce(metafile, ahead));
  const order = [];
  const visit = (file) => {
    if (seen.has(file)) return;
    seen.add(file);
    for (const needed of needs(file)) visit(needed);
    order.push(file);
  };
  // The entry's own file first: a set keeps the order its files were found in.
  for (const entry of entries) visit([...loadedAtOnce(metafile, [entry])][0]);

  const portions = [];
  let size = Number.POSITIVE_INFINITY;
  for (const file of order) {
    if (size + outputs[file].bytes > portion) {
      portions.push([]);
      size = 0;
    }
    portions.at(-1).push(file);
    size += outputs[file].bytes;
  }
  return portions.map((files) =>
    files.filter((file) => !files.some((other) => needs(other).includes(file))),
  );
}

/** Writes the portions into the file that holds load-app.ts. Fails when that file is not the one it should be. */
export async function writeChatParts(metafile, repoRoot) {
  const holders = [];
  for (const file of loadedAtOnce(metafile, FIRST_SCREEN)) {
    const text = await readFile(path.join(repoRoot, file), "utf8");
    if (PLACES.some(([place]) => text.includes(place))) holders.push(file);
  }
  if (holders.length !== 1)
    throw new Error(
      `expected one file of the first screen to hold the places of load-app.ts, found ${holders.length}`,
    );
  const [holder] = holders;
  const load = (file) =>
    `import(${JSON.stringify(`./${path.posix.relative(path.posix.dirname(holder), file)}`)})`;
  const file = path.join(repoRoot, holder);
  const ahead = [...FIRST_SCREEN];
  let text = await readFile(file, "utf8");
  let count = 0;
  for (const [place, entries] of PLACES) {
    const portions = loadPortions(metafile, entries, ahead).map((files) =>
      files.length === 1
        ? `() => ${load(files[0])}`
        : `() => Promise.all([${files.map(load).join(", ")}])`,
    );
    if (text.split(place).length !== 2) throw new Error(`${holder} does not hold ${place} once`);
    text = text.replace(place, () => `[${portions.join(", ")}]`);
    ahead.push(...entries);
    count += portions.length;
  }
  await writeFile(file, text);
  return count;
}
