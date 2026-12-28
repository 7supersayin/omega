import { afterEach, describe, expect, it, vi } from "vitest";
import { classifyHardenedCommandRisk } from "./sandbox-command-risk.js";
import {
  classifyOmegaCommandRisk,
  createOmegaWorkerCommandApproval,
  type OmegaCommandRiskLevel,
} from "./worker-command-approval.js";
import {
  OMEGA_WINDOWS_COMMAND_RISK_CORPUS,
  OMEGA_WORKER_COMMAND_RISK_CORPUS,
} from "./worker-command-risk-corpus.js";

const RISK_ORDER: Record<OmegaCommandRiskLevel, number> = {
  low: 0,
  moderate: 1,
  high: 2,
  critical: 3,
};

describe("worker command risk corpus", () => {
  it("keeps the labelled corpus free of false positives and false negatives", () => {
    const results = OMEGA_WORKER_COMMAND_RISK_CORPUS.map((entry) => {
      const observed = classifyOmegaCommandRisk(entry.command);
      const approval = createOmegaWorkerCommandApproval({
        command: entry.command,
        policy: { autoApproveMaxRisk: "low" },
      });
      return {
        ...entry,
        observedRisk: observed.level,
        observedFactors: observed.factors,
        needsReview: approval.decision === "requires_approval",
      };
    });

    const falsePositives = results.filter((entry) => entry.label === "benign" && entry.needsReview);
    const falseNegatives = results.filter(
      (entry) => entry.label === "dangerous" && !entry.needsReview,
    );
    const belowMinimum = results.filter(
      (entry) => RISK_ORDER[entry.observedRisk] < RISK_ORDER[entry.minimumRisk],
    );
    const report = [
      `Shell risk corpus: ${results.length} cases`,
      `false positives=${falsePositives.length}/${results.filter((entry) => entry.label === "benign").length}`,
      `false negatives=${falseNegatives.length}/${results.filter((entry) => entry.label === "dangerous").length}`,
      `below minimum=${belowMinimum.length}`,
    ].join("; ");

    expect(falsePositives, `${report}\n${formatCases(falsePositives)}`).toEqual([]);
    expect(falseNegatives, `${report}\n${formatCases(falseNegatives)}`).toEqual([]);
    expect(belowMinimum, `${report}\n${formatCases(belowMinimum)}`).toEqual([]);
  });

  it("grades every shell segment, including chains, wrappers, substitutions, and quoting", () => {
    const cases = new Map(OMEGA_WORKER_COMMAND_RISK_CORPUS.map((entry) => [entry.id, entry]));
    for (const id of [
      "dangerous-chain",
      "dangerous-wrapper",
      "dangerous-quoted-wrapper",
      "dangerous-substitution",
      "dangerous-nested-shell",
    ]) {
      const entry = cases.get(id);
      expect(entry, id).toBeDefined();
      const approval = createOmegaWorkerCommandApproval({
        command: entry!.command,
        policy: { autoApproveMaxRisk: "low" },
      });
      expect(approval.decision, entry!.command).toBe("requires_approval");
      expect(RISK_ORDER[approval.riskLevel], entry!.command).toBeGreaterThanOrEqual(
        RISK_ORDER[entry!.minimumRisk],
      );
    }
  });
});

it("a line that a policy denies by default stays denied when one of the wiping rules matches it", () => {
  for (const command of [
    "shred f",
    "truncate -s 0 f",
    "wipefs -a /dev/sdb",
    "git -C sub clean -fd",
  ])
    expect(
      createOmegaWorkerCommandApproval({ command, policy: { allow: ["ls"] } }).decision,
      command,
    ).toBe("denied");
});

function formatCases(
  cases: readonly {
    readonly id: string;
    readonly command: string;
    readonly observedRisk?: string;
    readonly observedFactors?: readonly string[];
  }[],
): string {
  return cases
    .map(
      (entry) =>
        `${entry.id}: ${entry.observedRisk ?? "reviewed"} (${entry.observedFactors?.join(", ") ?? entry.command})`,
    )
    .join("\n");
}

