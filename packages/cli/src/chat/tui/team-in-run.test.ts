import { describe, expect, it } from "vitest";
import { teamInRun } from "./team-draw.js";
import type { TeamBoardModel, TeamHelper } from "./team-rows.js";

/** A board that counts how often somebody goes through all its helpers. */
function boardOf(helpers: readonly Partial<TeamHelper>[]) {
  let walks = 0;
  const board = {
    helpers: new Map(helpers.map((helper, at) => [at, helper])),
    current: () => {
      walks += 1;
      return helpers.values();
    },
    counts: () => ({ done: 0, couldNot: 0, failed: 0, stopped: 0, notBegun: 0 }),
  } as unknown as TeamBoardModel;
  return { board, walks: () => walks };
}

const row = (helpers: readonly Partial<TeamHelper>[]) =>
  teamInRun(boardOf(helpers).board, () => ({}) as never, false);

describe("what the rows above the input say of a team", () => {
  it("goes through the helpers once: a team of a thousand is drawn eight times a second", () => {
    const { board, walks } = boardOf(Array.from({ length: 1_000 }, () => ({})));
    expect(teamInRun(board, () => ({}) as never, false)).toMatchObject({
      atWork: true,
      needYou: 0,
    });
    expect(walks()).toBe(1);
  });

  it("tells who works, who asks and who belongs to the message", () => {
    const needs = { id: "card", what: "a command", at: 1 };
    expect(row([{ end: "done" }])).toMatchObject({
      atWork: false,
      othersWork: false,
      asksFirst: false,
    });
    expect(row([{ needs, name: "Explore" }])).toMatchObject({
      atWork: true,
      othersWork: false,
      needYou: 1,
      asker: "Explore",
      asksFirst: true,
    });
    expect(row([{ needs }, {}, { lane: "bg-1" }])).toMatchObject({
      othersWork: true,
      needYou: 1,
      asksFirst: true,
    });
    // Those of a background task go on when the message ends.
    expect(row([{ lane: "bg-1" }])).toMatchObject({ atWork: true, asksFirst: false });
  });
});
