// The hub refuses what `omega deploy` leaves out of a bundle, or refuses to ship, as a secret: one list, written in both packages.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { DEPLOY_SECRETS, secretPath } from "../src/files.mjs";
import { validateAll } from "../src/index.mjs";
import { addEntry, tempRepo } from "./helpers.mjs";

const recorded = JSON.parse(
  readFileSync(
    new URL("../../../sdks/python/omega_client/tests/bundle-vectors.json", import.meta.url),
    "utf8",
  ),
);

test("the shapes are the ones the bundlers follow", () => {
  assert.deepEqual(
    DEPLOY_SECRETS.map(([label, pattern]) => [pattern.source, pattern.flags, label]),
    recorded.rules.content,
  );
});

test("the names are the ones the bundlers follow", () => {
  for (const [name, reason] of Object.entries(recorded.rules.directories))
    assert.equal(secretPath(`a/${name}/b.txt`) !== null, reason === "secret", name);
  let seen = 0;
  for (const { id, files = [], excluded = [] } of recorded.vectors) {
    // langgraph.json names one more file, and an ignore file others.
    if (files.some((file) => file.path === "langgraph.json")) continue;
    for (const file of files) assert.equal(secretPath(file.path), null, `${id}: ${file.path}`);
    for (const item of excluded.filter((left) => left.reason === "secret")) {
      assert.equal(
        secretPath(item.path.endsWith("/") ? `${item.path}x` : item.path),
        item.path,
        `${id}: ${item.path}`,
      );
      seen += 1;
    }
  }
  assert.ok(seen > 20, String(seen));
});

/** The findings of the good entry with one more file. */
function findingsWith(rel, data, options = {}) {
  const repo = tempRepo();
  try {
    const dir = addEntry(repo.root);
    mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    writeFileSync(path.join(dir, rel), data);
    return validateAll(repo.root, { today: "2026-10-08", ...options }).findings.filter((found) =>
      found.file.startsWith("hub/good/"),
    );
  } finally {
    repo.cleanup();
  }
}

for (const rel of [
  "credentials-prod.json",
  "token.json",
  "config/secrets.yaml",
  "my-service-account.json",
  "Credentials.JSON",
]) {
  test(`${rel} is refused by its name`, () => {
    const found = findingsWith(rel, "{}\n").filter((item) =>
      item.message.includes("may hold real values"),
    );
    assert.deepEqual(
      found.map((item) => [item.rule, item.file, item.message]),
      [["R3", `hub/good/${rel}`, `${rel} may hold real values`]],
    );
  });
}

test("a folder for secrets is refused once, by its name", () => {
  const found = findingsWith("config/secrets/a.txt", "x\n").filter((item) => item.rule === "R3");
  assert.deepEqual(
    found.map((item) => item.message),
    ["config/secrets/ may hold real values"],
  );
});

test("a value that looks like a secret is refused once, and the finding does not repeat it", () => {
  // In pieces, so that no made-up key stands in this file as one word.
  const values = [
    ["glpat-", "A".repeat(20)],
    ["hf_", "A".repeat(24)],
    ["npm_", "A".repeat(36)],
    ["whsec_", "A".repeat(20)],
    ["github_pat_", "A".repeat(24)],
    ["sk_live_", "A".repeat(20)],
    ["dop_v1_", "0f".repeat(32)],
    ["postgres://svc:", "made-up@db.invalid/app"],
    ["sk-", "A".repeat(30)],
    ["sk-ant-", "A".repeat(30)],
    ["xoxb-", "A".repeat(10)],
  ];
  for (const pieces of values) {
    const found = findingsWith("notes.txt", `value: ${pieces.join("")}\n`);
    assert.deepEqual(
      found.map((item) => [item.rule, item.file]),
      [["R6", "hub/good/notes.txt"]],
      pieces[0],
    );
    assert.ok(!JSON.stringify(found).includes(pieces[1]), pieces[0]);
  }
});
