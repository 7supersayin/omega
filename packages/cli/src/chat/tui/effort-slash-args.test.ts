import { describe, expect, it } from "vitest";
import {
  effortSlashArgChoices,
  fastSlashArgChoices,
  modelAwareSlashArgChoices,
} from "./effort-slash-args.js";
import { activeSlashArg, filterSlashArgChoices, slashArgSourcesWithOverrides } from "./slash-args.js";
import { statusEffortTag, statusFastTag } from "./components/StatusBar.js";

const opus55 = {
  effort: "high",
  effortLevels: ["low", "medium", "high", "xhigh", "max"],
  effortOff: true,
  speed: {
    on: false,
    says: "Up to 2.5x faster output at 2x the token price, on its own rate limit.",
    short: "up to 2.5x faster output at 2x the token price, on its own rate limit",
  },
};

describe("the model-aware /effort and /fast menus", () => {
  it("/effort lists only the model's levels, marks the one in use, and never names Fast", () => {
    const rows = effortSlashArgChoices(opus55)!;
    expect(rows.map((row) => row.value)).toEqual(["off", "low", "medium", "high", "xhigh", "max"]);
    expect(rows[3]!.summary).toMatch(/^in use · deeper thinking/);
  });

  it("a Claude 4.6 menu has no xhigh; a model with no levels has no rows", () => {
    expect(
      effortSlashArgChoices({
        effort: "high",
        effortLevels: ["low", "medium", "high", "max"],
      })!.map((row) => row.value),
    ).toEqual(["low", "medium", "high", "max"]);
    expect(effortSlashArgChoices({ effort: "medium", effortLevels: [] })).toEqual([]);
  });

  it("before the model is known the fixed menus stay", () => {
    expect(modelAwareSlashArgChoices({ effort: "medium" })).toEqual({});
    const typed = activeSlashArg("/effort ")!;
    expect(filterSlashArgChoices(typed).map((row) => row.value)).toEqual([
      "off",
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
    ]);
  });

  it("the composer filters the model's own rows by what was typed", () => {
    const typed = activeSlashArg("/effort m")!;
    expect(
      filterSlashArgChoices(typed, slashArgSourcesWithOverrides(modelAwareSlashArgChoices(opus55), undefined)).map((row) => row.value),
    ).toEqual(["medium", "max"]);
    const claude46 = slashArgSourcesWithOverrides(
      modelAwareSlashArgChoices({
        effort: "high",
        effortLevels: ["low", "medium", "high", "max"],
      }),
      undefined,
    );
    expect(filterSlashArgChoices(activeSlashArg("/effort x")!, claude46)).toEqual([]);
  });

  it("the overrides win for /effort and /fast and leave the /model source in place", () => {
    const modelIds = (command: string) =>
      command === "/model" ? [{ value: "claude-opus-5-5", summary: "anthropic" }] : undefined;
    const sources = slashArgSourcesWithOverrides(modelAwareSlashArgChoices(opus55), modelIds)!;
    expect(sources("/effort")!.map((row) => row.value)).toEqual(["off", "low", "medium", "high", "xhigh", "max"]);
    expect(sources("/fast")!.map((row) => row.value)).toEqual(["on", "off", "status"]);
    expect(sources("/model")!.map((row) => row.value)).toEqual(["claude-opus-5-5"]);
    expect(sources("/theme")).toBeUndefined();
    expect(slashArgSourcesWithOverrides({}, modelIds)).toBe(modelIds);
  });

  it("/fast says what on and off mean on this model", () => {
    expect(fastSlashArgChoices(opus55)!.map((row) => row.summary)).toEqual([
      "up to 2.5x faster output at 2x the token price, on its own rate limit",
      "in use · standard speed",
      "show the speed of now",
    ]);
    expect(fastSlashArgChoices({ speed: { on: true, says: "", short: "thinks less" } })![0]!.summary).toBe("in use · thinks less");
  });
});

describe("the status line tags", () => {
  it("shows the effort that is set, and only a level the model takes", () => {
    expect(statusEffortTag(opus55)).toBe("high");
    expect(statusEffortTag({ ...opus55, effort: "medium" })).toBe("medium");
    expect(statusEffortTag({ effort: "high", effortLevels: [] })).toBeUndefined();
    expect(
      statusEffortTag({
        effort: "high",
        effortLevels: ["low", "medium", "high"],
        effortModelDecides: true,
      }),
    ).toBeUndefined();
    expect(statusEffortTag({ effort: "high" })).toBeUndefined();
  });

  it("shows `fast` as a word while Fast is on", () => {
    expect(statusFastTag(opus55)).toBeUndefined();
    expect(statusFastTag({ speed: { ...opus55.speed, on: true } })).toBe("fast");
    expect(statusFastTag({})).toBeUndefined();
  });
});
