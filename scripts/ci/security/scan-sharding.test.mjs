import assert from "node:assert/strict";
import { test } from "node:test";
import { mergeSemgrepReceipts, shardFiles } from "./scan.mjs";

test("Semgrep sharding is deterministic and partitions every file once", () => {
  const files = ["a.js", "b.ts", "c.py", "d.mjs", "e.jsx"];
  const parts = [1, 2, 3].map((index) => shardFiles(files, { index, total: 3 }));
  assert.deepEqual(parts, [["a.js", "d.mjs"], ["b.ts", "e.jsx"], ["c.py"]]);
  assert.deepEqual(parts.flat().toSorted(), files.toSorted());
  assert.throws(() => shardFiles(files, { index: 0, total: 3 }), /invalid shard/);
});

test("Semgrep merge proves complete union and rejects missing or duplicate shards", () => {
  const receipt = (part, scannedFiles) => ({
    tool: "semgrep",
    commit: "a".repeat(40),
    complete: false,
    totalFiles: 3,
    scannedFiles,
    findings: [{ file: `${part}.js` }],
  });
  const merged = mergeSemgrepReceipts(
    [receipt(1, ["a.js"]), receipt(2, ["b.js"]), receipt(3, ["c.py"])],
    "a".repeat(40),
  );
  assert.equal(merged.complete, true);
  assert.deepEqual(merged.scannedFiles, ["a.js", "b.js", "c.py"]);
  assert.throws(
    () => mergeSemgrepReceipts([receipt(1, ["a.js"]), receipt(2, ["b.js"])], "a".repeat(40)),
    /2 of 3/,
  );
  assert.throws(
    () =>
      mergeSemgrepReceipts(
        [receipt(1, ["a.js"]), receipt(2, ["a.js"]), receipt(3, ["c.py"])],
        "a".repeat(40),
      ),
    /duplicate/,
  );
});
