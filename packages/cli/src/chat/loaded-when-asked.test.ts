/** Parts of the chat that are loaded when somebody asks for them give the same answers as the modules behind them. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { answerContractTaskShape } from "./answer-contract-audit.js";
import { commandPaletteRecords, CHAT_MAINTAINER_COMMANDS } from "./command-palette.js";
import { maintainerSlashTokens } from "./tui/slash.js";

afterEach(() => vi.unstubAllEnvs());

describe("candidate resolution", () => {
  const TASK = "Name the city with the most people in 2020. Answer with FINAL ANSWER.";

  it("cannot be asked before it is loaded", async () => {
    vi.resetModules();
    const later = await import("./candidate-resolution-later.js");
    expect(() => later.candidateResolutionVisibleReceipt()).toThrow(/before it was loaded/);
  });

  it("says what its own module says, once it is loaded", async () => {
    const later = await import("./candidate-resolution-later.js");
    await later.loadCandidateResolution();
    const rules = await import("./candidate-resolution.js");
    const contract = answerContractTaskShape(TASK);
    expect(later.candidateResolutionVisibleReceipt()).toBe(rules.candidateResolutionVisibleReceipt());
    expect(later.candidateResolutionInstruction({ contract, taskText: TASK })).toBe(
      rules.candidateResolutionInstruction({ contract, taskText: TASK }),
    );
    const output = 'Lagos\nOMEGA_CANDIDATE_RESOLUTION: {"status":"supported"}';
    expect(later.parseCandidateResolutionOutput(output)).toEqual(rules.parseCandidateResolutionOutput(output));
    const given = { output, contract, toolResults: [], toolCalls: [], hasSourceQuote: () => false, taskText: TASK };
    expect(later.validateCandidateResolution(given)).toEqual(rules.validateCandidateResolution(given));
  });
});

describe("the host of an orchestration script", () => {
  it("refuses with its own reason when scripts are switched off, before anything is started", async () => {
    vi.stubEnv("OMEGA_ORCHESTRATION_SCRIPTS", "0");
    const { childProcessInterpreterHostLater } = await import("./orchestration-script-host-later.js");
    const { OrchestrationHostError } = await import("./orchestration-script-host.js");
    const host = childProcessInterpreterHostLater();
    expect(host.kind).toBe("child-process");
    const refused = await host.open({ script: "return 1;", args: null } as never).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(OrchestrationHostError);
    expect(refused).toMatchObject({ code: "scripts_disabled" });
  });
});

it("the records of a few commands are those of the whole list", async () => {
  const all = commandPaletteRecords([], { includeMaintainer: true });
  const few = commandPaletteRecords([], { includeMaintainer: true, only: CHAT_MAINTAINER_COMMANDS });
  expect(few.length).toBeGreaterThan(5);
  expect(few).toEqual(all.filter(({ name }) => CHAT_MAINTAINER_COMMANDS.includes(name)));
  expect(await maintainerSlashTokens()).toEqual(
    [...new Set(few.flatMap(({ name, aliases }) => [name, ...aliases]).map((token) => token.toLowerCase()))].sort(),
  );
});