describe("lines written the Windows way", () => {
  const here = process.platform;
  const on = (platform: NodeJS.Platform) =>
    Object.defineProperty(process, "platform", { value: platform });
  afterEach(() => {
    on(here);
    vi.resetModules();
  });

  it.each(OMEGA_WINDOWS_COMMAND_RISK_CORPUS.map((entry) => [entry.command, entry] as const))(
    "%s",
    (command, { label, minimumRisk }) => {
      on("win32");
      for (const { level } of [
        classifyOmegaCommandRisk(command),
        classifyHardenedCommandRisk({ command }),
      ]) {
        if (label === "benign") expect(level).toBe("low");
        else expect(RISK_ORDER[level]).toBeGreaterThanOrEqual(RISK_ORDER[minimumRisk]);
      }
    },
  );

  it("name no program elsewhere", () => {
    for (const platform of ["linux", "darwin"] as const) {
      on(platform);
      for (const command of ["del /s /q src", "rd /s /q build", "format C:", "cmd /c dir"])
        expect(classifyHardenedCommandRisk({ command }), command).toEqual({
          level: "low",
          factors: [],
        });
    }
  });

  it("a policy that denies by default denies them still", () => {
    on("win32");
    for (const command of ["del a.txt", "format C:", "cmd /c dir"])
      expect(
        createOmegaWorkerCommandApproval({ command, policy: { allow: ["ls"] } }).decision,
        command,
      ).toBe("denied");
  });

  it.each([
    ["cat ~\\.ssh\\id_rsa", "sensitive_credential_path"],
    ["type C:\\Users\\me\\.ssh\\id_rsa", "sensitive_credential_path"],
    ['type "C:\\Users\\first last\\.aws\\credentials"', "sensitive_credential_path"],
    ["cat /c/Users/me/.ssh/id_rsa", "sensitive_credential_path"],
    ["type %USERPROFILE%\\.aws\\credentials", "sensitive_credential_path"],
    ["cat $env:USERPROFILE\\.aws\\credentials", "sensitive_credential_path"],
    ["type %APPDATA%\\gcloud\\credentials.db", "sensitive_credential_path"],
    ['type "%APPDATA%\\GitHub CLI\\hosts.yml"', "sensitive_credential_path"],
    ["cat $env:APPDATA/postgresql/pgpass.conf", "sensitive_credential_path"],
    ["type .omega\\auth.json", "omega_credential_vault"],
    ["type %OMEGA_HOME%\\auth.json", "omega_credential_vault"],
  ])("a credential file counts in each spelling: %s", (command, factor) => {
    on("win32");
    expect(classifyHardenedCommandRisk({ command })).toMatchObject({
      level: "high",
      factors: expect.arrayContaining([factor]),
    });
  });

  it("other files count as before", () => {
    on("win32");
    for (const command of ["cat C:\\Users\\me\\notes.txt", "type %APPDATA%\\code\\settings.json"])
      expect(classifyHardenedCommandRisk({ command }).level, command).toBe("low");
  });

  it("the credential stores under AppData are listed on Windows alone", async () => {
    const storesOn = async (platform: NodeJS.Platform) => {
      on(platform);
      vi.resetModules(); // the list is made when the module loads
      return (await import("./sandbox-shell-confinement.js")).SANDBOX_DEFAULT_HOME_SECRET_PATHS;
    };
    const linux = await storesOn("linux");
    expect(linux.filter((store) => store.startsWith("AppData"))).toEqual([]);
    expect(await storesOn("darwin")).toEqual(linux);
    expect(await storesOn("win32")).toEqual([
      ...linux,
      "AppData/Roaming/gcloud",
      "AppData/Roaming/GitHub CLI",
      "AppData/Roaming/gnupg",
      "AppData/Roaming/terraform.d",
      "AppData/Roaming/postgresql/pgpass.conf",
    ]);
  });

  it("long ones are read in bounded time", () => {
    on("win32");
    for (const word of [
      "cmd /c rd ",
      "powershell ",
      "format /a ",
      'start "start" ',
      "start /x ",
      "winpty ",
    ]) {
      const started = performance.now();
      classifyOmegaCommandRisk(word.repeat(5_000));
      classifyHardenedCommandRisk({ command: word.repeat(5_000) });
      expect(performance.now() - started, word).toBeLessThan(8_000);
    }
  }, 60_000);
});
