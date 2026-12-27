import { describe, expect, it } from "vitest";
import {
  OmegaRuntime,
  ProviderRegistry,
  ToolRegistry,
  createOmegaWorkerPatchCaptureFromGit,
  evaluateOmegaWorkerPatchPolicy,
  type OmegaWorkerPatchRiskLevel,
  type ToolApprovalRequest,
  type ToolRiskLevel,
} from "./index.js";
import {
  reachesRisk,
  riskLimitRank,
  riskRank,
  riskWordsNote,
  toolRiskLevel,
} from "./tool-risk-level.js";

/** A word that is no risk level asks: as a tool's risk it is the riskiest one, as a threshold it lets none through. */

const LEVELS: readonly ToolRiskLevel[] = ["low", "medium", "high", "critical"];
const NO_LEVEL: readonly unknown[] = [
  "moderate",
  "severe",
  "toString",
  "__proto__",
  3,
  {},
  ["low"],
];
const WORDS = 'Use "low", "medium", "high" or "critical".';

describe("a risk level", () => {
  it("the four words compare as before, in any case", () => {
    for (const [at, risk] of LEVELS.entries()) {
      expect([riskRank(risk), riskLimitRank(risk)]).toEqual([at + 1, at + 1]);
      expect(toolRiskLevel(` ${risk.toUpperCase()}`)).toBe(risk);
      for (const [limit, threshold] of LEVELS.entries()) {
        expect(reachesRisk(risk, threshold), `${risk} ${threshold}`).toBe(at >= limit);
        expect(riskWordsNote(risk, threshold)).toBe("");
      }
    }
  });

  it.each(NO_LEVEL)(
    "%j is the riskiest risk, and a threshold that lets nothing through",
    (word) => {
      for (const level of LEVELS) {
        expect(reachesRisk(word, level)).toBe(true);
        expect(reachesRisk(level, word)).toBe(true);
      }
      expect(riskWordsNote(word, "high")).toContain(WORDS);
    },
  );

  it("a tool without a risk is not asked about because of it", () => {
    for (const none of [undefined, null, ""]) {
      expect(riskRank(none)).toBe(0);
      for (const threshold of [...LEVELS, "moderate"])
        expect(reachesRisk(none, threshold)).toBe(false);
    }
    expect(riskWordsNote(undefined, "high")).toBe("");
  });
});

/** The approval that a run asks for when its model calls a tool with this risk, or undefined when it asks for none. */
async function asked(
  risk: unknown,
  threshold: unknown = "high",
): Promise<ToolApprovalRequest | undefined> {
  let request: ToolApprovalRequest | undefined;
  let ran = 0;
  let turn = 0;
  const runtime = new OmegaRuntime({
    providers: new ProviderRegistry().register({
      id: "scripted",
      supports: ["text"],
      generate: async () => {
        turn += 1;
        return turn === 1
          ? { content: "", toolCalls: [{ id: "call-1", name: "send", arguments: {} }] }
          : { content: "done" };
      },
    }),
    tools: new ToolRegistry().register({
      name: "send",
      description: "Sends it.",
      inputSchema: { type: "object", properties: {} },
      ...(risk === undefined ? {} : { annotations: { risk: risk as ToolRiskLevel } }),
      execute: () => {
        ran += 1;
        return "sent";
      },
    }),
    approvalRiskThreshold: threshold as ToolRiskLevel,
    approveTool: async (given) => {
      request = given;
      return { approved: true };
    },
  });
  await runtime.run(
    {
      id: "risk",
      name: "Risk",
      instructions: "Send it.",
      model: "scripted",
      tools: ["send"],
      sandbox: { mode: "none" },
    },
    { input: "go" },
  );
  expect(ran).toBe(1);
  return request;
}

describe("a run", () => {
  it("asks about a tool whose risk is no level, and the reason names it", async () => {
    expect((await asked("moderate"))?.reason).toBe(
      `Tool risk is moderate; approval threshold is high. No risk level: "moderate". ${WORDS}`,
    );
    expect(await asked("medium")).toBeUndefined();
    expect((await asked("High"))?.reason).toBe("Tool risk is High; approval threshold is high.");
  });

  it("asks about every declared risk when the threshold is no level", async () => {
    expect((await asked("low", "none"))?.reason).toBe(
      `Tool risk is low; approval threshold is none. No risk level: "none". ${WORDS}`,
    );
    expect(await asked("medium", "HIGH")).toBeUndefined();
    expect(await asked(undefined, "none")).toBeUndefined();
  });
});

describe("a patch policy", () => {
  /** What is said of a patch of medium risk under this limit, or undefined when the limit does not hold it. */
  function held(maxRiskLevel: unknown): string | undefined {
    const patch = createOmegaWorkerPatchCaptureFromGit({
      captureId: "patch",
      statusPorcelain: " M a.txt\n",
      numstat: "1\t1\ta.txt\n",
      diffText: "diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-a\n+b\n",
    });
    const { findings } = evaluateOmegaWorkerPatchPolicy(patch, {
      policy: {
        warningPathPatterns: ["a.txt"],
        maxRiskLevel: maxRiskLevel as OmegaWorkerPatchRiskLevel,
      },
    });
    return findings.find(({ kind }) => kind === "risk_level_threshold")?.summary;
  }

  it('holds a patch above "low" when its limit is no level, and names the word', () => {
    expect(held("moderate")).toBe(
      `Patch risk medium exceeds max allowed risk moderate. No risk level: "moderate". ${WORDS}`,
    );
    expect(held("low")).toBe("Patch risk medium exceeds max allowed risk low.");
    for (const limit of ["medium", "Medium", "high", undefined])
      expect(held(limit)).toBeUndefined();
  });
});
