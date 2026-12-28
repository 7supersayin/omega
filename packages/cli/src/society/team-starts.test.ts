import { setImmediate as nextTurn, setTimeout as after } from "node:timers/promises";
import { describe, expect, it } from "vitest";
import { createTeamStarts } from "./team-starts.js";

/** Lets every helper begin that may, and says who did. */
async function begun(
  starts: ReturnType<typeof createTeamStarts>,
  helpers: readonly string[],
  ends?: AbortSignal,
) {
  const order: string[] = [];
  for (const helper of helpers) void starts.begin(helper, ends).then(() => order.push(helper));
  await nextTurn();
  return order;
}

describe("the row in which helpers get ready", () => {
  it("lets two begin at once and each next one when one has asked its model", async () => {
    const starts = createTeamStarts(2, 60_000);
    const order = await begun(starts, ["a", "b", "c", "d"]);
    expect(order).toEqual(["a", "b"]);
    starts.ready("b");
    await nextTurn();
    await nextTurn();
    expect(order).toEqual(["a", "b", "c"]);
    starts.ready("a");
    starts.ready("a"); // twice from one helper is one place
    starts.ready("nobody");
    await nextTurn();
    await nextTurn();
    expect(order).toEqual(["a", "b", "c", "d"]);
  });

  it("gives the screen a turn between two helpers", async () => {
    const starts = createTeamStarts(1, 60_000);
    const seen: string[] = [];
    void starts.begin("a").then(() => seen.push("a"));
    void starts.begin("b").then(() => seen.push("b"));
    await nextTurn();
    setImmediate(() => seen.push("a key"));
    starts.ready("a");
    await nextTurn();
    await nextTurn();
    expect(seen).toEqual(["a", "a key", "b"]);
  });

  it("is not held up by a helper that needs long", async () => {
    const starts = createTeamStarts(1, 5);
    const order = await begun(starts, ["slow", "b", "c"]);
    expect(order).toEqual(["slow"]);
    await after(80);
    expect(order).toEqual(["slow", "b", "c"]);
  });

  it("lets everybody go when the team is stopped, and keeps no place", async () => {
    const starts = createTeamStarts(1, 60_000);
    const stop = new AbortController();
    const order = await begun(starts, ["a", "b", "c"], stop.signal);
    stop.abort();
    await nextTurn();
    expect(order).toEqual(["a", "b", "c"]);
    starts.ready("a");
    expect(await begun(starts, ["later"])).toEqual(["later"]);
  });
});
