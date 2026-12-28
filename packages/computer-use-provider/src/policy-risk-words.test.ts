import type { ToolRiskLevel } from "@omega/core";
import { describe, expect, it } from "vitest";
import type { ComputerAction } from "./actions.js";
import { computerActionRisk, decideComputerAction, type ComputerUsePolicy } from "./policy.js";

/** A risk or a threshold in the policy that is no level makes an action need approval; it never lets one through. */

const click = { type: "click", x: 1, y: 1 } as ComputerAction;
const move = { type: "move", x: 1, y: 1 } as ComputerAction;
const press = { type: "left_mouse_down", x: 1, y: 1 } as ComputerAction;
const risk = (word: unknown): ComputerUsePolicy => ({ risk: { click: word as ToolRiskLevel } });
const decide = (action: ComputerAction, policy: ComputerUsePolicy) =>
  decideComputerAction({ action, policy, takeoverActive: false, desktopApps: [] });

describe("a risk in the policy", () => {
  it.each(["moderate", "severe", "toString", 3, {}])(
    "%j is no level: the action is asked about",
    (word) => {
      expect(computerActionRisk(click, risk(word))).toBe("critical");
      expect(decide(click, risk(word)).verdict).toBe("ask");
      // A press is part of a click, so the click's risk holds for it too.
      expect(decide(press, risk(word)).verdict).toBe("ask");
      expect(decide(move, risk(word)).verdict).toBe("allow");
    },
  );

  it("the reason names the word and the levels", () => {
    expect(decide(click, risk("moderate")).reason).toBe(
      `critical-risk 'click' needs approval (threshold high); the policy's risk "moderate" is no level: use "low", "medium", "high" or "critical"`,
    );
    expect(decide(click, risk("high")).reason).toBe(
      "high-risk 'click' needs approval (threshold high)",
    );
  });

  it("the four words count in any case, and an empty place as not set", () => {
    for (const [word, level] of [
      ["low", "low"],
      ["Medium", "medium"],
      [" HIGH", "high"],
      ["critical", "critical"],
      ["", "medium"],
      [null, "medium"],
      [undefined, "medium"],
    ] as const)
      expect(computerActionRisk(click, risk(word)), String(word)).toBe(level);
  });
});

describe("the approval threshold", () => {
  const threshold = (word: unknown): ComputerUsePolicy => ({
    approvalThreshold: word as ToolRiskLevel,
  });

  it("asks about every action when it is no level", () => {
    for (const word of ["moderate", "none", "Never", 2])
      expect(decide(move, threshold(word)).verdict, String(word)).toBe("ask");
  });

  it("counts in any case", () => {
    expect(decide(click, threshold("High")).verdict).toBe("allow");
    expect(decide(click, threshold("MEDIUM")).verdict).toBe("ask");
    expect(decide(click, threshold("never")).verdict).toBe("allow");
  });
});
