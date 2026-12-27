// The earlier turns of a LangGraph chat: which runs lead to the shown one, and whose point a message gets.
import { describe, expect, it } from "vitest";
import type { StudioRunView, StudioThreadRun } from "@omega/studio-protocol/client";
import { EARLIER_TURNS, pointsOf, turnsBefore } from "./bridge-turns.js";

const run = (id: string, parentRunId?: string): StudioThreadRun => ({
  id,
  status: "succeeded",
  toolCallWaiting: false,
  ...(parentRunId === undefined ? {} : { parentRunId, relation: "fork" }),
});

describe("the turns before a run", () => {
  it("are the runs before it, newest first, a bounded number of them", () => {
    expect(turnsBefore([run("a"), run("b"), run("c")], "c")).toEqual(["b", "a"]);
    expect(turnsBefore([run("a"), run("b"), run("c")], "a")).toEqual([]);
    const many = Array.from({ length: 60 }, (_, at) => run(`r${at}`));
    expect(turnsBefore(many, "r59")).toEqual(
      Array.from({ length: EARLIER_TURNS }, (_, at) => `r${58 - at}`),
    );
  });
  it("go back from a rerun to the run it was made from, past the runs of other branches", () => {
    // b was run again from its own start as d, after c had gone on from b; e went on from d.
    const runs = [run("a"), run("b"), run("c"), run("d", "b"), run("e")];
    expect(turnsBefore(runs, "e")).toEqual(["d", "b", "a"]);
    expect(turnsBefore(runs, "c")).toEqual(["b", "a"]);
  });
  it("end where the way back leaves the thread, and never go round", () => {
    expect(turnsBefore([run("a"), run("b", "elsewhere"), run("c")], "c")).toEqual(["b"]);
    expect(turnsBefore([run("a", "b"), run("b", "a")], "b")).toEqual(["a"]);
    expect(turnsBefore([run("a", "a")], "a")).toEqual([]);
    expect(turnsBefore(undefined, "a")).toEqual([]);
    expect(turnsBefore([run("a")], "unknown")).toEqual([]);
    expect(turnsBefore([run("a")], undefined)).toEqual([]);
  });
});

describe("the point of a message", () => {
  const said = (id: string, content: string) => ({ id, content });
  const view = (id: string, messages: unknown): StudioRunView =>
    ({
      id,
      output: messages === undefined ? null : { messages },
      checkpoints: [],
    }) as unknown as StudioRunView;
  const read = (points: Record<string, Record<number, string>>) => (run: StudioRunView) =>
    new Map(Object.entries(points[run.id] ?? {}).map(([at, point]) => [Number(at), point]));
  const shown = [said("m1", "one"), said("m2", "two"), said("m3", "three")];

  it("is the newest turn's that has one, named with its run", () => {
    const found = pointsOf(
      view("c", shown),
      [view("b", shown.slice(0, 2)), view("a", shown.slice(0, 1))],
      read({ c: { 2: "c-3" }, b: { 1: "b-2", 0: "b-1" }, a: { 0: "a-1" } }),
    );
    expect([...found].sort(([a], [b]) => a - b)).toEqual([
      [0, { runId: "b", point: "b-1" }],
      [1, { runId: "b", point: "b-2" }],
      [2, { runId: "c", point: "c-3" }],
    ]);
  });
  it("is not one of an earlier turn that holds other words under the same id: that point would run the old words", () => {
    const found = pointsOf(
      view("edit", [said("m1", "one, corrected")]),
      [view("a", [said("m1", "one")])],
      read({ a: { 0: "a-1" } }),
    );
    expect([...found]).toEqual([]);
  });
  it("is none without the turn's own messages, or without a shown run", () => {
    expect([
      ...pointsOf(view("c", shown), [view("a", undefined)], read({ a: { 0: "a-1" } })),
    ]).toEqual([]);
    expect([...pointsOf(undefined, [view("a", shown)], read({ a: { 0: "a-1" } }))]).toEqual([]);
  });
});
