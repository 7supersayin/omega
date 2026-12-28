// How OMEGA_TEST_CASES=<index>/<count> divides the tests of one file: by position in the file, so neighbours that take long
// are spread over the parts, and a new test always falls in one of them. Plain JavaScript, so the workspace-tests checks
// read it without vitest.
export const TEST_CASES_ENV = "OMEGA_TEST_CASES";

const positions = new WeakMap();

/** The tests of a vitest file task, in file order. */
function testsOf(task) {
  return Array.isArray(task.tasks) ? task.tasks.flatMap(testsOf) : [task];
}

/** Whether `task`, a test of a vitest file, is in `part` (`{ index, count }`). */
export function runsInPart(task, part) {
  let order = positions.get(task.file);
  if (!order) {
    order = new Map(testsOf(task.file).map((test, position) => [test, position]));
    positions.set(task.file, order);
  }
  const position = order.get(task);
  // A test the file does not list would be skipped by every part, or run by all of them.
  if (position === undefined)
    throw new Error(`${TEST_CASES_ENV}: ${task.name} is not a test of its file`);
  return position % part.count === part.index - 1;
}
