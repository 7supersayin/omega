import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const guide = new URL("../../../../docs/public-docs/deploy/web-gui.md", import.meta.url);

test("the web GUI guide works from the published npm package", async () => {
  const contents = await readFile(guide, "utf8");

  assert.match(contents, /^omega web --workspace scratch$/m);
  const beforeYouStart = contents.match(/## Before you start([\s\S]*?)## Steps/)?.[1] ?? "";
  assert.match(beforeYouStart, /Node\.js 22\.18\+ and Omega \(\[Installation\]/);
  assert.doesNotMatch(beforeYouStart, /built checkout/);
});
