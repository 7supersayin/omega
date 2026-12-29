// Vitest setup hook for OMEGA_TEST_CASES=<index>/<count>: of each test file, run the tests of that part and skip the rest.
// vitest's own --shard splits by file, so a file that takes ten minutes stays ten minutes; this splits inside the file.
// The parts of one count together run every test once. A file's own beforeAll and afterAll run in each part.
import { beforeEach } from "vitest";
import { parseShard } from "./shard.mjs";
import { TEST_CASES_ENV, runsInPart } from "./test-cases.mjs";

const part = parseShard(process.env[TEST_CASES_ENV]);

beforeEach((context) => {
  if (!runsInPart(context.task, part)) context.skip();
});
